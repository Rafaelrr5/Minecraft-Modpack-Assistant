/**
 * Spec 0027 command tests — `fit`, `tune` and `tune --undo-gpu` against the real guarded
 * `InstanceFs` on temporary folders, with fake machine, process and graphics-preference ports
 * (nothing here reads this computer or its registry).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import * as path from 'node:path';

import type {
  GpuInfo,
  GpuPreferenceStore,
  GpuPreferenceValue,
  GpuRoutingJournal,
  GpuRoutingRecord,
  MachineReadout,
} from '../../core/ports/machine.ts';
import { FakeProvider } from '../../core/orchestration/__fixtures__/fake-provider.ts';
import { GuardedInstanceFs } from '../../integration/instance-fs/index.ts';
import { PackwizFormat } from '../../integration/packwiz/index.ts';
import { runBuild } from './build.ts';
import { type FitRunDetail, type TunePorts, type TuneRunDetail, type UndoGpuRunDetail, runAfterSession, runFit, runTune, runUndoGpu } from './fit.ts';
import { runUndo } from './history.ts';
import { run } from '../main.ts';
import type { AfterSessionReport } from '../../core/index.ts';

const JAVA = 'C:/Java/jdk-21/bin/javaw.exe';
/** The same program as Windows names it (backslashes, DOMAIN-KNOWLEDGE §11.3). */
const JAVA_WIN = JAVA.replace(/\//g, '\\');
const RTX: GpuInfo = { name: 'NVIDIA GeForce RTX 3050 Laptop GPU', vendor: 'nvidia', kind: 'dedicated', vramMb: 4096, vramSource: 'qword' };
const IRIS: GpuInfo = { name: 'Intel(R) Iris(R) Xe Graphics', vendor: 'intel', kind: 'integrated', vramMb: 2048, vramSource: 'adapter-ram' };
const LAPTOP: MachineReadout = { totalRamMb: 16384, freeRamMb: 3584, cpuThreads: 8, os: { platform: 'win32', release: '10.0' }, gpus: [IRIS, RTX] };

const INTEL_LOG = [
  '[18:00:00] [main/INFO]: Loading Minecraft 1.21.1 with Fabric Loader 0.16.9',
  '[18:00:05] [Render thread/INFO]: OpenGL Renderer: Intel(R) Iris(R) Xe Graphics',
  '[18:02:30] [Render thread/INFO]: Sound engine started',
  "[18:10:00] [Server thread/WARN]: Can't keep up! Is the server overloaded? Running 28000ms or 560 ticks behind",
].join('\n');
const NVIDIA_LOG = [
  '[19:00:00] [main/INFO]: Loading Minecraft 1.21.1 with Fabric Loader 0.16.9',
  '[19:00:04] [Render thread/INFO]: OpenGL Renderer: NVIDIA GeForce RTX 3050 Laptop GPU/PCIe/SSE2',
  '[19:01:40] [Render thread/INFO]: Sound engine started',
].join('\n');

const DH_TOML = '[client]\n\t[client.advanced.graphics.quality]\n\t\tlodChunkRenderDistanceRadius = 128\n[common]\n\t[common.multiThreading]\n\t\tnumberOfThreads = 6\n';
const SODIUM = '{\n  "performance": {\n    "use_entity_culling": false,\n    "use_fog_occlusion": true,\n    "use_block_face_culling": true\n  }\n}\n';

class FakeStore implements GpuPreferenceStore {
  readonly supported = true;
  readonly location = 'HKCU\\Software\\MpaTest\\UserGpuPreferences';
  readonly values = new Map<string, string>();
  async read(appPath: string): Promise<GpuPreferenceValue> {
    const data = this.values.get(appPath);
    return data === undefined ? { present: false } : { present: true, data };
  }
  async write(appPath: string, value: GpuPreferenceValue): Promise<void> {
    if (value.present) this.values.set(appPath, value.data);
    else this.values.delete(appPath);
  }
}

class FakeJournal implements GpuRoutingJournal {
  records: GpuRoutingRecord[] = [];
  async list(): Promise<readonly GpuRoutingRecord[]> {
    return this.records;
  }
  async append(record: GpuRoutingRecord): Promise<void> {
    this.records.push(record);
  }
  async markUndone(id: string, at: string): Promise<void> {
    this.records = this.records.map((r) => (r.id === id ? { ...r, undoneAt: at } : r));
  }
}

function ports(over: Partial<TunePorts> = {}, running: boolean | 'unknown' = false): TunePorts & { store: FakeStore; journal: FakeJournal } {
  const store = new FakeStore();
  const journal = new FakeJournal();
  return {
    machine: { read: async () => LAPTOP },
    processes: { isRunning: async () => running },
    gpuPreferences: store,
    gpuJournal: journal,
    instanceFs: new GuardedInstanceFs(),
    packFormat: new PackwizFormat(),
    now: () => new Date('2026-12-06T20:00:00.000Z'),
    store,
    journal,
    ...over,
  };
}

async function prismInstance(maxMem = 10240): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), 'mpa-fit-'));
  await writeFile(
    path.join(dir, 'instance.cfg'),
    `InstanceType=OneSix\r\nMaxMemAlloc=${maxMem}\r\nMinMemAlloc=512\r\nOverrideMemory=true\r\nOverrideJavaLocation=true\r\nJavaPath=${JAVA}\r\nname=Big Pack\r\n`,
  );
  for (const sub of ['minecraft/mods', 'minecraft/config', 'minecraft/logs']) await mkdir(path.join(dir, sub), { recursive: true });
  await writeFile(path.join(dir, 'minecraft/options.txt'), 'renderDistance:8\n');
  await writeFile(path.join(dir, 'minecraft/mods/DistantHorizons-2.4.5-b-1.21.1.jar'), 'jar');
  await writeFile(path.join(dir, 'minecraft/mods/iris-fabric-1.8.8+mc1.21.1.jar'), 'jar');
  await writeFile(path.join(dir, 'minecraft/config/DistantHorizons.toml'), DH_TOML);
  await writeFile(path.join(dir, 'minecraft/config/sodium-options.json'), SODIUM);
  await writeFile(path.join(dir, 'minecraft/logs/latest.log'), INTEL_LOG);
  return dir;
}

