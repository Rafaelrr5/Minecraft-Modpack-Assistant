/**
 * Spec 0029 at the command level: `install` and `testboot` with a fake test-boot runner (no game).
 * The real guarded seam writes to a temp dir, so "nothing was written" is checked on disk.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import * as path from 'node:path';

import {
  type JarTransport,
  type PackState,
  type TestBootRun,
  type TestBootRunner,
  type TestBootSettings,
  hashBytes,
  parseMinecraftVersion,
  renderLaunchProfileJson,
} from '../../core/index.ts';
import { GuardedInstanceFs } from '../../integration/instance-fs/index.ts';
import { PackwizFormat } from '../../integration/packwiz/index.ts';
import { type InstallRunDetail, runInstall } from './install.ts';
import { consentText, runTestBootCommand } from './testboot.ts';
import type { TestBootPorts } from './testboot-gate.ts';

const JAR_URL = 'https://cdn.test/lithium.jar';
const JAR = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 7, 7, 7]);
const WRONG_VERSION =
  "[main/ERROR]: Incompatible mods found!\n\t - Mod 'Fabric API' (fabric-api) 0.92.13+1.20.1 requires any version between 1.20 (inclusive) and 1.20.2- (exclusive) of 'Minecraft' (minecraft), but only the wrong version is present: 1.21.1!\n";

const state: PackState = {
  name: 'Gate Pack',
  packVersion: '1.0.0',
  minecraft: parseMinecraftVersion('1.21.1'),
  loader: { family: 'fabric', version: '0.20.1' },
  mods: [
    {
      name: 'Lithium',
      slug: 'lithium',
      fileName: 'lithium-fabric-0.15.4+mc1.21.1.jar',
      side: 'both',
      provider: 'modrinth',
      download: { url: JAR_URL, hashFormat: 'sha512', hash: hashBytes(JAR, 'sha512') },
    },
  ],
};

const transport: JarTransport = {
  fetchBytes: async (u) => (u === JAR_URL ? { ok: true, status: 200, bytes: JAR } : { ok: false, status: 404, bytes: new Uint8Array() }),
};

async function builtInstance(t: { after: (fn: () => Promise<void>) => void }): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), 'mpa-gate-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await new PackwizFormat().writePack(state, dir);
  await writeFile(
    path.join(dir, 'mpa-launch.json'),
    renderLaunchProfileJson({
      name: 'Gate Pack',
      minecraftVersion: '1.21.1',
      loader: { family: 'fabric', version: '0.20.1' },
      java: { majorVersion: 21, rationale: 'x' },
      memory: { xmxMb: 2048, jvmArgs: ['-Xmx2048m'], rationale: 'x' },
      source: 'packwiz',
      generatedBy: 'test',
    }),
  );
  return dir;
}

function fakePorts(run: Partial<TestBootRun>, settings: TestBootSettings = { consent: { givenAt: 'now' } }) {
  const store = { value: settings, read: async () => store.value, write: async (v: TestBootSettings) => void (store.value = v) };
  const runner: TestBootRunner = {
    availability: async () => ({ ok: true, downloadBytes: 0, cacheDir: '/c', freeMemoryBytes: 16 * 1024 ** 3, freeDiskBytes: 100 * 1024 ** 3 }),
    prepare: async () => ({ ok: true }),
    run: async () => ({ kind: 'exited', exitCode: 0, worldEntered: true, logText: 'Successfully finished.', durationMs: 61_000, ...run }),
    clearCache: async () => ({ freedBytes: 5 * 1024 ** 2 }),
    cacheLocation: () => 'D:/mpa-cache',
  };
  const ports: TestBootPorts = { runner, launcher: { discoverJdks: async () => [{ majorVersion: 21, javaPath: 'java' }] }, settings: store };
  return { ports, store };
}

async function filesUnder(dir: string): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  const walk = async (rel: string) => {
    for (const e of await readdir(path.join(dir, rel), { withFileTypes: true })) {
      const child = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) await walk(child);
      else out[child] = createHash('sha256').update(await readFile(path.join(dir, child))).digest('hex');
    }
  };
  await walk('');
  return out;
}

test('spec 0029 AC-2 (install): a failed test boot writes nothing and exits 1', async (t) => {
  const dir = await builtInstance(t);
  const before = await filesUnder(dir);
  const { ports } = fakePorts({ kind: 'fatal-line', exitCode: null, worldEntered: false, logText: WRONG_VERSION });
  let out = '';
  const code = await runInstall({ instancePath: dir, apply: true }, transport, { packFormat: new PackwizFormat(), instanceFs: new GuardedInstanceFs(), testBoot: ports }, (s) => {
    out += s;
  });
  assert.equal(code, 1);
  assert.deepEqual(await filesUnder(dir), before, 'every file, including backups/history, is unchanged');
  assert.match(out, /would stop your pack from starting: Fabric API/);
  assert.match(out, /Nothing was changed/);
});

test('spec 0029 AC-1/FR-14 (install): a passed boot writes the jar and records "passed" in history', async (t) => {
  const dir = await builtInstance(t);
  const { ports } = fakePorts({});
  let out = '';
  const code = await runInstall({ instancePath: dir, apply: true }, transport, { packFormat: new PackwizFormat(), instanceFs: new GuardedInstanceFs(), testBoot: ports }, (s) => {
    out += s;
  });
  assert.equal(code, 0);
  assert.match(out, /Tested: your pack started a world in 61 s/);
  assert.ok((await readdir(path.join(dir, 'mods'))).includes('lithium-fabric-0.15.4+mc1.21.1.jar'));
  const [id] = await readdir(path.join(dir, '.mpa-backups'));
  const entry = JSON.parse(await readFile(path.join(dir, '.mpa-backups', id!, '.mpa-change.json'), 'utf8'));
  assert.deepEqual(entry.testBoot, { outcome: 'passed', durationMs: 61_000 });
});

test('spec 0029 AC-10/AC-11 (install): --no-test-boot skips; --keep-anyway keeps a failed request', async (t) => {
  const skipDir = await builtInstance(t);
  const failing = fakePorts({ kind: 'exited', exitCode: 1, worldEntered: false, logText: WRONG_VERSION });
  let code = await runInstall(
    { instancePath: skipDir, apply: true, testBoot: { noTestBoot: true } },
    transport,
    { packFormat: new PackwizFormat(), instanceFs: new GuardedInstanceFs(), testBoot: failing.ports },
    () => {},
  );
  assert.equal(code, 0);
  const keepDir = await builtInstance(t);
  let out = '';
  code = await runInstall(
    { instancePath: keepDir, apply: true, testBoot: { keepAnyway: true } },
    transport,
    { packFormat: new PackwizFormat(), instanceFs: new GuardedInstanceFs(), testBoot: failing.ports },
    (s) => {
      out += s;
    },
  );
  assert.equal(code, 0);
  assert.match(out, /Kept anyway, as you asked/);
  const [id] = await readdir(path.join(keepDir, '.mpa-backups'));
  const entry = JSON.parse(await readFile(path.join(keepDir, '.mpa-backups', id!, '.mpa-change.json'), 'utf8'));
  assert.equal(entry.testBoot.keptDespiteFailure, true);
});

// ---- spec 0029 FR-12/FR-13 (amended 2026-12-06): a test that can't run *right now* refuses the change.

/** The same fake ports, on a machine with only 600 MB free (the owner's laptop on a busy day). */
function lowMemoryPorts(): TestBootPorts {
  const { ports } = fakePorts({});
  return {
    ...ports,
    runner: {
      ...ports.runner,
      availability: async () => ({ ok: true, downloadBytes: 0, cacheDir: '/c', freeMemoryBytes: 600 * 1024 ** 2, freeDiskBytes: 100 * 1024 ** 3 }),
    },
  };
}

