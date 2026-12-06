/**
 * The `fit` and `tune` commands (spec 0027) — will this pack run on this PC, and what can be changed
 * safely so it runs better.
 *
 * A **thin adapter** (Constitution P2): it reads files through the guarded `InstanceFs`, asks the
 * machine ports, and hands everything to the pure `core/fit` module. Writes:
 *  - instance files (memory setting, mod config files) go through the guarded `InstanceFs` only —
 *    dry-run by default, backup + history, undone with `mpa undo` (spec 0028);
 *  - the Windows graphics preference is outside the instance, so it is recorded in the assistant's
 *    own change record first and undone with `mpa tune --undo-gpu` (ADR 0012).
 * Nothing is applied while Prism Launcher runs (FR-6, AC-5).
 */
import path from 'node:path';

import {
  type AfterSessionReport,
  type ApplyResult,
  type FitReport,
  type GpuRoutingRecord,
  type GpuRoutingState,
  type InstanceFs,
  type InstanceLayout,
  type LoaderVersionProvider,
  type ModRef,
  type ModSourceProvider,
  type PackFormat,
  type PackNeed,
  type RendererUse,
  type SessionBaseline,
  type TuningPlan,
  LAUNCH_PROFILE_FILE,
  PRISM_CONFIG_FILE,
  RAM_FLOOR_MB,
  SESSION_BASELINE_FILE,
  afterSession,
  computeFit,
  detectHeavyFeatures,
  isJavaProgramPath,
  windowsProgramPath,
  isHybrid,
  parseInstanceCfg,
  parseLaunchProfile,
  parseSessionLog,
  planTuning,
  predictRequirements,
  renderAfterSession,
  renderFit,
  renderTuningPlan,
  rendererUse,
  resolveModpack,
  routingState,
  tuningFilesToRead,
} from '../../core/index.ts';
import type { GpuPreferenceStore, GpuRoutingJournal, MachineProbe, MachineReadout, ProcessProbe } from '../../core/ports/machine.ts';
import { GuardedInstanceFs } from '../../integration/instance-fs/index.ts';
import { PackwizFormat } from '../../integration/packwiz/index.ts';
import { PRISM_PROCESS_NAMES, createMachinePorts } from '../../integration/machine/index.ts';
import { createModrinthProvider } from '../../integration/modrinth/index.ts';
import { createOfficialLoaderVersions } from '../../integration/loader-versions/official-loader-versions.ts';
import { briefFromOptions, type OrchestrateOptions } from './orchestrate.ts';

export interface FitPorts {
  readonly machine: MachineProbe;
  readonly gpuPreferences: GpuPreferenceStore;
  readonly instanceFs: InstanceFs;
  readonly packFormat?: PackFormat;
  /** Only for sizing a mod list before install (`--mc/--loader/--mods`). */
  readonly provider?: ModSourceProvider;
  readonly loaderVersions?: LoaderVersionProvider;
}

export interface TunePorts extends FitPorts {
  readonly processes: ProcessProbe;
  readonly gpuJournal: GpuRoutingJournal;
  /** Injectable clock (tests). */
  readonly now?: () => Date;
}

export interface FitOptions {
  /** An instance folder: a Prism Launcher instance or a game folder built by `mpa build`. */
  readonly instancePath?: string;
  /** Size a mod list before installing it (resolved from the catalog, spec 0002). */
  readonly pack?: OrchestrateOptions;
  /** The pack's memory need in MB when it is known from elsewhere. */
  readonly xmxMb?: number;
  /** The Java program the launcher uses (for the graphics-card check). */
  readonly javaPath?: string;
  readonly shaders?: boolean;
  readonly json?: boolean;
}

export interface AfterSessionOptions {
  readonly instancePath: string;
  readonly javaPath?: string;
  readonly json?: boolean;
}

export interface TuneOptions {
  readonly instancePath: string;
  readonly javaPath?: string;
  /** Also set the graphics card Java uses (Windows, outside the pack). */
  readonly gpu?: boolean;
  readonly apply?: boolean;
  readonly json?: boolean;
}

