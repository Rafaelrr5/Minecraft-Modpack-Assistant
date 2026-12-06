import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';

import { type DiagnoseFixPorts, type DiagnoseFixRunDetail, parseFixChoice, runDiagnoseFix } from './diagnose-fix.ts';
import { runUndo } from './history.ts';
import type { TestBootPorts } from './testboot-gate.ts';
import { run as runCli, withBareFix } from '../main.ts';
import {
  JVM_OVERHEAD_MB,
  OS_RESERVE_MB,
  heapBudgetMb,
  parseMinecraftVersion,
  renderLaunchProfileJson,
  type LaunchProfile,
  type MachineProbe,
  type PackState,
} from '../../core/index.ts';
import { GuardedInstanceFs } from '../../integration/instance-fs/index.ts';
import { PackwizFormat } from '../../integration/packwiz/index.ts';
import { fakeTransport, jarBytes, jarUrl, standardCatalog } from '../../core/crash-fixes/__fixtures__/fake-catalog.ts';

const LOG = readFileSync(
  fileURLToPath(new URL('../../core/crash-diagnosis/__fixtures__/wrong-game-version.log', import.meta.url)),
  'utf8',
);

function testBoot(passed: boolean, freeMemoryBytes = 64 * 1024 ** 3): TestBootPorts {
  return {
    runner: {
      availability: async () => ({ ok: true, downloadBytes: 0, cacheDir: '/c', freeMemoryBytes, freeDiskBytes: 500 * 1024 ** 3 }),
      prepare: async () => ({ ok: true }),
      run: async () =>
        (passed
          ? { kind: 'exited', exitCode: 0, worldEntered: true, logText: '', durationMs: 40_000 }
          : { kind: 'exited', exitCode: 1, worldEntered: false, logText: LOG, durationMs: 9_000 }) as never,
      clearCache: async () => ({ freedBytes: 0 }),
      cacheLocation: () => '/cache',
    },
    launcher: { discoverJdks: async () => [{ majorVersion: 21, javaPath: 'java' }] },
    settings: { read: async () => ({ consent: { givenAt: 'now' } }), write: async () => {} },
  };
}

function ports(over: Partial<DiagnoseFixPorts> = {}): DiagnoseFixPorts {
  return {
    instanceFs: new GuardedInstanceFs(),
    packFormat: new PackwizFormat(),
    provider: standardCatalog(),
    transport: fakeTransport(),
    testBoot: testBoot(true),
    ...over,
  };
}

/** A built + installed Fabric 1.21.1 pack whose Fabric API is the 1.20.1 build, with the spike's crash log. */
async function brokenPack(): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), 'mpa-fix-'));
  const catalog = standardCatalog();
  const state: PackState = {
    name: 'Fix Test',
    packVersion: '0.1.0',
    minecraft: parseMinecraftVersion('1.21.1'),
    loader: { family: 'fabric', version: '0.16.5' },
    mods: [catalog.pinned('fabric-api', 'fapi-old')],
  };
  await new PackwizFormat().writePack(state, dir);
  const profile: LaunchProfile = {
    name: 'Fix Test',
    minecraftVersion: '1.21.1',
    loader: state.loader,
    java: { majorVersion: 21, rationale: 'Minecraft 1.21.1 requires Java 21.' },
    memory: { xmxMb: 4096, jvmArgs: ['-Xmx4096m'], rationale: 'test' },
    source: 'packwiz',
    generatedBy: 'test',
  };
  await writeFile(path.join(dir, 'mpa-launch.json'), renderLaunchProfileJson(profile));
  await mkdir(path.join(dir, 'mods'), { recursive: true });
  await writeFile(path.join(dir, 'mods', 'fabric-api-0.92.13+1.20.1.jar'), jarBytes('fapi-old'));
  await mkdir(path.join(dir, 'logs'));
  await writeFile(path.join(dir, 'logs', 'latest.log'), LOG);
  return dir;
}

