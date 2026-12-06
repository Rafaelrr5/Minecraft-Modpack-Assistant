/**
 * Spec 0027 core tests — the fit verdict, heavy features, GPU rules, the session log check and the
 * tuning plan. Pure: no disk, no OS. Each test names the acceptance criterion it covers.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import type { GpuInfo, MachineReadout } from '../ports/machine.ts';
import {
  HEAVY_FEATURES,
  JVM_OVERHEAD_MB,
  OS_RESERVE_MB,
  TUNING_PROFILES,
  afterSession,
  renderAfterSession,
  capXmxToBudget,
  classifyGpu,
  computeFit,
  detectHeavyFeatures,
  gpuVendor,
  heapBudgetMb,
  parseGpuPreference,
  parseSessionLog,
  planTuning,
  renderFit,
  renderTuningPlan,
  rendererUse,
  routingState,
  withHighPerformance,
} from './index.ts';

const RTX: GpuInfo = { name: 'NVIDIA GeForce RTX 3050 Laptop GPU', vendor: 'nvidia', kind: 'dedicated', vramMb: 4096, vramSource: 'qword' };
const IRIS: GpuInfo = { name: 'Intel(R) Iris(R) Xe Graphics', vendor: 'intel', kind: 'integrated', vramMb: 2048, vramSource: 'adapter-ram' };

function laptop(over: Partial<MachineReadout> = {}): MachineReadout {
  return {
    totalRamMb: 16384,
    freeRamMb: 3584,
    cpuThreads: 8,
    os: { platform: 'win32', release: '10.0.26100' },
    gpus: [IRIS, RTX],
    ...over,
  };
}

// --- FR-2 / AC-1 ------------------------------------------------------------------------------

test('AC-1: 16 GB total, 3.5 GB free, pack set to 10 GB → launcher-refusal warning, suggestion within budget', () => {
  const report = computeFit({
    machine: laptop(),
    need: { recommendedMb: 10240, minMb: 2048, source: 'instance', currentXmxMb: 10240 },
  });
  const budget = 16384 - OS_RESERVE_MB - JVM_OVERHEAD_MB;
  assert.equal(report.arithmetic.budgetMb, budget);
  assert.ok((report.arithmetic.suggestedXmxMb ?? Infinity) <= budget, 'never above the budget');
  assert.equal(report.verdict, 'fits-if-apps-closed');
  assert.ok(report.warnings.some((w) => /Not enough RAM/.test(w) && /3584 MB is free|Only 3584 MB/.test(w)), report.warnings.join('\n'));
  assert.match(report.headline, /close other programs/);
  assert.ok(report.steps.some((s) => s.includes(`= ${budget} MB`)), 'the arithmetic is shown');
});

test('FR-2: a heap set above the budget is flagged and the suggestion is the budget', () => {
  const report = computeFit({ machine: laptop({ freeRamMb: 14000 }), need: { recommendedMb: 14336, minMb: 4096, source: 'instance', currentXmxMb: 14336 } });
  assert.equal(report.arithmetic.suggestedXmxMb, report.arithmetic.budgetMb);
  assert.ok(report.warnings.some((w) => /more than the \d+ MB this PC can give/.test(w)));
});

test('FR-2: the suggested -Xmx never exceeds the budget for any machine/need', () => {
  for (const total of [4096, 6144, 8192, 12288, 16384, 32768, 65536]) {
    for (const rec of [2048, 4096, 6144, 8192, 10240, 16384]) {
      const r = computeFit({ machine: laptop({ totalRamMb: total, freeRamMb: total }), need: { recommendedMb: rec, minMb: 2048, source: 'manual' } });
      if (r.arithmetic.suggestedXmxMb !== undefined) assert.ok(r.arithmetic.suggestedXmxMb <= heapBudgetMb(total), `${total}/${rec}`);
    }
  }
});

test('FR-2: verdicts — fits with room, does-not-fit below the minimum, unknown without a need', () => {
  assert.equal(computeFit({ machine: laptop({ freeRamMb: 12000 }), need: { recommendedMb: 6144, minMb: 4096, source: 'manual' } }).verdict, 'fits');
  const small = computeFit({ machine: laptop({ totalRamMb: 6144, freeRamMb: 5000 }), need: { recommendedMb: 8192, minMb: 4096, source: 'manual' } });
  assert.equal(small.verdict, 'does-not-fit');
  assert.match(small.headline, /Does not fit/);
  assert.equal(computeFit({ machine: laptop() }).verdict, 'unknown');
});

test('FR-8: the build cap never writes a heap above the budget', () => {
  assert.deepEqual(capXmxToBudget(12288, 16384), { xmxMb: heapBudgetMb(16384), capped: true, budgetMb: heapBudgetMb(16384) });
  assert.equal(capXmxToBudget(6144, 16384).capped, false);
});

// --- FR-3 / AC-6 ------------------------------------------------------------------------------

test('FR-3: heavy features are found by slug or jar name, and Distant Horizons raises the recommendation', () => {
  const hits = detectHeavyFeatures([
    { slug: 'sodium' },
    { fileName: 'DistantHorizons-2.3.0-b-1.21.1-fabric-neoforge.jar' },
    { slug: 'sound-physics-remastered' },
  ]);
  assert.deepEqual(hits.map((h) => h.id).sort(), ['distant-horizons', 'sound-physics-remastered']);
  const report = computeFit({ machine: laptop({ freeRamMb: 15000 }), need: { recommendedMb: 4096, minMb: 2048, source: 'manual' }, heavy: hits });
  assert.equal(report.arithmetic.recommendedMb, 6144);
  assert.ok(report.steps.some((s) => /Distant Horizons's own advice/.test(s)));
});

test('AC-6: a shader loader with no shaders flag still gets the GPU note', () => {
  const report = computeFit({ machine: laptop(), need: { recommendedMb: 4096, minMb: 2048, source: 'manual' }, heavy: detectHeavyFeatures([{ slug: 'iris' }]) });
  assert.ok(report.gpuNotes.some((n) => /Iris Shaders is in the pack/.test(n)));
  const without = computeFit({ machine: laptop(), need: { recommendedMb: 4096, minMb: 2048, source: 'manual' }, heavy: [] });
  assert.equal(without.gpuNotes.length, 0);
});

test('FR-5: every heavy feature and tuning setting carries a source; profiles name verified versions', () => {
  for (const h of HEAVY_FEATURES) assert.match(h.source, /DOMAIN-KNOWLEDGE §/, h.id);
  for (const p of TUNING_PROFILES) {
    assert.ok(p.verifiedIn.length > 0, p.id);
    for (const s of p.settings) {
      assert.ok(s.reason.length > 20, `${p.id} ${s.key.join('.')}`);
      assert.match(s.source, /DOMAIN-KNOWLEDGE §11\.5 \[S\d+\]/);
      // Keys are plain identifiers: they build anchored, escaped patterns and walk parsed files.
      for (const part of s.key) assert.match(part, /^[A-Za-z_][A-Za-z0-9_]*$/);
    }
  }
});

// --- FR-1 / FR-4: GPU rules -------------------------------------------------------------------

test('FR-1: graphics cards are classified by vendor and name; unrecognised names stay unknown', () => {
  const kind = (name: string, pnp?: string): string => classifyGpu(name, gpuVendor(name, pnp));
  assert.equal(kind('NVIDIA GeForce RTX 3050 Laptop GPU', 'PCI\\VEN_10DE&DEV_25E2'), 'dedicated');
  assert.equal(kind('Intel(R) Iris(R) Xe Graphics', 'PCI\\VEN_8086&DEV_46A6'), 'integrated');
  assert.equal(kind('Intel(R) Arc(TM) A770 Graphics'), 'dedicated');
  assert.equal(kind('Intel(R) Arc(TM) Graphics'), 'integrated');
  assert.equal(kind('AMD Radeon(TM) Graphics'), 'integrated');
  assert.equal(kind('AMD Radeon RX 6600'), 'dedicated');
  assert.equal(kind('AMD Radeon 780M Graphics'), 'integrated');
  assert.equal(kind('Microsoft Basic Display Adapter'), 'unknown');
});

test('FR-4: the Windows preference text keeps other pairs; malformed and missing values are rewritten', () => {
  assert.equal(parseGpuPreference('AppStatus=4096;GpuPreference=2;').setting, 'high-performance');
  assert.equal(parseGpuPreference('GpuPreference=1;').setting, 'power-saving');
  assert.equal(parseGpuPreference(null).setting, 'unset');
  assert.equal(parseGpuPreference('GpuPreference=abc;').setting, 'malformed');
  assert.equal(parseGpuPreference('garbage').setting, 'malformed');
  assert.equal(withHighPerformance('AppStatus=4096;GpuPreference=1;'), 'AppStatus=4096;GpuPreference=2;');
  assert.equal(withHighPerformance(null), 'GpuPreference=2;');
  assert.equal(withHighPerformance('garbage;GpuPreference=x;'), 'GpuPreference=2;');
});

test('AC-2 (core): an integrated renderer on a two-card laptop is flagged; set-but-unproven is never "confirmed"', () => {
  const intelUse = rendererUse('Intel(R) Iris(R) Xe Graphics', [IRIS, RTX]);
  assert.equal(intelUse.kind, 'integrated');
  const before = routingState({ supported: true, gpus: [IRIS, RTX], appPath: 'C:\\Java\\bin\\javaw.exe', preferenceData: 'GpuPreference=abc;', lastUse: intelUse });
  assert.equal(before.status, 'not-set');
  assert.match(before.message, /damaged/);
  const set = routingState({ supported: true, gpus: [IRIS, RTX], appPath: 'C:\\Java\\bin\\javaw.exe', preferenceData: 'GpuPreference=2;', lastUse: intelUse });
  assert.equal(set.status, 'set-not-confirmed');
  const proven = routingState({
    supported: true,
    gpus: [IRIS, RTX],
    appPath: 'C:\\Java\\bin\\javaw.exe',
    preferenceData: 'GpuPreference=2;',
    lastUse: rendererUse('NVIDIA GeForce RTX 3050 Laptop GPU/PCIe/SSE2', [IRIS, RTX]),
  });
  assert.equal(proven.status, 'confirmed');
  assert.equal(routingState({ supported: false, gpus: 'unknown' }).status, 'unknown');
  assert.equal(routingState({ supported: true, gpus: [RTX] }).status, 'not-needed');
});

// --- FR-7: session logs -----------------------------------------------------------------------

const FABRIC_LOG = [
  '[18:00:00] [main/INFO]: Loading Minecraft 1.21.1 with Fabric Loader 0.16.9',
  '[18:00:05] [Render thread/INFO]: OpenGL Vendor: Intel',
  '[18:00:05] [Render thread/INFO]: OpenGL Renderer: Intel(R) Iris(R) Xe Graphics',
  '[18:02:30] [Render thread/INFO]: Sound engine started',
  "[18:10:00] [Server thread/WARN]: Can't keep up! Is the server overloaded? Running 28000ms or 560 ticks behind",
  "[18:11:00] [Server thread/WARN]: Can't keep up! Is the server overloaded? Running 2400ms or 48 ticks behind",
].join('\r\n');

const NEOFORGE_LOG = [
  '[06Dec2026 18:00:00.000] [main/INFO] [cpw.mods.modlauncher.Launcher/MODLAUNCHER]: ModLauncher running',
  '[06Dec2026 18:00:03.250] [fml-loadingscreen/INFO] [net.neoforged.fml.earlydisplay.render.LoadingScreenRenderer/]: GL info: NVIDIA GeForce RTX 3050 Laptop GPU/PCIe/SSE2 GL version 4.6.0 NVIDIA 566.36, NVIDIA Corporation',
  '[06Dec2026 18:01:30.500] [Render thread/INFO] [com.mojang.blaze3d.audio.Library/]: Sound engine started',
].join('\n');

test('FR-7: a session log gives the renderer, startup time, tick-lag events and out-of-memory', () => {
  const s = parseSessionLog(FABRIC_LOG);
  assert.equal(s.renderer, 'Intel(R) Iris(R) Xe Graphics');
  assert.equal(s.startupSeconds, 150);
  assert.equal(s.tickLagEvents, 2);
  assert.equal(s.maxBehindMs, 28000);
  assert.equal(s.outOfMemory, false);
  const n = parseSessionLog(`${NEOFORGE_LOG}\njava.lang.OutOfMemoryError: Java heap space`);
  assert.equal(n.renderer, 'NVIDIA GeForce RTX 3050 Laptop GPU/PCIe/SSE2');
  assert.equal(n.startupSeconds, 90.5);
  assert.equal(n.outOfMemory, true);
  assert.equal(parseSessionLog('no timestamps here').startupSeconds, undefined);
});

test('FR-7: the after-session check compares with the baseline and knows when there is no new session', () => {
  const baseline = { schema: 'mpa-fit-baseline/1' as const, appliedAt: '2026-12-06T18:20:00Z', logSha256: 'aaa', before: parseSessionLog(FABRIC_LOG) };
  const same = afterSession({ logText: FABRIC_LOG, logSha256: 'aaa', baseline, gpus: [IRIS, RTX] });
  assert.equal(same.status, 'no-new-session');
  const next = afterSession({ logText: NEOFORGE_LOG, logSha256: 'bbb', baseline, gpus: [IRIS, RTX] });
  assert.equal(next.status, 'compared');
  const gpuRow = next.rows.find((r) => r.what === 'Graphics card used');
  assert.equal(gpuRow?.trend, 'better');
  assert.equal(next.rows.find((r) => r.what.startsWith('World fell behind'))?.trend, 'better');
  assert.equal(next.rendererUse?.kind, 'dedicated');
  assert.equal(afterSession({ logText: null, gpus: 'unknown' }).status, 'no-log');
  // Live finding (a real Prism session): the card was printed twice, once alone and once as a row.
  const text = renderAfterSession(afterSession({ logText: NEOFORGE_LOG, gpus: [IRIS, RTX] }));
  assert.equal(text.split('Graphics card used').length - 1, 1, text);
});

// --- FR-5 / AC-3: tuning plan -----------------------------------------------------------------

const DH_TOML = [
  '_version = 4',
  '[client]',
  '\t[client.advanced.graphics.quality]',
  '\t\t#',
  "\t\t# The radius of the mod's render distance. (measured in chunks)",
  '\t\tlodChunkRenderDistanceRadius = 128',
  '\t\tmaxHorizontalResolution = "BLOCK"',
  '[common]',
  '\t[common.multiThreading]',
  '\t\t# How many threads should be used by Distant Horizons?',
  '\t\tnumberOfThreads = 6',
  '\t\tthreadRunTimeRatio = 1.0',
  '',
].join('\r\n');

const SODIUM_JSON = `{
  "quality": {
    "weather_quality": "DEFAULT"
  },
  "performance": {
    "chunk_builder_threads": 0,
    "use_entity_culling": false,
    "use_fog_occlusion": false,
    "use_block_face_culling": true,
    "use_no_error_g_l_context": true
  }
}
`;

test('AC-3: a far-terrain mod at 128 chunks on 6 threads gets the profile values with the reason', () => {
  const plan = planTuning({
    layout: { kind: 'game-folder', gameRoot: '' },
    files: { 'config/DistantHorizons.toml': DH_TOML, 'config/sodium-options.json': SODIUM_JSON },
    cpuThreads: 8,
  });
  const radius = plan.changes.find((c) => c.setting.endsWith('lodChunkRenderDistanceRadius'));
  const threads = plan.changes.find((c) => c.setting.endsWith('numberOfThreads'));
  assert.equal(radius?.before, '128');
  assert.equal(radius?.after, '64');
  assert.equal(threads?.before, '6');
  assert.equal(threads?.after, '2'); // ceil(8 × 0.25): the mod's own low-impact preset
  assert.ok(radius?.reason && radius.source.includes('[S41]'));
  const dh = plan.fileChanges.find((c) => c.relPath === 'config/DistantHorizons.toml');
  assert.ok(dh && dh.kind === 'write');
  if (dh?.kind === 'write') {
    // Only the two numbers changed; comments, tabs and CRLF endings stay as the mod wrote them.
    assert.equal(dh.contents, DH_TOML.replace('= 128', '= 64').replace('numberOfThreads = 6', 'numberOfThreads = 2'));
  }
  const sodium = plan.fileChanges.find((c) => c.relPath === 'config/sodium-options.json');
  assert.ok(sodium?.kind === 'write' && JSON.parse(sodium.contents).performance.use_entity_culling === true);
  assert.equal(plan.changes.filter((c) => c.file === 'config/sodium-options.json').length, 2);
  assert.match(renderTuningPlan(plan, { applying: false }), /Preview only — nothing changed/);
});

test('FR-5: a mod that is not in the pack and wrote no settings is not mentioned (live finding)', () => {
  const layout = { kind: 'game-folder', gameRoot: '' } as const;
  const mods = [{ fileName: 'lithium-fabric-0.15.4+mc1.21.1.jar' }, { slug: 'sodium-extra' }];
  const none = planTuning({ layout, files: {}, cpuThreads: 8, mods });
  assert.deepEqual(none.skipped, [], 'no "has not written this file" noise for mods that are not there (Sodium Extra is not Sodium)');
  const listed = planTuning({ layout, files: {}, cpuThreads: 8, mods: [{ fileName: 'sodium-fabric-0.6.13+mc1.21.1.jar' }] });
  assert.ok(listed.skipped.some((s) => /Sodium has not written this file/.test(s.why)), 'a pack mod that has not run yet is still explained');
  // A settings file on disk is tuned even when the mod list misses the mod (a jar added by hand).
  const files = { 'config/sodium-options.json': '{ "performance": { "use_entity_culling": false } }' };
  assert.equal(planTuning({ layout, files, cpuThreads: 8, mods }).changes.length, 1);
});

test('FR-5: a key the installed version does not have is "not applicable", never added', () => {
  const plan = planTuning({
    layout: { kind: 'game-folder', gameRoot: '' },
    files: { 'config/sodium-options.json': '{ "performance": { "use_entity_culling": false } }' },
    cpuThreads: 8,
  });
  assert.equal(plan.changes.length, 1);
  assert.ok(plan.skipped.some((s) => s.setting === 'performance.use_fog_occlusion' && /Not applicable/.test(s.why)));
  const write = plan.fileChanges[0];
  assert.ok(write?.kind === 'write' && !write.contents.includes('use_fog_occlusion'));
});

test('FR-5: a value already fine, or a lower thread count, is never raised', () => {
  const plan = planTuning({
    layout: { kind: 'game-folder', gameRoot: '' },
    files: { 'config/DistantHorizons.toml': DH_TOML.replace('= 128', '= 48').replace('= 6', '= 1') },
    cpuThreads: 16,
  });
  assert.equal(plan.changes.length, 0);
  assert.equal(plan.fileChanges.length, 0);
});

test('FR-6/FR-8: memory above the budget is lowered in Prism instance.cfg (only with OverrideMemory)', () => {
  const cfg = 'InstanceType=OneSix\r\nMaxMemAlloc=14336\r\nMinMemAlloc=12000\r\nOverrideMemory=true\r\nname=Pack\r\n';
  const plan = planTuning({
    layout: { kind: 'prism', gameRoot: 'minecraft/' },
    files: { 'instance.cfg': cfg },
    cpuThreads: 8,
    memory: { suggestedXmxMb: 10240, budgetMb: 11264 },
  });
  const write = plan.fileChanges.find((c) => c.relPath === 'instance.cfg');
  assert.ok(write?.kind === 'write');
  if (write?.kind === 'write') assert.equal(write.contents, cfg.replace('14336', '10240').replace('MinMemAlloc=12000', 'MinMemAlloc=512'));
  const global = planTuning({
    layout: { kind: 'prism', gameRoot: 'minecraft/' },
    files: { 'instance.cfg': 'MaxMemAlloc=14336\nOverrideMemory=false\n' },
    cpuThreads: 8,
    memory: { suggestedXmxMb: 10240, budgetMb: 11264 },
  });
  assert.equal(global.fileChanges.length, 0);
  assert.ok(global.skipped.some((s) => /global memory setting/.test(s.why)));
});

test('FR-8: the report renders the verdict first, the readout and the arithmetic', () => {
  const text = renderFit(computeFit({ machine: laptop(), need: { recommendedMb: 10240, minMb: 2048, source: 'instance', currentXmxMb: 10240 } }));
  const lines = text.split('\n');
  assert.match(lines[0] ?? '', /^Fits if you close other programs/);
  assert.match(text, /NVIDIA GeForce RTX 3050 Laptop GPU — dedicated, 4\.0 GB video memory/);
  assert.match(text, /How the memory was worked out/);
});
