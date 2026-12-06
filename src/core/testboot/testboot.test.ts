/**
 * Spec 0029 — the test-boot gate, with a fake runner and no game (CI never boots Minecraft).
 * Each test names the acceptance criterion it covers.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import type { LaunchProfile } from '../build/types.ts';
import type { PackState } from '../domain/index.ts';
import type {
  ApplyOptions,
  ChangePlan,
  FileChange,
  InstanceFs,
  RunnerAvailability,
  TestBootRequest,
  TestBootRun,
  TestBootRunner,
  TestBootSettings,
  TestBootSettingsStore,
} from '../ports/index.ts';
import { runDiagnosis } from '../crash-diagnosis/index.ts';
import { parseMinecraftVersion } from '../domain/index.ts';
import { limitText, runTestBootGate, testBootRecordOf, type TestBootGateInput } from './gate.ts';
import { defaultTimeLimitSec, findExclusions, needsTestBoot, parseMissingRequirements } from './rules.ts';
import { UNTESTABLE_MODS } from './untestable-mods.ts';
import { renderTestBoot } from './render.ts';

const fixtures = fileURLToPath(new URL('../crash-diagnosis/__fixtures__/', import.meta.url));
const WRONG_VERSION_LOG = readFileSync(`${fixtures}wrong-game-version.log`, 'utf8');
const PASS_LOG = '[Render thread/INFO]: No tests found, Successfully finished.\n[Render thread/INFO]: Stopping!\n';

const profile = (family = 'fabric'): LaunchProfile => ({
  name: 'Test pack',
  minecraftVersion: '1.21.1',
  loader: { family: family as 'fabric', version: '0.20.1' },
  java: { majorVersion: 21, rationale: 'MC 1.21.1 needs Java 21' },
  memory: { xmxMb: 2048, jvmArgs: ['-Xmx2048m'], rationale: 'small pack' },
  source: 'packwiz',
  generatedBy: 'test',
});

const state: PackState = {
  name: 'Test pack',
  packVersion: '1.0.0',
  minecraft: parseMinecraftVersion('1.21.1'),
  loader: { family: 'fabric', version: '0.20.1' },
  mods: [
    { name: 'Fabric API', slug: 'fabric-api', fileName: 'fabric-api-0.116.19+1.21.1.jar', side: 'both', provider: 'modrinth', download: { url: 'u', hashFormat: 'sha512', hash: 'h' } },
    { name: 'Sodium', slug: 'sodium', fileName: 'sodium-fabric-0.8.13+mc1.21.1.jar', side: 'client', provider: 'modrinth', download: { url: 'u', hashFormat: 'sha512', hash: 'h' } },
    { name: 'Iris', slug: 'iris', fileName: 'iris-fabric-1.8.1+mc1.21.1.jar', side: 'client', provider: 'modrinth', download: { url: 'u', hashFormat: 'sha512', hash: 'h' } },
  ],
} as PackState;

/** A fake instance: only `listFiles` is needed (the gate never writes). */
function fakeFs(files: string[]): InstanceFs {
  return {
    detectInstance: async () => null,
    readText: async () => null,
    listFiles: async (_dir: string, relDir?: string) => files.filter((f) => !relDir || f.startsWith(`${relDir}/`)),
    plan: (instanceDir: string, changes: readonly FileChange[]): ChangePlan => ({ instanceDir, changes }),
    apply: async (plan: ChangePlan, options: ApplyOptions) => {
      throw new Error(`the gate must never write the instance (${plan.changes.length} change(s), confirm=${options.confirm})`);
    },
  };
}

interface FakeRunner extends TestBootRunner {
  readonly requests: TestBootRequest[];
  prepared: number;
}

function fakeRunner(runs: Array<Partial<TestBootRun>>, availability: Partial<RunnerAvailability> = {}): FakeRunner {
  const requests: TestBootRequest[] = [];
  const runner: FakeRunner = {
    requests,
    prepared: 0,
    availability: async () =>
      ({ ok: true, downloadBytes: 0, cacheDir: '/cache', freeMemoryBytes: 8 * 1024 ** 3, freeDiskBytes: 50 * 1024 ** 3, ...availability }) as RunnerAvailability,
    prepare: async () => {
      runner.prepared += 1;
      return { ok: true };
    },
    run: async (request) => {
      requests.push(request);
      const next = runs.shift() ?? {};
      return { kind: 'exited', exitCode: 0, worldEntered: true, logText: PASS_LOG, durationMs: 62_000, ...next };
    },
    clearCache: async () => ({ freedBytes: 0 }),
    cacheLocation: () => '/cache',
  };
  return runner;
}

