import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import {
  AreaPathError,
  SKIPPED_TOP_LEVEL,
  applyChanges,
  buildTestArea,
  copyGameDir,
  fingerprintArea,
  listFiles,
  normalizeRelPath,
} from './test-area.ts';
import {
  HeadlessMcRunner,
  LogWatcher,
  acquireLock,
  findReusablePass,
  hmcConfig,
  instanceSlug,
  isolatedEnv,
  javaHomeOf,
  listBoots,
  mavenPath,
  newBootId,
  pruneEvidence,
  releaseLock,
  removeLeftoverAreas,
  verifyGameFiles,
  type StoredResult,
} from './headlessmc-runner.ts';
import { FileTestBootSettingsStore, defaultSettingsFile } from './settings-store.ts';
import { HELPER_PINS, RUNNER_PINS, helperPinFor, runnerPinFor } from './pins.ts';
import { createTestBootRunner } from './index.ts';

async function tmp(prefix: string): Promise<string> {
  return fs.mkdtemp(path.join(os.tmpdir(), `mpa-tb-${prefix}-`));
}

async function put(root: string, rel: string, contents: string | Uint8Array): Promise<void> {
  const file = path.join(root, ...rel.split('/'));
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, contents);
}

const sha = (algo: string, data: string | Uint8Array): string => createHash(algo).update(data).digest('hex');

/** relPath → sha256 of every file under root. */
async function snapshot(root: string): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const rel of await listFiles(root)) out[rel] = sha('sha256', await fs.readFile(path.join(root, ...rel.split('/'))));
  return out;
}

async function userInstance(): Promise<string> {
  const dir = await tmp('user');
  await put(dir, 'mods/fabric-api.jar', 'fabric-api bytes');
  await put(dir, 'mods/lithium.jar', 'lithium bytes');
  await put(dir, 'mods/Sodium.jar', 'sodium bytes');
  await put(dir, 'config/lithium.properties', 'a=1');
  await put(dir, 'options.txt', 'pauseOnLostFocus:true\r\nfov:0.5\r\n');
  await put(dir, 'saves/World/level.dat', 'world');
  await put(dir, 'logs/latest.log', 'old log');
  await put(dir, 'crash-reports/crash.txt', 'old crash');
  await put(dir, 'screenshots/a.png', 'png');
  await put(dir, 'backups/b.zip', 'zip');
  await put(dir, '.mpa-backups/2026/mods/old.jar', 'backup');
  await fs.mkdir(path.join(dir, 'emptydir'));
  await fs.mkdir(path.join(dir, 'fulldir'));
  await put(dir, 'fulldir/keep.txt', 'k');
  return dir;
}

// ---------------------------------------------------------------------------------------------------
// Test area

test('FR-6: the copy skips worlds, history, old logs/crashes/screenshots/backups and excluded files (case-insensitive)', async () => {
  const src = await userInstance();
  const dest = await tmp('area');
  const report = await copyGameDir(src, dest, { exclude: ['MODS/sodium.jar'], caseInsensitive: true });
  const files = await listFiles(dest);
  assert.deepEqual(files, ['config/lithium.properties', 'fulldir/keep.txt', 'mods/fabric-api.jar', 'mods/lithium.jar', 'options.txt']);
  for (const skipped of SKIPPED_TOP_LEVEL) assert.ok(!files.some((f) => f.startsWith(`${skipped}/`)), skipped);
  assert.equal(report.filesCopied, 5);
  await fs.stat(path.join(dest, 'emptydir')); // empty folders are copied too
});

test('FR-6: case-sensitive exclude does not drop a differently-cased file', async () => {
  const src = await userInstance();
  const dest = await tmp('area');
  await copyGameDir(src, dest, { exclude: ['mods/sodium.jar'], caseInsensitive: false });
  assert.ok((await listFiles(dest)).includes('mods/Sodium.jar'));
});