/** sha256 of every file under `dir`, except the history folder. */
async function snapshot(dir: string, rel = ''): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const entry of await readdir(path.join(dir, rel), { withFileTypes: true })) {
    const child = rel ? `${rel}/${entry.name}` : entry.name;
    if (child === '.mpa-backups') continue;
    if (entry.isDirectory()) Object.assign(out, await snapshot(dir, child));
    else out[child] = createHash('sha256').update(await readFile(path.join(dir, child))).digest('hex');
  }
  return out;
}

test('AC-3: tune is a preview by default — the plan is shown and zero bytes change', async (t) => {
  const dir = await prismInstance();
  t.after(() => rm(dir, { recursive: true, force: true }));
  const before = await snapshot(dir);
  let out = '';
  let detail: TuneRunDetail | undefined;
  assert.equal(await runTune({ instancePath: dir }, ports(), (s) => (out += s), (d) => (detail = d)), 0);
  assert.match(out, /Far terrain distance \(chunks\): 128 → 64/);
  assert.match(out, /Far terrain worker threads: 6 → 2/);
  assert.match(out, /Entity culling: false → true/);
  assert.match(out, /Why: /);
  assert.match(out, /Preview only — nothing changed/);
  assert.equal(detail?.plan.changes.length, 3);
  assert.deepEqual(await snapshot(dir), before);
  assert.ok(!(await readdir(dir)).includes('.mpa-backups'), 'no backup or history on a preview');
});