/** Every file under `dir` with its sha256 — the "nothing written" check. */
async function snapshot(dir: string, skip: readonly string[] = []): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  const walk = async (rel: string): Promise<void> => {
    for (const entry of await readdir(path.join(dir, rel), { withFileTypes: true })) {
      const child = rel === '' ? entry.name : `${rel}/${entry.name}`;
      if (skip.includes(child)) continue;
      if (entry.isDirectory()) await walk(child);
      else out[child] = createHash('sha256').update(await readFile(path.join(dir, child))).digest('hex');
    }
  };
  await walk('');
  return out;
}

async function run(dir: string, fix: 'list' | 'all' | number[], extra: Record<string, unknown> = {}, p = ports()) {
  let out = '';
  let detail: DiagnoseFixRunDetail | undefined;
  const code = await runDiagnoseFix({ instancePath: dir, fix, ...extra }, p, (t) => (out += t), (d) => (detail = d));
  return { code, out, detail: detail! };
}

test('FR-16: `--fix` alone lists fixes; numbers and "all" choose them', () => {
  assert.deepEqual(withBareFix(['--instance', 'x', '--fix']), ['--instance', 'x', '--fix=list']);
  assert.deepEqual(withBareFix(['--fix', '--json']), ['--fix=list', '--json']);
  assert.deepEqual(withBareFix(['--fix', '2', '--apply']), ['--fix', '2', '--apply']);
  assert.deepEqual(parseFixChoice('1, 3'), [1, 3]);
  assert.equal(parseFixChoice('all'), 'all');
  assert.equal(parseFixChoice('zero'), null);
  assert.equal(parseFixChoice('0'), null);
});

test('AC-9: listing and previewing fixes leave every file byte-identical', async () => {
  const dir = await brokenPack();
  const before = await snapshot(dir);

  const listed = await run(dir, 'list');
  assert.equal(listed.code, 0);
  assert.match(listed.out, /1\. Replace Fabric API 0\.92\.13\+1\.20\.1 with 0\.116\.7\+1\.21\.1/);
  assert.match(listed.out, /Nothing has been changed/);

  const preview = await run(dir, [1]);
  assert.equal(preview.code, 0, preview.out);
  assert.match(preview.out, /- remove mods\/fabric-api-0\.92\.13\+1\.20\.1\.jar/);
  assert.match(preview.out, /\+ write {2}mods\/fabric-api-0\.116\.7\+1\.21\.1\.jar/);
  assert.match(preview.out, /Dry-run — nothing written/);

  assert.deepEqual(await snapshot(dir), before);
});

test('AC-10 + AC-13: apply writes description and verified jar together, records history, re-diagnosis says fixed, undo restores', async () => {
  const dir = await brokenPack();
  const before = await snapshot(dir);

  const applied = await run(dir, [1], { apply: true });
  assert.equal(applied.code, 0, applied.out);
  assert.match(applied.out, /Tested: your pack started a world in 40 s/);
  assert.match(applied.out, /Fix applied/);
  assert.doesNotMatch(applied.out, /Nothing was changed — this is a read-only diagnosis/, 'a fix never claims to be read-only (live finding)');
  assert.equal(applied.detail.applied, true);

  const toml = await readFile(path.join(dir, 'mods', 'fabric-api.pw.toml'), 'utf8');
  assert.match(toml, /fabric-api-0\.116\.7\+1\.21\.1\.jar/);
  assert.deepEqual(new Uint8Array(await readFile(path.join(dir, 'mods', 'fabric-api-0.116.7+1.21.1.jar'))), jarBytes('fapi-new'));
  await assert.rejects(stat(path.join(dir, 'mods', 'fabric-api-0.92.13+1.20.1.jar')), 'the old jar is gone');

  const [id] = await readdir(path.join(dir, '.mpa-backups'));
  const entry = JSON.parse(await readFile(path.join(dir, '.mpa-backups', id!, '.mpa-change.json'), 'utf8'));
  assert.equal(entry.label, 'Fix: replace fabric-api with its 1.21.1 build');
  assert.deepEqual(entry.testBoot, { outcome: 'passed', durationMs: 40_000 });

  // The original log, diagnosed again, now reads as already fixed (FR-14).
  const again = await run(dir, 'list');
  assert.equal(again.detail.plan?.items[0]?.status, 'already-fixed');
  assert.equal(again.detail.plan?.proposals.length, 0);
  assert.match(again.out, /Already fixed/);

  // `mpa undo` puts every file back byte for byte.
  const undone = await runUndo({ instancePath: dir, apply: true }, new GuardedInstanceFs(), () => {});
  assert.equal(undone, 0);
  assert.deepEqual(await snapshot(dir, ['.mpa-backups']), before);
});