test('spec 0029 AC-26 (install): low memory right now writes nothing, records nothing, exits 1 and offers both ways forward', async (t) => {
  const dir = await builtInstance(t);
  const before = await filesUnder(dir);
  let out = '';
  let detail: InstallRunDetail | undefined;
  const code = await runInstall(
    { instancePath: dir, apply: true },
    transport,
    { packFormat: new PackwizFormat(), instanceFs: new GuardedInstanceFs(), testBoot: lowMemoryPorts() },
    (s) => (out += s),
    (d) => (detail = d),
  );
  assert.equal(code, 1);
  assert.deepEqual(await filesUnder(dir), before, 'no jar, no backup, no history entry');
  assert.match(out, /can't run right now: there is not enough free memory for this pack \(600 MB free, the pack uses 2048 MB\)/);
  assert.match(out, /Nothing was changed\. Close some programs/);
  assert.match(out, /run the same command again, or keep it without a test by adding --no-test-boot/);
  assert.equal(detail?.testBoot?.temporary, true, 'the structured result says it is temporary');
  assert.equal(detail?.testBoot?.notAvailableReason, 'low-memory');
  assert.equal(detail?.result, undefined, 'the apply step never ran');
});

test('spec 0029 AC-27 (install): --keep-anyway does not keep it untested; --no-test-boot does, recorded "skipped"', async (t) => {
  const dir = await builtInstance(t);
  const before = await filesUnder(dir);
  const ports = { packFormat: new PackwizFormat(), instanceFs: new GuardedInstanceFs(), testBoot: lowMemoryPorts() };
  assert.equal(await runInstall({ instancePath: dir, apply: true, testBoot: { keepAnyway: true } }, transport, ports, () => {}), 1);
  assert.deepEqual(await filesUnder(dir), before);

  assert.equal(await runInstall({ instancePath: dir, apply: true, testBoot: { noTestBoot: true } }, transport, ports, () => {}), 0);
  assert.ok((await readdir(path.join(dir, 'mods'))).includes('lithium-fabric-0.15.4+mc1.21.1.jar'));
  const [id] = await readdir(path.join(dir, '.mpa-backups'));
  const entry = JSON.parse(await readFile(path.join(dir, '.mpa-backups', id!, '.mpa-change.json'), 'utf8'));
  assert.deepEqual(entry.testBoot, { outcome: 'skipped' });
});

test('spec 0029 AC-16 (install): a reason waiting cannot fix (no Java 21) still applies and records "not tested"', async (t) => {
  const dir = await builtInstance(t);
  const { ports } = fakePorts({});
  let out = '';
  const code = await runInstall(
    { instancePath: dir, apply: true },
    transport,
    { packFormat: new PackwizFormat(), instanceFs: new GuardedInstanceFs(), testBoot: { ...ports, launcher: { discoverJdks: async () => [] } } },
    (s) => (out += s),
  );
  assert.equal(code, 0);
  assert.match(out, /Not tested: the Java version this pack needs was not found/);
  const [id] = await readdir(path.join(dir, '.mpa-backups'));
  const entry = JSON.parse(await readFile(path.join(dir, '.mpa-backups', id!, '.mpa-change.json'), 'utf8'));
  assert.deepEqual(entry.testBoot, { outcome: 'not-available' });
});

test('spec 0029 AC-15 (testboot): consent shows all three points, --yes records it, --withdraw removes it', async () => {
  const { ports, store } = fakePorts({}, {});
  const all = { ...ports, instanceFs: new GuardedInstanceFs(), packFormat: new PackwizFormat() };
  let out = '';
  await runTestBootCommand({ consent: true }, all, (s) => (out += s));
  assert.ok(out.includes(consentText('D:/mpa-cache')));
  assert.match(out, /stored in: D:\/mpa-cache/, 'AC-15: the location is stated before consent');
  assert.match(out, /1 GB/, 'AC-15: the download size is stated before consent');
  assert.match(out, /own Minecraft/);
  assert.equal(store.value.consent, undefined, 'showing the text records nothing');
  await runTestBootCommand({ consent: true, yes: true }, all, () => {});
  assert.ok((store.value as TestBootSettings).consent?.givenAt);
  await runTestBootCommand({ withdraw: true }, all, () => {});
  assert.equal(store.value.consent, undefined);
});

test('spec 0029 FR-17/AC-11 (testboot --instance): an on-demand test writes nothing', async (t) => {
  const dir = await builtInstance(t);
  const before = await filesUnder(dir);
  const { ports } = fakePorts({});
  let out = '';
  const code = await runTestBootCommand({ instancePath: dir }, { ...ports, instanceFs: new GuardedInstanceFs(), packFormat: new PackwizFormat() }, (s) => (out += s));
  assert.equal(code, 0);
  assert.match(out, /Tested: your pack started a world/);
  assert.deepEqual(await filesUnder(dir), before);
});

test('spec 0029 FR-11/FR-9 (testboot): clear cache and time limit settings', async () => {
  const { ports, store } = fakePorts({});
  const all = { ...ports, instanceFs: new GuardedInstanceFs(), packFormat: new PackwizFormat() };
  let out = '';
  await runTestBootCommand({ clearCache: true }, all, (s) => (out += s));
  assert.match(out, /5 MB freed/);
  await runTestBootCommand({ timeLimitSec: 600 }, all, () => {});
  assert.equal(store.value.timeLimitSec, 600);
  await runTestBootCommand({ timeLimitSec: 0 }, all, () => {});
  assert.equal(store.value.timeLimitSec, undefined);
  assert.equal(await runTestBootCommand({ timeLimitSec: -5 }, all, () => {}), 2);
});

test('spec 0029 FR-10: a relative and an absolute path to the same pack are one instance (same lock key)', async (t) => {
  const dir = await builtInstance(t);
  const keys: string[] = [];
  const { ports } = fakePorts({});
  const runner: TestBootRunner = {
    ...ports.runner,
    run: async (request, signal) => {
      keys.push(request.instanceKey);
      return ports.runner.run({ ...request, reuseIdenticalPass: false }, signal);
    },
  };
  const all = { ...ports, runner, instanceFs: new GuardedInstanceFs(), packFormat: new PackwizFormat() };
  await runTestBootCommand({ instancePath: dir }, all, () => {});
  await runTestBootCommand({ instancePath: path.relative(process.cwd(), dir) }, all, () => {});
  assert.equal(keys.length, 2);
  assert.equal(keys[0], keys[1]);
});