function settings(value: TestBootSettings = { consent: { givenAt: '2026-12-04T00:00:00Z' } }): TestBootSettingsStore & { value: TestBootSettings } {
  const s = {
    value,
    read: async () => s.value,
    write: async (v: TestBootSettings) => {
      s.value = v;
    },
  };
  return s;
}

const jdks = { discoverJdks: async () => [{ majorVersion: 21, javaPath: '/jdk21/bin/java' }] };
const addJar = (name: string): FileChange => ({ kind: 'write-bytes', relPath: `mods/${name}`, contents: new Uint8Array([1]) });

function gate(input: Partial<TestBootGateInput>, runner: TestBootRunner, files: string[] = ['mods/fabric-api-0.116.19+1.21.1.jar'], store = settings()) {
  return runTestBootGate(
    { gameDir: 'C:/packs/test', changes: [addJar('lithium-fabric-0.15.4+mc1.21.1.jar')], profile: profile(), state, ...input },
    { runner, launcher: jdks, settings: store, instanceFs: fakeFs(files) },
  );
}

test('AC-1: a compatible change passes and may be applied; history records "passed"', async () => {
  const runner = fakeRunner([{}]);
  const result = await gate({}, runner);
  assert.equal(result.outcome, 'passed');
  assert.equal(result.apply, true);
  assert.match(result.message, /started a world in 62 s/);
  assert.deepEqual(testBootRecordOf(result), { outcome: 'passed', durationMs: 62_000 });
  assert.equal(runner.requests.length, 1);
});

test('AC-2: a wrong-Minecraft-version mod fails, is not applied, and is named with both versions', async () => {
  const runner = fakeRunner([{ kind: 'fatal-line', exitCode: null, worldEntered: false, logText: WRONG_VERSION_LOG, fatalLine: 'Incompatible mods found!', durationMs: 9_700 }]);
  const result = await gate({ changes: [addJar('fabric-api-0.92.13+1.20.1.jar')] }, runner);
  assert.equal(result.outcome, 'failed');
  assert.equal(result.apply, false);
  assert.equal(testBootRecordOf(result), undefined, 'nothing is recorded for a request that is not applied');
  const top = result.diagnosis?.findings[0];
  assert.equal(top?.category, 'wrong-game-version');
  assert.match(top!.explanation, /Fabric API 0\.92\.13\+1\.20\.1 is built for Minecraft 1\.20 up to \(not including\) 1\.20\.2, but this pack is Minecraft 1\.21\.1/);
  assert.match(result.message, /would stop your pack from starting: Fabric API/);
  assert.match(renderTestBoot(result), /--keep-anyway/);
});

test('0010 extension: the spike log is no longer read as a missing dependency', () => {
  const report = runDiagnosis({ logText: WRONG_VERSION_LOG });
  assert.equal(report.summary.mostLikely, 'wrong-game-version');
  assert.ok(!report.findings.some((f) => f.category === 'missing-dependency'));
});

test('AC-3/AC-4: the test area is the game folder after the request, old jars and user files included', async () => {
  const runner = fakeRunner([{}]);
  const files = ['mods/lithium-fabric-0.15.3+mc1.21.1.jar', 'mods/my-own-mod.jar', 'config/my.toml'];
  await gate({ changes: [addJar('lithium-fabric-0.15.4+mc1.21.1.jar')] }, runner, files);
  const req = runner.requests[0]!;
  assert.equal(req.area.gameDir, 'C:/packs/test', 'the runner copies the real game folder (old jar, own mod, configs)');
  assert.deepEqual(req.area.exclude, []);
  assert.equal(req.area.changes.length, 1);
});