test('AC-11: a failed test boot writes nothing and records nothing; keep anyway applies and says so', async () => {
  const dir = await brokenPack();
  const before = await snapshot(dir);

  const refused = await run(dir, [1], { apply: true }, ports({ testBoot: testBoot(false) }));
  assert.equal(refused.code, 1);
  assert.match(refused.out, /would stop your pack from starting/);
  assert.equal(refused.detail.applied, false);
  assert.equal(refused.detail.testBoot?.outcome, 'failed');
  assert.deepEqual(await snapshot(dir), before, 'every file is byte-identical and no history folder exists');

  const kept = await run(dir, [1], { apply: true, testBoot: { keepAnyway: true } }, ports({ testBoot: testBoot(false) }));
  assert.equal(kept.code, 0, kept.out);
  const [id] = await readdir(path.join(dir, '.mpa-backups'));
  const entry = JSON.parse(await readFile(path.join(dir, '.mpa-backups', id!, '.mpa-change.json'), 'utf8'));
  assert.equal(entry.testBoot.keptDespiteFailure, true);
});

test('0029 AC-26 (amended 2026-12-06): a fix whose test boot cannot run right now is not kept; --no-test-boot keeps it untested', async () => {
  const dir = await brokenPack();
  const before = await snapshot(dir);
  const lowMemory = ports({ testBoot: testBoot(true, 600 * 1024 ** 2) });

  const refused = await run(dir, [1], { apply: true }, lowMemory);
  assert.equal(refused.code, 1);
  assert.equal(refused.detail.applied, false);
  assert.equal(refused.detail.testBoot?.temporary, true);
  assert.equal(refused.detail.testBoot?.notAvailableReason, 'low-memory');
  assert.match(refused.out, /can't run right now/);
  assert.deepEqual(await snapshot(dir), before, 'every file is byte-identical and no history folder exists');

  const kept = await run(dir, [1], { apply: true, testBoot: { keepAnyway: true } }, lowMemory);
  assert.equal(kept.code, 1, '--keep-anyway is for failed tests only');
  assert.deepEqual(await snapshot(dir), before);

  const skipped = await run(dir, [1], { apply: true, testBoot: { noTestBoot: true } }, lowMemory);
  assert.equal(skipped.code, 0, skipped.out);
  const [id] = await readdir(path.join(dir, '.mpa-backups'));
  const entry = JSON.parse(await readFile(path.join(dir, '.mpa-backups', id!, '.mpa-change.json'), 'utf8'));
  assert.deepEqual(entry.testBoot, { outcome: 'skipped' });
});

test('0029 AC-16: a fix whose test cannot run on this PC at all (no Java 21) is kept and recorded "not tested"', async () => {
  const dir = await brokenPack();
  const noJava = { ...testBoot(true), launcher: { discoverJdks: async () => [] } };
  const result = await run(dir, [1], { apply: true }, ports({ testBoot: noJava }));
  assert.equal(result.code, 0, result.out);
  assert.equal(result.detail.applied, true);
  const [id] = await readdir(path.join(dir, '.mpa-backups'));
  const entry = JSON.parse(await readFile(path.join(dir, '.mpa-backups', id!, '.mpa-change.json'), 'utf8'));
  assert.deepEqual(entry.testBoot, { outcome: 'not-available' });
});

test('AC-12: a jar whose hash does not match refuses the whole fix; nothing is written', async () => {
  const dir = await brokenPack();
  const before = await snapshot(dir);
  const result = await run(dir, [1], { apply: true }, ports({ transport: fakeTransport([jarUrl('fapi-new')]) }));
  assert.equal(result.code, 1);
  assert.match(result.out, /could not be downloaded and checked/);
  assert.match(result.out, /hash mismatch/);
  assert.deepEqual(await snapshot(dir), before);
});

test('AC-15: --json is one parseable object with the proposals and the result', async () => {
  const dir = await brokenPack();
  const listed = await run(dir, 'list', { json: true });
  const parsed = JSON.parse(listed.out) as DiagnoseFixRunDetail;
  assert.equal(parsed.plan?.proposals[0]?.label, 'Fix: replace fabric-api with its 1.21.1 build');
  assert.equal(parsed.report?.findings[0]?.category, 'wrong-game-version');

  const applied = await run(dir, [1], { json: true, apply: true });
  const result = JSON.parse(applied.out) as DiagnoseFixRunDetail;
  assert.equal(result.applied, true);
  assert.equal(result.testBoot?.outcome, 'passed');
  assert.ok(result.request && !('changes' in result.request), 'jar bytes are not serialized');
});

test('a folder without a pack description is refused with a plain reason', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'mpa-fix-empty-'));
  await mkdir(path.join(dir, 'logs'));
  await writeFile(path.join(dir, 'logs', 'latest.log'), LOG);
  const result = await run(dir, 'list');
  assert.equal(result.code, 1);
  assert.match(result.out, /No pack description made by this tool/);
});

