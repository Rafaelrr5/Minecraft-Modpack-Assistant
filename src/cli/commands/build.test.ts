import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, writeFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { parse } from 'smol-toml';

import { runBuild, type BuildOptions, type BuildPorts, type BuildRunDetail } from './build.ts';
import { FakeProvider } from '../../core/orchestration/__fixtures__/fake-provider.ts';
import { EXIT_BLOCKED, UNSUPPORTED_MARKER_FILE } from '../../core/index.ts';
import { PackwizFormat } from '../../integration/packwiz/index.ts';
import { GuardedInstanceFs } from '../../integration/instance-fs/index.ts';

function ports(): BuildPorts {
  return { packFormat: new PackwizFormat(), instanceFs: new GuardedInstanceFs() };
}

function provider(): FakeProvider {
  return new FakeProvider([{ slug: 'sodium', projectId: 'pS', categories: ['optimization'] }]);
}

async function tempInstance(): Promise<string> {
  return mkdtemp(path.join(tmpdir(), 'mpa-build-'));
}

function baseOptions(instancePath: string): BuildOptions {
  return { loader: 'neoforge', loaderVersion: '21.1.62' /* synthetic pin */, minecraft: '1.21.1', include: ['sodium'], instancePath };
}

/** A set with a blocking issue: the mod has no build for this loader (spec 0006 `unresolved`). */
function blockedProvider(): FakeProvider {
  return new FakeProvider([
    { slug: 'sodium', projectId: 'pS', categories: ['optimization'] },
    { slug: 'fabric-only', projectId: 'pF', loaders: ['fabric'] },
  ]);
}

function blockedOptions(instancePath: string): BuildOptions {
  return { ...baseOptions(instancePath), include: ['sodium', 'fabric-only'] };
}

test('build is dry-run by default — prints a plan and writes nothing (AC-3)', async () => {
  const dir = await tempInstance();
  let out = '';
  const code = await runBuild(baseOptions(dir), provider(), ports(), (t) => {
    out += t;
  });

  assert.equal(code, 0);
  assert.match(out, /Build plan for/);
  assert.match(out, /Java 21/);
  assert.match(out, /-Xmx\d+m/);
  assert.match(out, /Dry-run — nothing written/);
  assert.deepEqual(await readdir(dir), [], 'the target directory is untouched on a dry-run');
});

test('build --apply writes a valid, importable instance with the launch profile (AC-1/AC-4)', async () => {
  const dir = await tempInstance();
  let out = '';
  const code = await runBuild({ ...baseOptions(dir), apply: true }, provider(), ports(), (t) => {
    out += t;
  });

  assert.equal(code, 0);
  assert.match(out, /Applied — wrote/);
  assert.doesNotMatch(out, /Dry-run — nothing written/, 'an applying build never claims it wrote nothing');

  const top = (await readdir(dir)).sort();
  assert.ok(top.includes('pack.toml') && top.includes('index.toml') && top.includes('mods'));
  assert.ok(top.includes('mpa-launch.json'));

  // Every packwiz file parses as TOML; the launch profile parses as JSON with the pinned values.
  for (const rel of ['pack.toml', 'index.toml', 'mods/sodium.pw.toml']) {
    const text = await readFile(path.join(dir, rel), 'utf8');
    assert.doesNotThrow(() => parse(text), `${rel} must parse as TOML`);
  }
  const profile = JSON.parse(await readFile(path.join(dir, 'mpa-launch.json'), 'utf8')) as {
    java: { majorVersion: number };
    memory: { jvmArgs: string[] };
  };
  assert.equal(profile.java.majorVersion, 21);
  assert.ok(profile.memory.jvmArgs.some((a) => /^-Xmx\d+m$/.test(a)));
});