test('FR-3/FR-6: every FileChange kind applies to the copy; helper + headless options added; user bytes unchanged', async () => {
  const src = await userInstance();
  const before = await snapshot(src);
  const helperDir = await tmp('helper');
  await put(helperDir, 'helper.jar', 'helper bytes');
  const areaDir = path.join(await tmp('boot'), 'game');
  const built = await buildTestArea({
    gameDir: src,
    exclude: ['mods/Sodium.jar'],
    areaDir,
    helper: { path: path.join(helperDir, 'helper.jar'), fileName: 'mc-runtime-test-1.21.1-fabric-latest.jar' },
    changes: [
      { kind: 'write', relPath: 'config/new.toml', contents: 'x = 1' },
      { kind: 'write-bytes', relPath: 'mods/new.jar', contents: new Uint8Array([0x50, 0x4b, 3, 4]) },
      { kind: 'delete', relPath: 'mods/lithium.jar' },
      { kind: 'copy', relPath: 'mods/restored.jar', fromRelPath: '.mpa-backups/2026/mods/old.jar', sha256: sha('sha256', 'backup') },
      { kind: 'remove-dir', relPath: 'emptydir' },
      { kind: 'remove-dir', relPath: 'fulldir' },
    ],
  });
  assert.equal(built.helperRelPath, 'mods/mc-runtime-test-1.21.1-fabric-latest.jar');
  const area = await snapshot(areaDir);
  assert.equal(area['config/new.toml'], sha('sha256', 'x = 1'));
  assert.equal(area['mods/new.jar'], sha('sha256', new Uint8Array([0x50, 0x4b, 3, 4])));
  assert.equal(area['mods/lithium.jar'], undefined);
  assert.equal(area['mods/restored.jar'], sha('sha256', 'backup'));
  assert.equal(area['mods/mc-runtime-test-1.21.1-fabric-latest.jar'], sha('sha256', 'helper bytes'));
  assert.equal(area['fulldir/keep.txt'], sha('sha256', 'k'));
  await assert.rejects(fs.stat(path.join(areaDir, 'emptydir')));
  const options = await fs.readFile(path.join(areaDir, 'options.txt'), 'utf8');
  assert.equal(options, 'pauseOnLostFocus:false\r\nfov:0.5\r\nonboardAccessibility:false\r\nnarrator:0\r\n');
  // The user's folder is byte-identical and gained nothing.
  assert.deepEqual(await snapshot(src), before);
  await fs.stat(path.join(src, 'emptydir'));
});

test('FR-6: a copy whose source changed is refused', async () => {
  const src = await userInstance();
  const area = await tmp('area');
  await assert.rejects(
    applyChanges(area, src, [{ kind: 'copy', relPath: 'mods/x.jar', fromRelPath: 'mods/lithium.jar', sha256: sha('sha256', 'other') }]),
    /changed/,
  );
});

test('FR-6: paths escaping the area (or reading outside the game folder) are refused before anything is written', async () => {
  const src = await userInstance();
  const area = await tmp('area');
  for (const bad of ['../evil.jar', 'mods/../../evil.jar', '/etc/passwd', 'C:/Windows/evil.dll', 'C:evil', '', '.']) {
    await assert.rejects(applyChanges(area, src, [
      { kind: 'write', relPath: 'ok.txt', contents: 'fine' },
      { kind: 'write', relPath: bad, contents: 'evil' },
    ]), AreaPathError, bad);
  }
  await assert.rejects(
    applyChanges(area, src, [{ kind: 'copy', relPath: 'mods/x.jar', fromRelPath: '../outside.jar', sha256: 'aa' }]),
    AreaPathError,
  );
  assert.deepEqual(await listFiles(area), []); // validation happens before the first write
  assert.equal(normalizeRelPath('mods\\a.jar'), 'mods/a.jar');
  assert.equal(normalizeRelPath('./mods//a.jar'), 'mods/a.jar');
});

test('FR-11: the fingerprint is stable for the same bytes and settings and changes with any of them', async () => {
  const a = await tmp('fp');
  await put(a, 'mods/a.jar', 'A');
  await put(a, 'config/c.txt', 'C');
  await put(a, 'mods/helper.jar', 'H1');
  const b = await tmp('fp');
  await put(b, 'config/c.txt', 'C');
  await put(b, 'mods/a.jar', 'A');
  await put(b, 'mods/helper.jar', 'H2'); // ignored path
  const input = { minecraftVersion: '1.21.1', loader: { family: 'fabric', version: '0.20.1' }, jvmArgs: ['-Xmx2048m'] };
  const fa = await fingerprintArea(a, input, ['mods/helper.jar']);
  assert.equal(fa, await fingerprintArea(a, input, ['mods/helper.jar']));
  assert.equal(fa, await fingerprintArea(b, input, ['mods/helper.jar']));
  assert.notEqual(fa, await fingerprintArea(a, { ...input, jvmArgs: ['-Xmx4096m'] }, ['mods/helper.jar']));
  assert.notEqual(fa, await fingerprintArea(a, { ...input, loader: { family: 'fabric', version: '0.16.0' } }, ['mods/helper.jar']));
  await put(b, 'mods/a.jar', 'A!');
  assert.notEqual(fa, await fingerprintArea(b, input, ['mods/helper.jar']));
  await put(b, 'mods/a.jar', 'A');
  await fs.rename(path.join(b, 'config', 'c.txt'), path.join(b, 'config', 'd.txt'));
  assert.notEqual(fa, await fingerprintArea(b, input, ['mods/helper.jar']));
});