export interface UndoGpuOptions {
  readonly apply?: boolean;
  /** Undo even though the setting was changed again since. */
  readonly force?: boolean;
  readonly json?: boolean;
}

/** Structured outcome of `fit` for a GUI (spec 0022 FR-2). */
export interface FitRunDetail {
  readonly report: FitReport;
}

/** Structured outcome of `tune` for a GUI. */
export interface TuneRunDetail {
  readonly fit: FitReport;
  readonly plan: TuningPlan;
  /** Why nothing was applied (e.g. Prism Launcher is running). */
  readonly refusal?: string;
  readonly instance?: ApplyResult;
  readonly gpu?: { readonly applied: boolean; readonly recordId?: string; readonly readBack?: string | null; readonly reason?: string };
}

/** Structured outcome of `tune --undo-gpu`. */
export interface UndoGpuRunDetail {
  readonly record?: GpuRoutingRecord;
  readonly applied: boolean;
  readonly reason?: string;
}

const toJson = (value: unknown): string => `${JSON.stringify(value, null, 2)}\n`;

// --- reading an instance --------------------------------------------------------------------

interface InstanceFacts {
  readonly layout: InstanceLayout;
  readonly need?: PackNeed;
  readonly mods: readonly ModRef[];
  readonly javaPath?: string;
  readonly logText: string | null;
  readonly logSha256?: string | null;
  readonly baseline?: SessionBaseline;
}

async function detectLayout(fs: InstanceFs, dir: string): Promise<InstanceLayout | undefined> {
  if ((await fs.readText(dir, PRISM_CONFIG_FILE)) !== null) {
    for (const root of ['minecraft', '.minecraft']) {
      if ((await fs.detectInstance(path.join(dir, root))) !== null) return { kind: 'prism', gameRoot: `${root}/` };
    }
    return { kind: 'prism', gameRoot: 'minecraft/' };
  }
  return (await fs.detectInstance(dir)) !== null ? { kind: 'game-folder', gameRoot: '' } : undefined;
}

function needFrom(xmx: number, source: PackNeed['source'], current?: number): PackNeed {
  return { recommendedMb: xmx, minMb: Math.min(RAM_FLOOR_MB, xmx), source, ...(current !== undefined ? { currentXmxMb: current } : {}) };
}

async function readInstance(fs: InstanceFs, dir: string, packFormat: PackFormat | undefined, options: { xmxMb?: number; javaPath?: string }): Promise<InstanceFacts> {
  const layout = await detectLayout(fs, dir);
  if (layout === undefined) throw new Error(`No game instance found at ${dir}.`);

  let current: number | undefined;
  let javaPath = options.javaPath;
  if (layout.kind === 'prism') {
    const cfg = parseInstanceCfg((await fs.readText(dir, PRISM_CONFIG_FILE)) ?? '');
    if (cfg.OverrideMemory === 'true' && Number(cfg.MaxMemAlloc) > 0) current = Number(cfg.MaxMemAlloc);
    if (javaPath === undefined && cfg.OverrideJavaLocation === 'true' && (cfg.JavaPath ?? '').length > 0) javaPath = cfg.JavaPath;
  } else {
    const profile = await fs.readText(dir, `${layout.gameRoot}${LAUNCH_PROFILE_FILE}`);
    if (profile !== null) {
      try {
        current = parseLaunchProfile(profile).memory.xmxMb;
      } catch {
        current = undefined;
      }
    }
  }
  const need =
    options.xmxMb !== undefined ? needFrom(options.xmxMb, 'manual', current) : current !== undefined ? needFrom(current, 'instance', current) : undefined;

  let mods: ModRef[] = [];
  if (packFormat !== undefined && (await fs.readText(dir, `${layout.gameRoot}pack.toml`)) !== null) {
    try {
      const state = await packFormat.readPack(path.join(dir, layout.gameRoot));
      mods = state.mods.map((m) => ({ slug: m.slug, name: m.name, fileName: m.fileName }));
    } catch {
      mods = [];
    }
  }
  if (mods.length === 0 && fs.listFiles !== undefined) {
    const jars = await fs.listFiles(dir, `${layout.gameRoot}mods`);
    mods = jars.filter((f) => f.toLowerCase().endsWith('.jar')).map((f) => ({ fileName: f.split('/').pop() ?? f }));
  }

  const logRel = `${layout.gameRoot}logs/latest.log`;
  const logText = await fs.readText(dir, logRel);
  const logSha256 = logText !== null && fs.hashFile !== undefined ? await fs.hashFile(dir, logRel) : undefined;
  let baseline: SessionBaseline | undefined;
  const baselineText = await fs.readText(dir, SESSION_BASELINE_FILE);
  if (baselineText !== null) {
    try {
      const parsed = JSON.parse(baselineText) as SessionBaseline;
      if (parsed.schema === 'mpa-fit-baseline/1') baseline = parsed;
    } catch {
      baseline = undefined;
    }
  }
  return {
    layout,
    ...(need ? { need } : {}),
    mods,
    ...(javaPath !== undefined ? { javaPath: programPath(javaPath) } : {}),
    logText,
    ...(logSha256 !== undefined ? { logSha256 } : {}),
    ...(baseline ? { baseline } : {}),
  };
}