test('build refuses to overwrite without --force, then backs up before writing with it (AC-6/AC-4)', async () => {
  const dir = await tempInstance();
  await writeFile(path.join(dir, 'pack.toml'), 'name = "pre-existing"\n', 'utf8');

  // --apply alone: the plan is destructive (pack.toml exists) → refuse, leave the file intact.
  let out = '';
  const refused = await runBuild({ ...baseOptions(dir), apply: true }, provider(), ports(), (t) => {
    out += t;
  });
  assert.equal(refused, 1);
  assert.match(out, /Refusing to overwrite/);
  assert.equal(await readFile(path.join(dir, 'pack.toml'), 'utf8'), 'name = "pre-existing"\n');

  // --apply --force: a backup is taken before the overwrite.
  out = '';
  const applied = await runBuild(
    { ...baseOptions(dir), apply: true, force: true },
    provider(),
    ports(),
    (t) => {
      out += t;
    },
  );
  assert.equal(applied, 0);
  assert.match(out, /Backup:/);
  assert.ok((await readdir(dir)).includes('.mpa-backups'), 'a backup directory was created');
  const newPack = await readFile(path.join(dir, 'pack.toml'), 'utf8');
  assert.notEqual(newPack, 'name = "pre-existing"\n', 'the pack.toml was rewritten');
});

// ── The distribution gate (spec 0023) ─────────────────────────────────────────────────────────

test('build refuses a pack with a blocking issue and writes nothing, even with --apply (AC-1)', async () => {
  const dir = await tempInstance();
  let out = '';
  const code = await runBuild(
    { ...blockedOptions(dir), apply: true, force: true },
    blockedProvider(),
    ports(),
    (t) => {
      out += t;
    },
  );

  assert.equal(code, EXIT_BLOCKED);
  assert.match(out, /Blocked/);
  assert.match(out, /fabric-only/);
  assert.doesNotMatch(out, /Build plan for/, 'no plan is produced for a blocked pack');
  assert.deepEqual(await readdir(dir), [], 'the target directory is untouched');
});

test('build refuses a blocked pack on a dry-run too — no plan to confirm (AC-1)', async () => {
  const dir = await tempInstance();
  let out = '';
  const code = await runBuild(blockedOptions(dir), blockedProvider(), ports(), (t) => {
    out += t;
  });
  assert.equal(code, EXIT_BLOCKED);
  assert.match(out, /--allow-unsupported/);
  assert.deepEqual(await readdir(dir), []);
});

test('--allow-unsupported builds anyway and stamps the instance UNSUPPORTED (AC-2)', async () => {
  const dir = await tempInstance();
  let out = '';
  const code = await runBuild(
    { ...blockedOptions(dir), apply: true, allowUnsupported: true },
    blockedProvider(),
    ports(),
    (t) => {
      out += t;
    },
  );

  assert.equal(code, 0);
  assert.match(out, /--allow-unsupported/);
  assert.match(out, /UNSUPPORTED/);
  const written = await readdir(dir);
  assert.ok(written.includes(UNSUPPORTED_MARKER_FILE), 'the instance carries the marker');
  const marker = await readFile(path.join(dir, UNSUPPORTED_MARKER_FILE), 'utf8');
  assert.match(marker, /UNSUPPORTED PACK/);
  assert.match(marker, /fabric-only/);
});

test('a clean pack is never marked unsupported', async () => {
  const dir = await tempInstance();
  const code = await runBuild({ ...baseOptions(dir), apply: true }, provider(), ports(), () => {});
  assert.equal(code, 0);
  assert.ok(!(await readdir(dir)).includes(UNSUPPORTED_MARKER_FILE));
});

// ---- spec 0029: the build request is test-booted (description + jars) before anything is written.

function gatePorts(run: Record<string, unknown>, freeMemoryBytes = 64 * 1024 ** 3): BuildPorts {
  const base = ports();
  return {
    ...base,
    transport: { fetchBytes: async () => ({ ok: false, status: 404, bytes: new Uint8Array() }) },
    testBoot: {
      runner: {
        availability: async () => ({ ok: true, downloadBytes: 0, cacheDir: '/c', freeMemoryBytes, freeDiskBytes: 500 * 1024 ** 3 }),
        prepare: async () => ({ ok: true }),
        run: async () => ({ kind: 'exited', exitCode: 0, worldEntered: true, logText: '', durationMs: 50_000, ...run }) as never,
        clearCache: async () => ({ freedBytes: 0 }),
        cacheLocation: () => '/cache',
      },
      launcher: { discoverJdks: async () => [{ majorVersion: 21, javaPath: 'java' }] },
      settings: { read: async () => ({ consent: { givenAt: 'now' } }), write: async () => {} },
    },
  };
}