test('AC-4: apply backs up first and undo restores every touched file byte-for-byte', async (t) => {
  const dir = await prismInstance(14336);
  t.after(() => rm(dir, { recursive: true, force: true }));
  const before = await snapshot(dir);
  const p = ports();
  let detail: TuneRunDetail | undefined;
  assert.equal(await runTune({ instancePath: dir, apply: true }, p, () => undefined, (d) => (detail = d)), 0);
  assert.equal(detail?.instance?.applied, true);
  assert.ok(detail?.instance?.backupPath);
  assert.match(await readFile(path.join(dir, 'instance.cfg'), 'utf8'), /MaxMemAlloc=11264\r\n/);
  assert.match(await readFile(path.join(dir, 'minecraft/config/DistantHorizons.toml'), 'utf8'), /lodChunkRenderDistanceRadius = 64/);
  assert.ok((await readdir(dir)).includes('.mpa-fit'), 'the session baseline rides with the change');
  assert.notDeepEqual(await snapshot(dir), before);

  assert.equal(await runUndo({ instancePath: dir, apply: true }, p.instanceFs, () => undefined), 0);
  assert.deepEqual(await snapshot(dir), before, 'every file is back exactly as it was; the baseline is gone too');
});

test('AC-5: with Prism Launcher running (or unknown), apply refuses, says why, and writes nothing', async (t) => {
  const dir = await prismInstance(14336);
  t.after(() => rm(dir, { recursive: true, force: true }));
  const before = await snapshot(dir);
  for (const running of [true, 'unknown'] as const) {
    let out = '';
    let detail: TuneRunDetail | undefined;
    const p = ports({}, running);
    p.store.values.set(JAVA_WIN, 'GpuPreference=1;');
    assert.equal(await runTune({ instancePath: dir, apply: true, gpu: true }, p, (s) => (out += s), (d) => (detail = d)), 1);
    assert.match(out, /Prism Launcher/);
    assert.match(detail?.refusal ?? '', running === true ? /is running/ : /Could not check/);
    assert.equal(p.store.values.get(JAVA_WIN), 'GpuPreference=1;', 'the graphics setting is untouched too');
    assert.equal(p.journal.records.length, 0);
  }
  assert.deepEqual(await snapshot(dir), before);
});

test('AC-2: integrated renderer flagged; a malformed preference is rewritten, recorded, unconfirmed until the next log shows the RTX; undo is exact', async (t) => {
  const dir = await prismInstance();
  t.after(() => rm(dir, { recursive: true, force: true }));
  const p = ports();
  p.store.values.set(JAVA_WIN, 'AppStatus=4096;GpuPreference=x;');

  let fit: FitRunDetail | undefined;
  await runFit({ instancePath: dir }, p, () => undefined, (d) => (fit = d));
  assert.equal(fit?.report.routing?.status, 'not-set');
  assert.equal(fit?.report.routing?.lastUse?.kind, 'integrated');

  let out = '';
  let detail: TuneRunDetail | undefined;
  assert.equal(await runTune({ instancePath: dir, gpu: true, apply: true }, p, (s) => (out += s), (d) => (detail = d)), 0);
  assert.equal(p.store.values.get(JAVA_WIN), 'AppStatus=4096;GpuPreference=2;', out);
  assert.equal(detail?.gpu?.applied, true);
  assert.equal(p.journal.records[0]?.before.present && p.journal.records[0].before.data, 'AppStatus=4096;GpuPreference=x;');
  assert.match(out, /set, not confirmed yet/);

  await runFit({ instancePath: dir }, p, () => undefined, (d) => (fit = d));
  assert.equal(fit?.report.routing?.status, 'set-not-confirmed', 'the write alone is never reported as verified');

  // The next game session's log names the dedicated card: that is the proof by effect.
  await writeFile(path.join(dir, 'minecraft/logs/latest.log'), NVIDIA_LOG);
  let after: AfterSessionReport | undefined;
  await runAfterSession({ instancePath: dir }, p, () => undefined, (d) => (after = d));
  assert.equal(after?.routing?.status, 'confirmed');
  assert.equal(after?.rendererUse?.kind, 'dedicated');
  assert.equal(after?.status, 'compared');

  let undo: UndoGpuRunDetail | undefined;
  assert.equal(await runUndoGpu({}, p, () => undefined, (d) => (undo = d)), 0);
  assert.equal(undo?.applied, false, 'preview by default');
  assert.equal(p.store.values.get(JAVA_WIN), 'AppStatus=4096;GpuPreference=2;', out);
  assert.equal(await runUndoGpu({ apply: true }, p, () => undefined, (d) => (undo = d)), 0);
  assert.equal(p.store.values.get(JAVA_WIN), 'AppStatus=4096;GpuPreference=x;', 'the old value is back exactly');
  assert.ok(p.journal.records[0]?.undoneAt);
});