// ---------------------------------------------------------------------------------------------------
// Evidence, reuse, locks

function stored(fingerprint: string, run: Partial<StoredResult['run']>, bootId: string): StoredResult {
  return {
    schema: 'mpa-testboot-result/1',
    bootId,
    instanceKey: 'k',
    fingerprint,
    startedAt: '',
    finishedAt: '',
    run: { kind: 'exited', exitCode: 0, worldEntered: true, durationMs: 1, ...run },
  };
}

test('FR-11: only an earlier byte-identical PASS is reused, newest first', async () => {
  const inst = await tmp('inst');
  const t = Date.UTC(2026, 11, 4, 12);
  const ids = [0, 1, 2, 3].map((i) => newBootId(new Date(t + i * 1000)));
  const write = async (id: string, r: StoredResult): Promise<void> => put(inst, `${id}/result.json`, JSON.stringify(r));
  await write(ids[0]!, stored('F', {}, ids[0]!)); // older pass
  await write(ids[1]!, stored('F', {}, ids[1]!)); // newest pass for F
  await write(ids[2]!, stored('F', { exitCode: 1 }, ids[2]!)); // newer, but failed
  await write(ids[3]!, stored('G', {}, ids[3]!)); // other content
  const hit = await findReusablePass(inst, 'F');
  assert.equal(hit?.result.bootId, ids[1]);
  assert.equal(await findReusablePass(inst, 'H'), undefined);
  await write(ids[1]!, stored('F', { worldEntered: false }, ids[1]!));
  await write(ids[0]!, stored('F', { kind: 'timed-out', exitCode: null }, ids[0]!));
  assert.equal(await findReusablePass(inst, 'F'), undefined);
});

test('FR-11: evidence keeps the newest 10 boots per instance; leftover areas are removed', async () => {
  const inst = await tmp('inst');
  const t = Date.UTC(2026, 11, 4, 12);
  const ids: string[] = [];
  for (let i = 0; i < 13; i++) {
    const id = newBootId(new Date(t + i * 60_000));
    ids.push(id);
    await put(inst, `${id}/boot.log`, `boot ${i}`);
  }
  await put(inst, `${ids[12]}/game/mods/a.jar`, 'leftover');
  await put(inst, `${ids[12]}/home/x`, 'leftover');
  await put(inst, '.lock', '1'); // not a boot folder
  assert.deepEqual(await removeLeftoverAreas(inst), [`${ids[12]}/game`, `${ids[12]}/home`]);
  const removed = await pruneEvidence(inst, 10);
  assert.deepEqual(removed, ids.slice(0, 3));
  assert.deepEqual(await listBoots(inst), ids.slice(3));
  await fs.stat(path.join(inst, ids[12]!, 'boot.log'));
});

test('FR-10: a live lock makes a second boot busy; a stale lock (dead pid) is taken over', async () => {
  const dir = await tmp('lock');
  const lock = path.join(dir, '.lock');
  assert.equal(await acquireLock(lock), true);
  assert.equal(await acquireLock(lock), false); // same live process → busy
  await releaseLock(lock);
  assert.equal(await acquireLock(lock), true);
  await releaseLock(lock);
  // A pid that is certainly dead: a child that already exited.
  const dead = spawnSync(process.execPath, ['-e', 'process.stdout.write(String(process.pid))'], { encoding: 'utf8' });
  await fs.writeFile(lock, dead.stdout.trim());
  assert.equal(await acquireLock(lock), true);
  assert.equal((await fs.readFile(lock, 'utf8')).trim(), String(process.pid));
  await releaseLock(lock);
  await assert.rejects(fs.stat(lock));
});