const fabricProvider = (): FakeProvider => new FakeProvider([{ slug: 'lithium', projectId: 'pL', loaders: ['fabric'], categories: ['optimization'] }]);
const fabricOptions = (instancePath: string): BuildOptions => ({
  loader: 'fabric',
  loaderVersion: '0.20.1',
  minecraft: '1.21.1',
  include: ['lithium'],
  instancePath,
  apply: true,
});

test('spec 0029 FR-1/AC-2 (build): a failed test boot writes neither the description nor anything else', async () => {
  const dir = await tempInstance();
  let out = '';
  const logText = readFileSync(fileURLToPath(new URL('../../core/crash-diagnosis/__fixtures__/wrong-game-version.log', import.meta.url)), 'utf8');
  const code = await runBuild(fabricOptions(dir), fabricProvider(), gatePorts({ kind: 'exited', exitCode: 1, worldEntered: false, logText }), (t) => {
    out += t;
  });
  assert.equal(code, 1);
  assert.deepEqual(await readdir(dir), [], 'the instance folder is still empty');
  assert.match(out, /would stop your pack from starting/);
});

test('spec 0029 FR-14 (build): a passed boot writes the description and records the result', async () => {
  const dir = await tempInstance();
  let out = '';
  const code = await runBuild(fabricOptions(dir), fabricProvider(), gatePorts({}), (t) => {
    out += t;
  });
  assert.equal(code, 0, out);
  assert.match(out, /Tested: your pack started a world in 50 s/);
  const [id] = await readdir(path.join(dir, '.mpa-backups'));
  const entry = JSON.parse(await readFile(path.join(dir, '.mpa-backups', id!, '.mpa-change.json'), 'utf8'));
  assert.equal(entry.label, 'build');
  assert.deepEqual(entry.testBoot, { outcome: 'passed', durationMs: 50_000 });
});

test('spec 0029 AC-26 (build, amended 2026-12-06): low memory right now builds nothing and exits 1; --no-test-boot builds it, recorded "skipped"', async () => {
  const dir = await tempInstance();
  let out = '';
  let detail: BuildRunDetail | undefined;
  const lowMemory = gatePorts({}, 600 * 1024 ** 2);
  const code = await runBuild(fabricOptions(dir), fabricProvider(), lowMemory, (t) => (out += t), (d) => (detail = d));
  assert.equal(code, 1);
  assert.deepEqual(await readdir(dir), [], 'the instance folder is still empty');
  assert.match(out, /can't run right now: there is not enough free memory/);
  assert.match(out, /--no-test-boot/);
  assert.equal(detail?.testBoot?.temporary, true);
  assert.equal(detail?.applied, false);

  const kept = await runBuild({ ...fabricOptions(dir), testBoot: { keepAnyway: true } }, fabricProvider(), lowMemory, () => {});
  assert.equal(kept, 1, '--keep-anyway is for failed tests, not for tests that could not run');
  assert.deepEqual(await readdir(dir), []);

  const skipped = await runBuild({ ...fabricOptions(dir), testBoot: { noTestBoot: true } }, fabricProvider(), lowMemory, () => {});
  assert.equal(skipped, 0);
  const [id] = await readdir(path.join(dir, '.mpa-backups'));
  const entry = JSON.parse(await readFile(path.join(dir, '.mpa-backups', id!, '.mpa-change.json'), 'utf8'));
  assert.deepEqual(entry.testBoot, { outcome: 'skipped' });
});

test('spec 0029 FR-12 (build): a NeoForge pack is "not tested: Fabric only" and still built', async () => {
  const dir = await tempInstance();
  let out = '';
  const code = await runBuild({ ...baseOptions(dir), apply: true }, provider(), gatePorts({}), (t) => {
    out += t;
  });
  assert.equal(code, 0);
  assert.match(out, /Not tested: test boot is proven for Fabric only/);
});

test('a preview says whether it replaces files, so the desktop asks for the overwrite tick only then (live finding)', async () => {
  const dir = await tempInstance();
  const details: BuildRunDetail[] = [];
  await runBuild(baseOptions(dir), provider(), ports(), () => {}, (d) => details.push(d));
  assert.equal(details.at(-1)?.destructive, false, 'a fresh folder: nothing is replaced');
  await runBuild({ ...baseOptions(dir), apply: true }, provider(), ports(), () => {});
  await runBuild(baseOptions(dir), provider(), ports(), () => {}, (d) => details.push(d));
  assert.equal(details.at(-1)?.destructive, true, 'building again replaces the pack files');
});