test('AC-5: Sodium and a mod that needs it are left out and the pass is "partial"', async () => {
  const files = ['mods/fabric-api-0.116.19+1.21.1.jar', 'mods/sodium-fabric-0.8.13+mc1.21.1.jar', 'mods/iris-fabric-1.8.1+mc1.21.1.jar'];
  const missingIris =
    "[main/ERROR]: Incompatible mods found!\n\t - Mod 'Iris' (iris) 1.8.1 requires any version of mod 'Sodium' (sodium), which is missing!\n";
  const runner = fakeRunner([{ kind: 'fatal-line', exitCode: null, worldEntered: false, logText: missingIris, durationMs: 9_000 }, {}]);
  const result = await gate({ changes: [addJar('lithium-fabric-0.15.4+mc1.21.1.jar')] }, runner, files);
  assert.equal(result.outcome, 'partial');
  assert.equal(result.apply, true);
  assert.deepEqual(result.excluded.map((e) => e.name), ['Sodium', 'Iris']);
  assert.match(result.message, /Tested 2 of 4 mods; Sodium and Iris can't be tested without a window/);
  assert.deepEqual(runner.requests[1]!.area.exclude, ['mods/sodium-fabric-0.8.13+mc1.21.1.jar', 'mods/iris-fabric-1.8.1+mc1.21.1.jar']);
  assert.deepEqual(testBootRecordOf(result)?.excluded, ['Sodium', 'Iris']);
});

test('AC-5: a request that only adds Sodium is "untestable", applied, with no boot', async () => {
  const runner = fakeRunner([]);
  const result = await gate({ changes: [addJar('sodium-fabric-0.8.13+mc1.21.1.jar')] }, runner);
  assert.equal(result.outcome, 'untestable');
  assert.equal(result.apply, true);
  assert.equal(runner.requests.length, 0);
  assert.match(result.message, /could not be tested/);
});

test('AC-6: the untestable list is data with evidence; removing an entry changes the result with no code change', () => {
  for (const e of UNTESTABLE_MODS) assert.match(e.evidence, /DOMAIN-KNOWLEDGE §10/);
  const jars = ['mods/sodium-fabric-0.8.13+mc1.21.1.jar'];
  assert.equal(findExclusions(jars, state).length, 1);
  assert.equal(findExclusions(jars, state, []).length, 0);
});

test('AC-7: reaching the title screen and closing without entering a world is not a pass', async () => {
  const runner = fakeRunner([{ kind: 'exited', exitCode: 0, worldEntered: false, logText: 'Stopping!' }]);
  const result = await gate({}, runner);
  assert.equal(result.outcome, 'failed');
  assert.equal(result.apply, false);
  assert.match(result.message, /closed before entering a world/);
});

test('AC-8: a timeout is not applied; a timed-out log with a crash is diagnosed', async () => {
  const quiet = await gate({}, fakeRunner([{ kind: 'timed-out', exitCode: null, worldEntered: false, logText: 'loading…' }]));
  assert.equal(quiet.outcome, 'timed-out');
  assert.equal(quiet.apply, false);
  assert.equal(quiet.diagnosis, undefined);
  const crashed = await gate(
    {},
    fakeRunner([{ kind: 'timed-out', exitCode: null, worldEntered: false, logText: '[main/ERROR]: A mod crashed on startup!\njava.lang.RuntimeException: Failed to create fence object' }]),
  );
  assert.ok(crashed.diagnosis && crashed.diagnosis.findings.length > 0);
});

test('AC-8/FR-9: the runner is told to stop on fatal lines and given a size-based limit', async () => {
  const runner = fakeRunner([{}]);
  await gate({}, runner);
  const req = runner.requests[0]!;
  assert.ok(req.fatalPatterns.some((p) => new RegExp(p).test('[main/ERROR]: Incompatible mods found!')));
  assert.ok(req.fatalPatterns.some((p) => new RegExp(p).test('[main/ERROR]: A mod crashed on startup!')));
  assert.equal(req.timeLimitMs, defaultTimeLimitSec(2) * 1000);
  assert.ok(defaultTimeLimitSec(2) >= 300);
  assert.ok(defaultTimeLimitSec(300) > defaultTimeLimitSec(2));
  const custom = fakeRunner([{}]);
  await gate({ timeLimitSec: 90 }, custom);
  assert.equal(custom.requests[0]!.timeLimitMs, 90_000);
  const short = await gate({ timeLimitSec: 20 }, fakeRunner([{ kind: 'timed-out', exitCode: null, worldEntered: false, logText: '' }]));
  assert.match(short.message, /within 20 s\./, 'a sub-minute limit never reads "0 min"');
  assert.equal(limitText(300), '5 min');
});

test('AC-10: a second boot of the same instance is refused; a cancel applies nothing', async () => {
  const busy = await gate({}, fakeRunner([{ kind: 'busy', exitCode: null, worldEntered: false, logText: '' }]));
  assert.equal(busy.outcome, 'busy');
  assert.equal(busy.apply, false);
  const cancelled = await gate({}, fakeRunner([{ kind: 'cancelled', exitCode: null, worldEntered: false, logText: '' }]));
  assert.equal(cancelled.outcome, 'cancelled');
  assert.equal(cancelled.apply, false);
});

test('AC-19: a touched file edited during the boot blocks the apply; an untouched file does not', async () => {
  const hashes = new Map<string, string | null>([['mods/lithium-fabric-0.15.4+mc1.21.1.jar', null], ['logs/latest.log', 'a']]);
  const fs: InstanceFs = { ...fakeFs([]), hashFile: async (_dir: string, rel: string) => hashes.get(rel) ?? null };
  const editDuringBoot = (rel: string): TestBootRunner => {
    const runner = fakeRunner([{}]);
    const run = runner.run;
    runner.run = async (request, signal) => {
      hashes.set(rel, `edited-${rel}`);
      return run(request, signal);
    };
    return runner;
  };
  const deps = (runner: TestBootRunner) => ({ runner, launcher: jdks, settings: settings(), instanceFs: fs });
  const input = { gameDir: 'C:/p', changes: [addJar('lithium-fabric-0.15.4+mc1.21.1.jar')], profile: profile(), state };

  const unrelated = await runTestBootGate(input, deps(editDuringBoot('logs/latest.log')));
  assert.equal(unrelated.outcome, 'passed');
  assert.equal(unrelated.apply, true);

  const touched = await runTestBootGate(input, deps(editDuringBoot('mods/lithium-fabric-0.15.4+mc1.21.1.jar')));
  assert.equal(touched.outcome, 'instance-changed');
  assert.equal(touched.apply, false);
  assert.match(touched.message, /changed while the test ran/);
  assert.equal(testBootRecordOf(touched), undefined);
});

test('AC-11: keep anyway applies a failed request and records it', async () => {
  const runner = fakeRunner([{ kind: 'exited', exitCode: 1, worldEntered: false, logText: WRONG_VERSION_LOG }]);
  const result = await gate({ keepAnyway: true }, runner);
  assert.equal(result.outcome, 'failed');
  assert.equal(result.apply, true);
  assert.equal(result.keptDespiteFailure, true);
  assert.deepEqual(testBootRecordOf(result), { outcome: 'failed', keptDespiteFailure: true, durationMs: 62_000 });
});

test('AC-12: quest text alone needs no boot; memory or loader settings do', () => {
  const w = (relPath: string): FileChange => ({ kind: 'write', relPath, contents: 'x' });
  assert.equal(needsTestBoot([w('config/ftbquests/quests/chapters/a.snbt')]), false);
  assert.equal(needsTestBoot([w('mpa-launch.json')]), true);
  assert.equal(needsTestBoot([w('pack.toml')]), true);
  assert.equal(needsTestBoot([w('instance.cfg')]), true);
  assert.equal(needsTestBoot([w('mods/sodium.pw.toml')]), false, 'packwiz metadata alone is not loaded by the game');
  assert.equal(needsTestBoot([w('kubejs/server_scripts/a.js')]), true);
});

test('AC-12: a request with nothing the game loads returns not-needed without asking the runner', async () => {
  const runner = fakeRunner([]);
  const result = await gate({ changes: [{ kind: 'write', relPath: 'config/ftbquests/quests/data.snbt', contents: 'x' }] }, runner);
  assert.equal(result.outcome, 'not-needed');
  assert.equal(result.apply, true);
  assert.equal(runner.prepared, 0);
});

test('AC-13: the boot uses the pack\'s Java major and -Xmx; no matching Java is not-available', async () => {
  const runner = fakeRunner([{}]);
  let preparedWith: string | undefined;
  const prepare = runner.prepare;
  runner.prepare = async (game, onProgress, javaPath) => {
    preparedWith = javaPath;
    return prepare(game, onProgress, javaPath);
  };
  await gate({}, runner);
  assert.equal(preparedWith, '/jdk21/bin/java', 'the download step runs the loader installer on the same Java');
  assert.equal(runner.requests[0]!.javaPath, '/jdk21/bin/java');
  assert.deepEqual(runner.requests[0]!.jvmArgs, ['-Xmx2048m']);
  const none = await runTestBootGate(
    { gameDir: 'C:/p', changes: [addJar('a.jar')], profile: profile(), state },
    { runner: fakeRunner([]), launcher: { discoverJdks: async () => [{ majorVersion: 17, javaPath: '/jdk17' }] }, settings: settings(), instanceFs: fakeFs([]) },
  );
  assert.equal(none.outcome, 'not-available');
  assert.equal(none.notAvailableReason, 'no-java');
  assert.equal(none.apply, true);
});

test('AC-15/AC-16 (amended 2026-12-06): a reason that cannot change by waiting applies the request as today and says why', async () => {
  const cases: Array<[string, () => Promise<Awaited<ReturnType<typeof gate>>>]> = [
    ['no-consent', () => gate({}, fakeRunner([]), undefined, settings({}))],
    ['loader', () => gate({ profile: profile('neoforge') }, fakeRunner([]))],
    ['platform', () => gate({}, fakeRunner([], { ok: false, reason: 'platform', detail: 'linux' } as never))],
    ['no-helper-build', () => gate({}, fakeRunner([], { ok: false, reason: 'no-helper-build', detail: '1.7.10' } as never))],
    [
      'no-java',
      () =>
        runTestBootGate(
          { gameDir: 'C:/p', changes: [addJar('a.jar')], profile: profile(), state },
          { runner: fakeRunner([]), launcher: { discoverJdks: async () => [] }, settings: settings(), instanceFs: fakeFs([]) },
        ),
    ],
  ];
  for (const [reason, run] of cases) {
    const result = await run();
    assert.equal(result.outcome, 'not-available', reason);
    assert.equal(result.notAvailableReason, reason);
    assert.equal(result.apply, true, `${reason}: applied as today`);
    assert.equal(result.temporary, undefined, `${reason}: not a temporary reason`);
    assert.match(result.message, /^Not tested: /);
    assert.deepEqual(testBootRecordOf(result), { outcome: 'not-available' });
  }
});

/** Every reason a test boot cannot run *right now*, each from where it really arises. */
function temporaryCases(): Array<[string, () => TestBootRunner, RegExp]> {
  const preparing = (reason: 'download-failed' | 'verification-failed') => (): TestBootRunner => ({
    ...fakeRunner([]),
    prepare: async () => ({ ok: false, reason, detail: 'x' }),
  });
  return [
    ['low-memory', () => fakeRunner([], { freeMemoryBytes: 512 * 1024 ** 2 }), /512 MB free, the pack uses 2048 MB\)\. Nothing was changed\. Close some programs/],
    ['low-disk', () => fakeRunner([], { freeDiskBytes: 1024 ** 3, downloadBytes: 900 * 1024 ** 2 }), /Free some disk space/],
    ['download-failed', preparing('download-failed'), /internet connection/],
    ['verification-failed', preparing('verification-failed'), /downloaded fresh/],
    ['setup-failed', () => fakeRunner([{ kind: 'setup-failed', exitCode: null, worldEntered: false, logText: '', detail: 'copy failed' }]), /Try again in a moment/],
  ];
}