// ---------------------------------------------------------------------------------------------------
// Log parsing on the spike's real lines (2026-12-04, logs/12-final-verify-good.log and 09-broken-nogui.log)

const FATAL = ['Incompatible mods? found!', 'A mod crashed on startup!'];

test('FR-7: the helper mod success line marks a world entered, also when split across chunks', () => {
  const w = new LogWatcher(FATAL);
  assert.equal(w.push('[17:06:25] [Server thread/INFO]: TestFunctions: []\r\r\n[17:06:25] [Render thread/INFO]: No tests found, Success'), undefined);
  assert.equal(w.worldEntered, false);
  w.push('fully finished.\r\r\n[17:06:28] [Render thread/INFO]: Stopping!\r\r\n');
  assert.equal(w.worldEntered, true);
  assert.equal(w.fatalLine, undefined);
});

test('FR-9: the broken-pack line is reported as fatal; stderr and stdout lines are kept apart', () => {
  const w = new LogWatcher(FATAL);
  w.push('[16:59:51] [main/WARN]: Mod resolution failed\r\r\n[16:59:51] [main/ERR', 'out');
  w.push('net.fabricmc.loader.impl.FormattedException: Some of your mods are incompatible\r\n', 'err');
  const fatal = w.push('OR]: Incompatible mods found!\r\r\n', 'out');
  assert.equal(fatal, '[16:59:51] [main/ERROR]: Incompatible mods found!');
  assert.equal(w.fatalLine, fatal);
  assert.equal(w.worldEntered, false);
  w.push('Process mc-client-fabric/1.21.1/0.20.1 failed with code 1\r\r\n');
  assert.match(w.tail, /failed with code 1/);
  const crash = new LogWatcher(FATAL);
  crash.push('[main/ERROR]: A mod crashed on startup!');
  assert.equal(crash.end(), '[main/ERROR]: A mod crashed on startup!');
});

test('FR-9: the log tail is bounded', () => {
  const w = new LogWatcher([], 1000);
  for (let i = 0; i < 100; i++) w.push(`line ${i} ${'x'.repeat(50)}\n`);
  assert.ok(w.tail.length <= 1000);
  assert.match(w.tail, /line 99/);
});

// ---------------------------------------------------------------------------------------------------
// Game-file verification

test('FR-11: game files are checked against the version JSON / asset index hashes; mismatches are deleted', async () => {
  const mc = await tmp('mc');
  const client = 'client jar';
  const lib = 'vanilla lib';
  const fabricLib = 'fabric lib';
  const asset = 'asset bytes';
  const assetHash = sha('sha1', asset);
  const badAssetHash = sha('sha1', 'expected');
  const index = JSON.stringify({ objects: { 'a.png': { hash: assetHash, size: asset.length }, 'b.ogg': { hash: badAssetHash, size: 8 } } });
  await put(mc, 'versions/1.21.1/1.21.1.json', JSON.stringify({
    id: '1.21.1',
    downloads: { client: { sha1: sha('sha1', client), size: client.length } },
    assetIndex: { id: '17', sha1: sha('sha1', index) },
    libraries: [
      { name: 'org.lwjgl:lwjgl:3.3.3', downloads: { artifact: { path: 'org/lwjgl/lwjgl/3.3.3/lwjgl-3.3.3.jar', sha1: sha('sha1', lib), size: lib.length } } },
      { name: 'ca.weblite:java-objc-bridge:1.1', downloads: { artifact: { path: 'ca/weblite/x.jar', sha1: sha('sha1', 'mac only') } } },
    ],
  }));
  await put(mc, 'versions/fabric-loader-0.20.1-1.21.1/fabric-loader-0.20.1-1.21.1.json', JSON.stringify({
    id: 'fabric-loader-0.20.1-1.21.1',
    inheritsFrom: '1.21.1',
    libraries: [{ name: 'net.fabricmc:fabric-loader:0.20.1', sha1: sha('sha1', fabricLib) }],
  }));
  await put(mc, 'versions/fabric-loader-0.20.1-1.21.1/fabric-loader-0.20.1-1.21.1.jar', client);
  await put(mc, 'libraries/org/lwjgl/lwjgl/3.3.3/lwjgl-3.3.3.jar', lib);
  await put(mc, 'libraries/net/fabricmc/fabric-loader/0.20.1/fabric-loader-0.20.1.jar', 'TAMPERED');
  await put(mc, 'assets/indexes/17.json', index);
  await put(mc, `assets/objects/${assetHash.slice(0, 2)}/${assetHash}`, asset);
  await put(mc, `assets/objects/${badAssetHash.slice(0, 2)}/${badAssetHash}`, 'tampered');

  const check = await verifyGameFiles(mc, '1.21.1', '0.20.1');
  assert.deepEqual(check.mismatched, [
    `assets/objects/${badAssetHash.slice(0, 2)}/${badAssetHash}`,
    'libraries/net/fabricmc/fabric-loader/0.20.1/fabric-loader-0.20.1.jar',
  ]);
  assert.deepEqual(check.missing, []); // the macOS-only library is not required
  assert.equal(check.checked, 6);
  await assert.rejects(fs.stat(path.join(mc, 'libraries/net/fabricmc/fabric-loader/0.20.1/fabric-loader-0.20.1.jar')));
  assert.ok(check.files['versions/fabric-loader-0.20.1-1.21.1/fabric-loader-0.20.1-1.21.1.jar']);

  // A manifest with the right sha1 for the version JSON passes it; a wrong one flags it.
  const vjson = await fs.readFile(path.join(mc, 'versions/1.21.1/1.21.1.json'));
  const manifest = path.join(mc, 'manifest.json');
  await fs.writeFile(manifest, `{"url":"https://piston-meta.mojang.com/v1/packages/${sha('sha1', vjson)}/1.21.1.json"}`);
  assert.ok(!(await verifyGameFiles(mc, '1.21.1', '0.20.1', manifest)).mismatched.includes('versions/1.21.1/1.21.1.json'));
  await fs.writeFile(manifest, `{"url":"https://piston-meta.mojang.com/v1/packages/${'0'.repeat(40)}/1.21.1.json"}`);
  assert.ok((await verifyGameFiles(mc, '1.21.1', '0.20.1', manifest)).mismatched.includes('versions/1.21.1/1.21.1.json'));
});