async function routingFor(
  machine: MachineReadout,
  store: GpuPreferenceStore,
  javaPath: string | undefined,
  lastUse: RendererUse | undefined,
): Promise<GpuRoutingState> {
  let preferenceData: string | null | undefined;
  if (store.supported && javaPath !== undefined && isJavaProgramPath(javaPath) && isHybrid(machine.gpus)) {
    const value = await store.read(javaPath);
    preferenceData = value.present ? value.data : null;
  }
  return routingState({
    supported: store.supported,
    gpus: machine.gpus,
    ...(javaPath !== undefined ? { appPath: javaPath } : {}),
    ...(preferenceData !== undefined ? { preferenceData } : {}),
    location: store.location,
    ...(lastUse ? { lastUse } : {}),
  });
}

function lastUseOf(logText: string | null, machine: MachineReadout): RendererUse | undefined {
  if (logText === null) return undefined;
  const renderer = parseSessionLog(logText).renderer;
  return renderer !== undefined ? rendererUse(renderer, machine.gpus) : undefined;
}

/** Windows names the preference by the backslash path (DOMAIN-KNOWLEDGE §11.3). */
function programPath(p: string): string {
  return isJavaProgramPath(p) ? windowsProgramPath(p) : p;
}

// --- fit ------------------------------------------------------------------------------------

/** Read-only: the fit verdict, the arithmetic and the machine readout. Exit 1 = does not fit. */
export async function runFit(
  options: FitOptions,
  ports: FitPorts,
  write: (text: string) => void,
  onDetail?: (detail: FitRunDetail) => void,
): Promise<number> {
  const machine = await ports.machine.read();
  let need: PackNeed | undefined = options.xmxMb !== undefined ? needFrom(options.xmxMb, 'manual') : undefined;
  let mods: readonly ModRef[] = [];
  let javaPath = options.javaPath !== undefined ? programPath(options.javaPath) : undefined;
  let lastUse: RendererUse | undefined;
  let shaders = options.shaders === true;

  if (options.instancePath !== undefined) {
    const facts = await readInstance(ports.instanceFs, options.instancePath, ports.packFormat, {
      ...(options.xmxMb !== undefined ? { xmxMb: options.xmxMb } : {}),
      ...(options.javaPath !== undefined ? { javaPath: options.javaPath } : {}),
    });
    need = facts.need;
    mods = facts.mods;
    javaPath = facts.javaPath;
    lastUse = lastUseOf(facts.logText, machine);
  } else if (options.pack !== undefined) {
    if (ports.provider === undefined) throw new Error('fit: sizing a mod list needs the mod catalog.');
    const result = await resolveModpack(briefFromOptions(options.pack), { include: options.pack.include }, ports.provider, ports.loaderVersions ? { loaderVersions: ports.loaderVersions } : {});
    shaders = shaders || options.pack.shaders === true;
    const report = predictRequirements(result.modpack, { flags: { shaders, hdTextures: options.pack.hdTextures === true } });
    if (options.xmxMb === undefined) need = { recommendedMb: report.ram.recommendedMb, minMb: report.ram.minMb, source: 'requirements' };
    mods = result.packState.mods.map((m) => ({ slug: m.slug, name: m.name, fileName: m.fileName }));
  }

  const routing = await routingFor(machine, ports.gpuPreferences, javaPath, lastUse);
  const report = computeFit({ machine, ...(need ? { need } : {}), heavy: detectHeavyFeatures(mods), shaders, routing });
  onDetail?.({ report });
  write(options.json === true ? toJson(report) : renderFit(report));
  return report.verdict === 'does-not-fit' ? 1 : 0;
}