test('FR-11: when the pack\'s jars are not in the folder, only the description changes and install is suggested', async () => {
  const dir = await brokenPack();
  await rm(path.join(dir, 'mods', 'fabric-api-0.92.13+1.20.1.jar'));
  const transport = fakeTransport();
  const preview = await run(dir, [1], {}, ports({ transport }));
  assert.equal(preview.code, 0, preview.out);
  assert.deepEqual(preview.detail.request?.files.map((f) => f.relPath).sort(), ['index.toml', 'mods/fabric-api.pw.toml', 'pack.toml']);
  assert.match(preview.out, /Run `mpa install` afterwards/);
  assert.deepEqual(transport.fetched, [], 'nothing is downloaded for a pack whose jars are not installed');
});

test('FR-16: --apply without a chosen fix is a usage error, and nothing is read or written', async () => {
  const stderr = process.stderr.write;
  process.stderr.write = (() => true) as typeof process.stderr.write;
  try {
    assert.equal(await runCli(['diagnose', '--instance', 'nowhere', '--apply']), 2);
    assert.equal(await runCli(['diagnose', '--instance', 'nowhere', '--fix', '--apply']), 2);
    assert.equal(await runCli(['diagnose', '--instance', 'nowhere', '--fix', 'first']), 2);
  } finally {
    process.stderr.write = stderr;
  }
});

test('spec 0027 FR-8 x 0030 AC-7: a memory fix never exceeds what this PC can give', async () => {
  const dir = await brokenPack();
  const oom = readFileSync(fileURLToPath(new URL('../../core/crash-diagnosis/__fixtures__/oom.log', import.meta.url)), 'utf8');
  await writeFile(path.join(dir, 'logs', 'latest.log'), oom);
  const low = JSON.parse(await readFile(path.join(dir, 'mpa-launch.json'), 'utf8')) as LaunchProfile;
  await writeFile(path.join(dir, 'mpa-launch.json'), renderLaunchProfileJson({ ...low, memory: { ...low.memory, xmxMb: 1024, jvmArgs: ['-Xmx1024m'] } }));

  const free = await run(dir, 'list');
  const memory = free.detail.plan?.proposals.find((p) => p.kind === 'set-memory');
  assert.ok(memory?.launchChange, 'an out-of-memory crash gets a memory fix');
  const wanted = memory.launchChange.to;

  // A PC whose budget is 512 MB below the figure the pack wants.
  const totalRamMb = wanted - 512 + OS_RESERVE_MB + JVM_OVERHEAD_MB;
  const machine: MachineProbe = { read: async () => ({ totalRamMb, freeRamMb: 1000, cpuThreads: 8, os: 'win32', gpus: 'unknown' }) as never };
  const capped = await run(dir, 'list', {}, ports({ machine }));
  const fix = capped.detail.plan?.proposals.find((p) => p.kind === 'set-memory');
  assert.equal(fix?.launchChange?.to, heapBudgetMb(totalRamMb));
  assert.equal(fix?.launchChange?.to, wanted - 512);
  assert.match(fix?.summary ?? '', /as much as this computer allows/);
});