test('maven coordinates map to repository paths', () => {
  assert.equal(mavenPath('net.fabricmc:sponge-mixin:0.17.5+mixin.0.8.7'), 'net/fabricmc/sponge-mixin/0.17.5+mixin.0.8.7/sponge-mixin-0.17.5+mixin.0.8.7.jar');
  assert.equal(mavenPath('org.lwjgl:lwjgl:3.3.3:natives-windows'), 'org/lwjgl/lwjgl/3.3.3/lwjgl-3.3.3-natives-windows.jar');
  assert.equal(mavenPath('a:b'), undefined);
});

// ---------------------------------------------------------------------------------------------------
// Availability, isolation, settings

const game = (mc = '1.21.1', family = 'fabric') => ({ minecraftVersion: mc, loader: { family, version: '0.20.1' } });

test('FR-12: availability reasons for loader, platform and helper pin; download size when nothing is cached', async () => {
  const cacheDir = await tmp('cache');
  const win = new HeadlessMcRunner({ cacheDir, platform: 'win32', arch: 'x64', env: {} });
  assert.deepEqual((await win.availability(game('1.21.1', 'neoforge'))).ok, false);
  assert.equal(((await win.availability(game('1.21.1', 'neoforge'))) as { reason: string }).reason, 'loader');
  assert.equal(((await win.availability(game('1.19.2'))) as { reason: string }).reason, 'no-helper-build');
  for (const [platform, arch] of [['linux', 'x64'], ['darwin', 'arm64'], ['win32', 'arm64'], ['freebsd', 'x64']] as const) {
    const r = await new HeadlessMcRunner({ cacheDir, platform, arch, env: {} }).availability(game());
    assert.equal((r as { reason: string }).reason, 'platform', `${platform}-${arch}`);
  }
  assert.equal(win.cacheLocation(), path.resolve(cacheDir));
  assert.equal(new HeadlessMcRunner({ env: { MPA_TESTBOOT_CACHE: path.join(cacheDir, 'x') } }).cacheLocation(), path.join(path.resolve(cacheDir), 'x'));
  const ok = await win.availability(game());
  assert.equal(ok.ok, true);
  if (ok.ok) {
    const runner = runnerPinFor('win32', 'x64')!;
    const helper = helperPinFor('1.21.1', 'fabric')!;
    assert.equal(ok.downloadBytes, runner.size + helper.size + 900_000_000);
    assert.equal(ok.cacheDir, path.resolve(cacheDir));
    assert.ok(ok.freeDiskBytes > 0 && ok.freeMemoryBytes > 0);
  }
});