/** Read-only: what the last game session's log says, compared with the one before `tune`. */
export async function runAfterSession(
  options: AfterSessionOptions,
  ports: FitPorts,
  write: (text: string) => void,
  onDetail?: (detail: AfterSessionReport) => void,
): Promise<number> {
  const machine = await ports.machine.read();
  const facts = await readInstance(ports.instanceFs, options.instancePath, undefined, options.javaPath !== undefined ? { javaPath: options.javaPath } : {});
  const routing = await routingFor(machine, ports.gpuPreferences, facts.javaPath, lastUseOf(facts.logText, machine));
  const report = afterSession({
    logText: facts.logText,
    ...(facts.logSha256 !== undefined ? { logSha256: facts.logSha256 } : {}),
    ...(facts.baseline ? { baseline: facts.baseline } : {}),
    gpus: machine.gpus,
    routing,
  });
  onDetail?.(report);
  write(options.json === true ? toJson(report) : renderAfterSession(report));
  return 0;
}

// --- tune -----------------------------------------------------------------------------------

/** Preview → (optionally) apply the tuning plan. Exit 1 = refused or not applied. */
export async function runTune(
  options: TuneOptions,
  ports: TunePorts,
  write: (text: string) => void,
  onDetail?: (detail: TuneRunDetail) => void,
): Promise<number> {
  const now = ports.now ?? (() => new Date());
  const dir = options.instancePath;
  const machine = await ports.machine.read();
  const facts = await readInstance(ports.instanceFs, dir, ports.packFormat, options.javaPath !== undefined ? { javaPath: options.javaPath } : {});
  const lastUse = lastUseOf(facts.logText, machine);
  const routing = await routingFor(machine, ports.gpuPreferences, facts.javaPath, lastUse);
  const fit = computeFit({ machine, ...(facts.need ? { need: facts.need } : {}), heavy: detectHeavyFeatures(facts.mods), routing });

  const files: Record<string, string | null> = {};
  for (const rel of tuningFilesToRead(facts.layout)) files[rel] = await ports.instanceFs.readText(dir, rel);

  let gpu: { appPath: string; location: string; current: string | null } | { skip: string } | undefined;
  if (options.gpu === true) {
    if (!ports.gpuPreferences.supported) gpu = { skip: 'Choosing the graphics card per program is not supported on this system yet.' };
    else if (!isHybrid(machine.gpus)) gpu = { skip: 'This computer does not have both a built-in and a separate graphics card, so there is nothing to route.' };
    else if (facts.javaPath === undefined) gpu = { skip: "Tell me which Java the launcher uses with --java <path to javaw.exe> (Prism: Settings → Java)." };
    else if (!isJavaProgramPath(facts.javaPath)) gpu = { skip: `${facts.javaPath} is not a full path to java.exe or javaw.exe.` };
    else {
      const value = await ports.gpuPreferences.read(facts.javaPath);
      gpu = { appPath: facts.javaPath, location: ports.gpuPreferences.location, current: value.present ? value.data : null };
    }
  }

  const baseline: SessionBaseline = {
    schema: 'mpa-fit-baseline/1',
    appliedAt: now().toISOString(),
    ...(facts.logSha256 !== undefined && facts.logSha256 !== null ? { logSha256: facts.logSha256 } : {}),
    ...(facts.logText !== null ? { before: parseSessionLog(facts.logText) } : {}),
  };
  const plan = planTuning({
    layout: facts.layout,
    files,
    cpuThreads: machine.cpuThreads,
    ...(fit.arithmetic.suggestedXmxMb !== undefined ? { memory: { suggestedXmxMb: fit.arithmetic.suggestedXmxMb, budgetMb: fit.arithmetic.budgetMb } } : {}),
    ...(gpu ? { gpu } : {}),
    baseline,
    // Only when the pack's mods are known; otherwise every profile reports why it was left alone.
    ...(facts.mods.length > 0 ? { mods: facts.mods } : {}),
  });

  const json = options.json === true;
  const report = (detail: TuneRunDetail): void => {
    onDetail?.(detail);
    if (json) write(toJson({ ...detail, plan: { ...detail.plan, fileChanges: detail.plan.fileChanges.map((c) => c.relPath) } }));
  };
  if (!json) write(`${fit.headline}\n\n${renderTuningPlan(plan, { applying: options.apply === true })}`);

  if (options.apply !== true || (plan.fileChanges.length === 0 && plan.gpu === undefined)) {
    report({ fit, plan });
    return 0;
  }

  // FR-6 / AC-5: Prism keeps an instance's settings in memory and writes them back when the game
  // stops, so nothing is changed while it runs. A check that cannot run counts as running (P4).
  const running = await ports.processes.isRunning(PRISM_PROCESS_NAMES);
  if (running !== false) {
    const refusal =
      running === true
        ? 'Prism Launcher is running. It keeps this instance\'s settings in memory and writes them back when it closes, which would undo these changes. Close Prism Launcher, then apply again.'
        : 'Could not check whether Prism Launcher is running, so nothing was changed. Close Prism Launcher, then apply again.';
    if (!json) write(`\n✗ ${refusal}\n`);
    report({ fit, plan, refusal });
    return 1;
  }

  let instance: ApplyResult | undefined;
  if (plan.fileChanges.length > 0) {
    instance = await ports.instanceFs.apply(ports.instanceFs.plan(dir, plan.fileChanges), { confirm: true, label: 'tune' });
    if (!json) {
      write(
        instance.applied
          ? `\n✔ Changed ${plan.changes.length} setting(s) in the pack. Backup: ${instance.backupPath ?? '(none)'} — undo with 'mpa undo --instance <dir>'.\n`
          : `\n✗ Nothing was written: ${instance.reason ?? 'refused'}\n`,
        );
    }
    if (!instance.applied) {
      report({ fit, plan, instance });
      return 1;
    }
  }

  let gpuResult: TuneRunDetail['gpu'];
  if (plan.gpu !== undefined) {
    const at = now().toISOString();
    const record: GpuRoutingRecord = {
      id: `gpu-${at.replace(/[:.]/g, '-')}`,
      at,
      location: plan.gpu.location,
      appPath: plan.gpu.appPath,
      before: plan.gpu.before === null ? { present: false } : { present: true, data: plan.gpu.before },
      after: { present: true, data: plan.gpu.after },
    };
    // Record first: if the write is interrupted, the old value is still known (ADR 0012).
    await ports.gpuJournal.append(record);
    await ports.gpuPreferences.write(record.appPath, record.after);
    const back = await ports.gpuPreferences.read(record.appPath);
    const readBack = back.present ? back.data : null;
    const ok = readBack === plan.gpu.after;
    gpuResult = { applied: ok, recordId: record.id, readBack, ...(ok ? {} : { reason: 'The setting did not read back as written.' }) };
    if (!json) {
      write(
        ok
          ? `✔ Java is set to use the separate graphics card (set, not confirmed yet). Play once, then run 'mpa fit --after-session --instance <dir>' to confirm from the game log. Undo with 'mpa tune --undo-gpu --apply'.\n`
          : `✗ The graphics setting did not read back as written (${readBack ?? 'absent'}).\n`,
      );
    }
  }

  report({ fit, plan, ...(instance ? { instance } : {}), ...(gpuResult ? { gpu: gpuResult } : {}) });
  return gpuResult !== undefined && !gpuResult.applied ? 1 : 0;
}