test('AC-26 (amended 2026-12-06): a test that cannot run right now refuses the request: not applied, nothing recorded, says why and what to do', async () => {
  for (const [reason, runner, remedy] of temporaryCases()) {
    const result = await gate({}, runner());
    assert.equal(result.outcome, 'not-available', reason);
    assert.equal(result.notAvailableReason, reason);
    assert.equal(result.apply, false, `${reason}: not kept untested because of the moment`);
    assert.equal(result.temporary, true, reason);
    assert.equal(testBootRecordOf(result), undefined, `${reason}: no history entry`);
    assert.match(result.message, /can't run right now/, reason);
    assert.match(result.message, /Nothing was changed/, reason);
    assert.match(result.message, remedy, reason);
    const printed = renderTestBoot(result);
    assert.match(printed, /run the same command again, or keep it without a test by adding --no-test-boot/, reason);
    assert.doesNotMatch(printed, /--keep-anyway/, `${reason}: keep-anyway is for failed tests`);
  }
  const busy = await gate({}, fakeRunner([{ kind: 'busy', exitCode: null, worldEntered: false, logText: '' }]));
  assert.equal(busy.apply, false);
  assert.equal(busy.temporary, true, 'another boot of the same pack is temporary too');
  assert.match(renderTestBoot(busy), /--no-test-boot/);
});

test('AC-27 (amended 2026-12-06): keep-anyway does not keep an untested request; an explicit skip does', async () => {
  for (const [reason, runner] of temporaryCases()) {
    const kept = await gate({ keepAnyway: true }, runner());
    assert.equal(kept.apply, false, `${reason}: --keep-anyway is for failed tests only`);
    assert.equal(kept.keptDespiteFailure, undefined);
    const skipped = await gate({ skip: true }, runner());
    assert.equal(skipped.outcome, 'skipped', reason);
    assert.equal(skipped.apply, true);
    assert.deepEqual(testBootRecordOf(skipped), { outcome: 'skipped' });
  }
});

test('AC-28 (amended 2026-12-06): low memory is checked again a few times, saying so, before the request is refused', async () => {
  const free = [512, 700, 900, 4096].map((mb) => mb * 1024 ** 2);
  const recovering: TestBootRunner = {
    ...fakeRunner([{}]),
    availability: async () =>
      ({ ok: true, downloadBytes: 0, cacheDir: '/c', freeMemoryBytes: free.shift() ?? 0, freeDiskBytes: 50 * 1024 ** 3 }) as RunnerAvailability,
  };
  const slept: number[] = [];
  const progress: string[] = [];
  const deps = (runner: TestBootRunner) => ({
    runner,
    launcher: jdks,
    settings: settings(),
    instanceFs: fakeFs([]),
    memoryWait: { checks: 3, intervalMs: 10_000 },
    sleep: async (ms: number) => void slept.push(ms),
    onProgress: (m: string) => void progress.push(m),
  });
  const input = { gameDir: 'C:/p', changes: [addJar('lithium-fabric-0.15.4+mc1.21.1.jar')], profile: profile(), state };

  const passed = await runTestBootGate(input, deps(recovering));
  assert.equal(passed.outcome, 'passed', 'memory freed on the third re-check: the boot ran');
  assert.deepEqual(slept, [10_000, 10_000, 10_000]);
  assert.match(progress[0]!, /Not enough free memory for a test boot yet \(512 MB free, the pack uses 2048 MB\)\. Checking again in 10 s \(1 of 3\)/);

  slept.length = 0;
  const stillLow = await runTestBootGate(input, deps(fakeRunner([], { freeMemoryBytes: 600 * 1024 ** 2 })));
  assert.equal(stillLow.notAvailableReason, 'low-memory');
  assert.equal(stillLow.apply, false);
  assert.equal(slept.length, 3, 'bounded: three re-checks, then refused');

  const aborted = new AbortController();
  aborted.abort();
  const cancelled = await runTestBootGate(input, {
    ...deps(fakeRunner([], { freeMemoryBytes: 600 * 1024 ** 2 })),
    sleep: async () => {
      throw new Error('aborted');
    },
    signal: aborted.signal,
  });
  assert.equal(cancelled.outcome, 'cancelled');
  assert.equal(cancelled.apply, false);
});

test('FR-17 (amended 2026-12-06): an on-demand test that cannot run right now says so without talking about a change', async () => {
  const result = await gate({ onDemand: true, changes: [] }, fakeRunner([], { freeMemoryBytes: 512 * 1024 ** 2 }));
  assert.equal(result.temporary, true);
  assert.equal(result.onDemand, true);
  assert.match(result.message, /^Not tested right now: there is not enough free memory/);
  assert.doesNotMatch(renderTestBoot(result), /--no-test-boot/);
});

test('AC-15: without consent nothing is downloaded or run', async () => {
  const runner = fakeRunner([]);
  await gate({}, runner, undefined, settings({}));
  assert.equal(runner.prepared, 0);
  assert.equal(runner.requests.length, 0);
});

test('AC-17: an identical earlier pass is reused (the runner is asked to)', async () => {
  const runner = fakeRunner([{ reused: true, durationMs: 40 }]);
  const result = await gate({}, runner);
  assert.equal(runner.requests[0]!.reuseIdenticalPass, true);
  assert.equal(result.outcome, 'passed');
  assert.match(result.message, /already started a world with these exact files/);
});

test('AC-22: suspected conflicts are confirmed by a matching failure, "not reproduced" by a pass, silent when left out', async () => {
  const preflight = {
    conflicts: [
      { category: 'mixin', severity: 'warning', certainty: 'suspected', mods: ['fabric-api', 'iris'], explanation: 'x' },
      { category: 'mixin', severity: 'warning', certainty: 'suspected', mods: ['fabric-api', 'sodium'], explanation: 'y' },
    ],
    keybinds: [],
    summary: { certain: 0, suspected: 2 },
  } as never;
  const files = ['mods/fabric-api-0.116.19+1.21.1.jar', 'mods/iris-fabric-1.8.1+mc1.21.1.jar', 'mods/sodium-fabric-0.8.13+mc1.21.1.jar'];
  const pass = await gate({ preflight }, fakeRunner([{}]), files);
  assert.deepEqual(pass.conflicts, [{ mods: ['fabric-api', 'iris'], verdict: 'not-reproduced' }]);
  const fail = await gate({ preflight }, fakeRunner([{ kind: 'exited', exitCode: 1, worldEntered: false, logText: WRONG_VERSION_LOG }]), files);
  assert.ok(fail.conflicts.some((c) => c.verdict === 'confirmed' && c.mods.includes('fabric-api')));
  assert.ok(!pass.conflicts.some((c) => c.mods.includes('sodium')), 'a left-out suspect is never "not reproduced"');
});

test('AC-23: a pass after touching scripts says script errors were not checked', async () => {
  const result = await gate({ changes: [{ kind: 'write', relPath: 'kubejs/server_scripts/a.js', contents: 'x' }] }, fakeRunner([{}]));
  assert.equal(result.outcome, 'passed');
  assert.match(result.notChecked.join(' '), /Script errors \(KubeJS\) were not checked/);
});

test('FR-17: skip applies the request and records "skipped"; on-demand boots with no change', async () => {
  const skipped = await gate({ skip: true }, fakeRunner([]));
  assert.equal(skipped.outcome, 'skipped');
  assert.deepEqual(testBootRecordOf(skipped), { outcome: 'skipped' });
  const runner = fakeRunner([{}]);
  const onDemand = await gate({ changes: [], onDemand: true }, runner);
  assert.equal(onDemand.outcome, 'passed');
  assert.equal(runner.requests.length, 1);
  const broken = await gate({ changes: [], onDemand: true }, fakeRunner([{ kind: 'exited', exitCode: 1, worldEntered: false, logText: WRONG_VERSION_LOG }]));
  assert.match(broken.message, /^Your pack does not start: Fabric API/);
  assert.doesNotMatch(broken.message + renderTestBoot(broken), /this change|keep-anyway|Nothing was changed\./i);
});

test('missing-dependency lines are parsed with requirer and missing ids', () => {
  const parsed = parseMissingRequirements(
    "\t - Mod 'Iris' (iris) 1.8.1+mc1.21.1 requires version 0.6.0 or later of mod 'Sodium' (sodium), which is missing!",
  );
  assert.deepEqual(parsed.map((p) => [p.requirerName, p.requirerId, p.missingId]), [['Iris', 'iris', 'sodium']]);
});

test('FR-12 (amended 2026-12-06): a boot that stops with no crash report and no known cause is not called broken (live finding)', async () => {
  const silent = '[16:24:05] [Server thread/INFO]: Preparing start region for dimension minecraft:overworld\n[16:24:10] [Render thread/INFO]: Preparing spawn area: 18%\n';
  const result = await gate({}, fakeRunner([{ kind: 'exited', exitCode: 1, worldEntered: false, logText: silent }]));
  assert.equal(result.outcome, 'failed');
  assert.equal(result.apply, false, 'never kept');
  assert.equal(result.temporary, true, 'offered retry / keep without testing');
  assert.doesNotMatch(result.message, /would stop your pack from starting/);
  assert.match(result.message, /without saying why/);
  assert.equal(testBootRecordOf(result), undefined);

  // keep-anyway still applies a failed test, and says so.
  const kept = await gate({ keepAnyway: true }, fakeRunner([{ kind: 'exited', exitCode: 1, worldEntered: false, logText: silent }]));
  assert.equal(kept.apply, true);
  assert.equal(kept.keptDespiteFailure, true);
  assert.equal(kept.temporary, undefined);

  // A recognised cause is still a broken pack.
  const broken = await gate({}, fakeRunner([{ kind: 'exited', exitCode: 1, worldEntered: false, logText: WRONG_VERSION_LOG }]));
  assert.match(broken.message, /would stop your pack from starting/);
  assert.equal(broken.temporary, undefined);
});