test('pins: one proven platform (windows-x64), every pin has a source, a date and a sha256', () => {
  assert.deepEqual(RUNNER_PINS.filter((p) => p.proven).map((p) => `${p.platform}-${p.arch}`), ['win32-x64']);
  for (const p of [...RUNNER_PINS, ...HELPER_PINS]) {
    assert.match(p.sha256, /^[0-9a-f]{64}$/);
    assert.match(p.url, /^https:\/\/github\.com\/headlesshq\//);
    assert.ok(p.source && p.measuredAt === '2026-12-04' && p.size > 0);
  }
  assert.deepEqual(HELPER_PINS.map((p) => p.minecraftVersion), ['1.20.1', '1.20.4', '1.20.6', '1.21', '1.21.1', '1.21.4']);
});

test('FR-11: a run without verified runner/helper/game files is refused without starting anything', async () => {
  const cacheDir = await tmp('cache');
  const runner = createTestBootRunner({ cacheDir, platform: 'win32', arch: 'x64', env: {} });
  const r = await runner.run({
    area: { gameDir: await userInstance(), changes: [], exclude: [] },
    game: game(),
    javaPath: 'C:/jdk/bin/java.exe',
    jvmArgs: ['-Xmx2048m'],
    timeLimitMs: 1000,
    fatalPatterns: FATAL,
    instanceKey: 'k',
    reuseIdenticalPass: false,
  });
  assert.equal(r.kind, 'setup-failed');
  assert.match(r.detail ?? '', /prepare first/);
});

test('FR-6: HeadlessMC config and child env point only into the cache; this process env is untouched', async () => {
  assert.equal(javaHomeOf('C:\\Program Files\\Eclipse Adoptium\\jdk-21\\bin\\java.exe'), 'C:/Program Files/Eclipse Adoptium/jdk-21');
  assert.equal(javaHomeOf('/usr/lib/jvm/java-21/bin/java'), '/usr/lib/jvm/java-21');
  const cfg = hmcConfig({ javaHome: 'C:/jdk', gameDir: 'C:\\cache\\game', mcDir: 'C:\\cache\\mc' });
  assert.match(cfg, /^hmc\.java\.versions=C:\/jdk$/m);
  assert.match(cfg, /^hmc\.java\.download=false$/m);
  assert.match(cfg, /^hmc\.files\.game=C:\/cache\/game$/m);
  assert.match(cfg, /^hmc\.files\.mc=C:\/cache\/mc$/m);
  assert.match(cfg, /^hmc\.updater\.enabled=false$/m);
  const root = await tmp('home');
  const before = { ...process.env };
  const env = await isolatedEnv({ Path: 'x', AppData: 'C:/real', USERPROFILE: 'C:/Users/me', MPA_SETTINGS_FILE: 's' }, root, path.join(root, 'hmc'));
  assert.equal(env.APPDATA, path.join(root, 'AppData', 'Roaming'));
  assert.equal(env.AppData, undefined); // case variants replaced, not duplicated
  assert.equal(env.USERPROFILE, root);
  assert.equal(env.HOME, root);
  assert.equal(env.LOCALAPPDATA, path.join(root, 'AppData', 'Local'));
  assert.equal(env.TEMP, path.join(root, 'tmp'));
  assert.equal(env.HMC_FILES_LOCATION, path.join(root, 'hmc'));
  assert.equal(env.MPA_SETTINGS_FILE, undefined);
  assert.equal(env.Path, 'x');
  assert.ok(JSON.stringify({ ...process.env }) === JSON.stringify(before), "parent env changed");
});

test('instance keys map to stable, distinct, folder-safe names', () => {
  assert.equal(instanceSlug('C:\\Users\\me\\Prism\\pack'), instanceSlug('C:\\Users\\me\\Prism\\pack'));
  assert.notEqual(instanceSlug('a/b'), instanceSlug('a:b'));
  assert.match(instanceSlug('C:\\Users\\me\\Prism\\pack'), /^[A-Za-z0-9._-]+$/);
});

test('FR-8/FR-17: settings round-trip under testBoot, unknown keys kept, withdrawal removes consent, atomic write', async () => {
  const dir = await tmp('settings');
  const file = path.join(dir, 'nested', 'settings.json');
  const store = new FileTestBootSettingsStore({ file });
  assert.deepEqual(await store.read(), {});
  await put(dir, 'nested/settings.json', JSON.stringify({ theme: 'dark', testBoot: { future: 1 } }));
  await store.write({ consent: { givenAt: '2026-12-04T12:00:00Z' }, timeLimitSec: 300 });
  assert.deepEqual(await store.read(), { consent: { givenAt: '2026-12-04T12:00:00Z' }, timeLimitSec: 300 });
  let raw = JSON.parse(await fs.readFile(file, 'utf8')) as Record<string, unknown>;
  assert.deepEqual(raw, { theme: 'dark', testBoot: { future: 1, consent: { givenAt: '2026-12-04T12:00:00Z' }, timeLimitSec: 300 } });
  await store.write({ timeLimitSec: 600 });
  raw = JSON.parse(await fs.readFile(file, 'utf8')) as Record<string, unknown>;
  assert.deepEqual(raw, { theme: 'dark', testBoot: { future: 1, timeLimitSec: 600 } });
  assert.deepEqual(await fs.readdir(path.dirname(file)), ['settings.json']); // no temp file left
  assert.equal(defaultSettingsFile({ MPA_SETTINGS_FILE: 'X' }, 'win32'), 'X');
  assert.equal(defaultSettingsFile({ APPDATA: 'C:/R' }, 'win32'), path.join('C:/R', 'mpa', 'settings.json'));
  assert.equal(defaultSettingsFile({ XDG_CONFIG_HOME: '/cfg' }, 'linux'), path.join('/cfg', 'mpa', 'settings.json'));
});

test('FR-11: clearing the cache removes downloads and areas but keeps a settings file stored inside it', async () => {
  const cacheDir = await tmp('cache');
  await put(cacheDir, 'mc/assets/x', '12345');
  await put(cacheDir, 'areas/k/boot.log', '123');
  await put(cacheDir, 'conf/settings.json', '{}');
  const runner = new HeadlessMcRunner({ cacheDir, settingsFile: path.join(cacheDir, 'conf', 'settings.json'), env: {} });
  assert.deepEqual(await runner.clearCache(), { freedBytes: 8 });
  assert.deepEqual(await listFiles(cacheDir), ['conf/settings.json']);
});

test('FR-3: a first build (game folder not created yet) tests the request on an empty area; a file is refused', async () => {
  const parent = await tmp('first');
  const areaDir = path.join(await tmp('boot'), 'game');
  const built = await buildTestArea({
    gameDir: path.join(parent, 'not-yet'),
    exclude: [],
    areaDir,
    changes: [
      { kind: 'write', relPath: 'pack.toml', contents: 'name = "p"' },
      { kind: 'write-bytes', relPath: 'mods/a.jar', contents: new Uint8Array([0x50, 0x4b, 3, 4]) },
    ],
  });
  assert.equal(built.filesCopied, 0);
  const files = await listFiles(areaDir);
  assert.ok(files.includes('pack.toml') && files.includes('mods/a.jar') && files.includes('options.txt'));
  await put(parent, 'a-file', 'x');
  await assert.rejects(buildTestArea({ gameDir: path.join(parent, 'a-file'), exclude: [], areaDir: path.join(await tmp('boot'), 'game'), changes: [] }), /not a folder/);
});

test('FR-15: a left-out jar the request itself adds stays out of the test area (live bug: Sodium in a build)', async () => {
  const areaDir = path.join(await tmp('boot'), 'game');
  await buildTestArea({
    gameDir: path.join(await tmp('first'), 'new-pack'),
    exclude: ['mods/sodium-fabric-0.8.13+mc1.21.1.jar'],
    areaDir,
    changes: [
      { kind: 'write-bytes', relPath: 'mods/sodium-fabric-0.8.13+mc1.21.1.jar', contents: new Uint8Array([0x50, 0x4b, 3, 4]) },
      { kind: 'write-bytes', relPath: 'mods/lithium.jar', contents: new Uint8Array([0x50, 0x4b, 3, 4]) },
    ],
  });
  const files = await listFiles(areaDir);
  assert.ok(files.includes('mods/lithium.jar'));
  assert.ok(!files.some((f) => /sodium/i.test(f)), files.join(', '));
});