/** Undo the newest graphics-preference change (preview by default). */
export async function runUndoGpu(
  options: UndoGpuOptions,
  ports: Pick<TunePorts, 'gpuPreferences' | 'gpuJournal' | 'now'>,
  write: (text: string) => void,
  onDetail?: (detail: UndoGpuRunDetail) => void,
): Promise<number> {
  const json = options.json === true;
  const done = (detail: UndoGpuRunDetail, text: string, code: number): number => {
    onDetail?.(detail);
    write(json ? toJson(detail) : text);
    return code;
  };
  const record = [...(await ports.gpuJournal.list())].reverse().find((r) => r.undoneAt === undefined && r.location === ports.gpuPreferences.location);
  if (record === undefined) return done({ applied: false, reason: 'No graphics-card change to undo.' }, 'No graphics-card change to undo.\n', 0);
  const show = (v: GpuRoutingRecord['before']): string => (v.present ? v.data : '(no setting)');
  const preview = `Undo graphics-card change ${record.id}: ${show(record.after)} → ${show(record.before)} for ${record.appPath} (${record.location}).\n`;
  const current = await ports.gpuPreferences.read(record.appPath);
  const drifted = JSON.stringify(current) !== JSON.stringify(record.after);
  if (drifted && options.force !== true) {
    const reason = `The setting was changed since (now ${show(current)}); undoing would replace that change. Re-run with --force to undo anyway.`;
    return done({ record, applied: false, reason }, `${preview}✗ ${reason}\n`, 1);
  }
  if (options.apply !== true) {
    return done({ record, applied: false, reason: 'Preview only.' }, `${preview}Preview only — nothing changed. Re-run with --apply to undo.\n`, 0);
  }
  await ports.gpuPreferences.write(record.appPath, record.before);
  const back = await ports.gpuPreferences.read(record.appPath);
  if (JSON.stringify(back) !== JSON.stringify(record.before)) {
    return done({ record, applied: false, reason: 'The setting did not read back as before.' }, `${preview}✗ The setting did not read back as before.\n`, 1);
  }
  await ports.gpuJournal.markUndone(record.id, (ports.now ?? (() => new Date()))().toISOString());
  return done({ record, applied: true }, `${preview}✔ Undone: the graphics setting is back exactly as it was.\n`, 0);
}

// --- real wiring ----------------------------------------------------------------------------

function realTunePorts(): TunePorts {
  const machine = createMachinePorts();
  return {
    ...machine,
    instanceFs: new GuardedInstanceFs(),
    packFormat: new PackwizFormat(),
    provider: createModrinthProvider(),
    loaderVersions: createOfficialLoaderVersions(),
  };
}

const stdout = (text: string): void => {
  process.stdout.write(text);
};

export async function runFitCli(options: FitOptions): Promise<number> {
  return runFit(options, realTunePorts(), stdout);
}

export async function runAfterSessionCli(options: AfterSessionOptions): Promise<number> {
  return runAfterSession(options, realTunePorts(), stdout);
}

export async function runTuneCli(options: TuneOptions): Promise<number> {
  return runTune(options, realTunePorts(), stdout);
}

export async function runUndoGpuCli(options: UndoGpuOptions): Promise<number> {
  return runUndoGpu(options, realTunePorts(), stdout);
}