test('undo-gpu: an absent value is removed again, and a setting changed since needs --force', async () => {
  const p = ports();
  const record: GpuRoutingRecord = {
    id: 'gpu-1',
    at: '2026-12-06T20:00:00.000Z',
    location: p.store.location,
    appPath: JAVA_WIN,
    before: { present: false },
    after: { present: true, data: 'GpuPreference=2;' },
  };
  p.journal.records.push(record);
  p.store.values.set(JAVA_WIN, 'GpuPreference=1;');
  let out = '';
  assert.equal(await runUndoGpu({ apply: true }, p, (s) => (out += s)), 1);
  assert.match(out, /--force/);
  assert.equal(p.store.values.get(JAVA_WIN), 'GpuPreference=1;');
  assert.equal(await runUndoGpu({ apply: true, force: true }, p, () => undefined), 0);
  assert.equal(p.store.values.has(JAVA_WIN), false);
});

test('after-session: the same log as at apply time is "no new session"', async (t) => {
  const dir = await prismInstance(14336);
  t.after(() => rm(dir, { recursive: true, force: true }));
  const p = ports();
  await runTune({ instancePath: dir, apply: true }, p, () => undefined);
  let after: AfterSessionReport | undefined;
  await runAfterSession({ instancePath: dir }, p, () => undefined, (d) => (after = d));
  assert.equal(after?.status, 'no-new-session');
});

test('fit: JSON report for an instance, a manual need, and heavy features from jar names', async (t) => {
  const dir = await prismInstance();
  t.after(() => rm(dir, { recursive: true, force: true }));
  let json = '';
  assert.equal(await runFit({ instancePath: dir, json: true }, ports(), (s) => (json += s)), 0);
  const report = JSON.parse(json) as { verdict: string; heavy: { id: string }[]; gpuNotes: string[] };
  assert.equal(report.verdict, 'fits-if-apps-closed');
  assert.deepEqual(report.heavy.map((h) => h.id).sort(), ['distant-horizons', 'iris']);
  assert.ok(report.gpuNotes.some((n) => /Iris Shaders is in the pack/.test(n)), 'AC-6 through the command');
  let text = '';
  const tiny = ports({ machine: { read: async () => ({ ...LAPTOP, totalRamMb: 4096, freeRamMb: 2000 }) } });
  assert.equal(await runFit({ xmxMb: 4096 }, tiny, (s) => (text += s)), 1);
  assert.match(text, /^Does not fit/);
});

test('spec 0027 FR-8: build never writes a heap above what the machine can give', async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), 'mpa-fit-build-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  let out = '';
  const small: MachineReadout = { ...LAPTOP, totalRamMb: 6656, freeRamMb: 6000 };
  await runBuild(
    { loader: 'neoforge', loaderVersion: '21.1.62', minecraft: '1.21.1', include: ['sodium'], instancePath: dir },
    new FakeProvider([{ slug: 'sodium', projectId: 'pS', categories: ['optimization'] }]),
    { packFormat: new PackwizFormat(), instanceFs: new GuardedInstanceFs(), machine: { read: async () => small } },
    (s) => (out += s),
  );
  assert.match(out, /Memory set to 1536 MB instead of 2048 MB/);
  assert.match(out, /-Xmx1536m/);
  assert.match(out, /needs at least 2048 MB/);
});

test('main: fit/tune usage errors exit 2 with a plain message', async () => {
  const errors: string[] = [];
  const original = process.stderr.write.bind(process.stderr);
  process.stderr.write = ((chunk: string) => {
    errors.push(String(chunk));
    return true;
  }) as typeof process.stderr.write;
  try {
    assert.equal(await run(['fit', '--xmx', 'lots']), 2);
    assert.equal(await run(['fit', '--after-session']), 2);
    assert.equal(await run(['fit', '--mc', '1.21.1']), 2);
    assert.equal(await run(['tune']), 2);
  } finally {
    process.stderr.write = original;
  }
  const text = errors.join('');
  assert.match(text, /--xmx takes the memory in MB/);
  assert.match(text, /tune: --instance <dir> is required/);
});
