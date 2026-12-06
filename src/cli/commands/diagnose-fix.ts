/**
 * `mpa diagnose --fix` (spec 0030) — turn the diagnosis into numbered fixes to the pack, preview the
 * chosen ones, and on `--apply` keep them only after the `0029` test boot, through the guarded
 * `InstanceFs` so `0028` records the change and `mpa undo` takes it back.
 *
 * A **thin adapter** (Constitution P2): it reads the pack and the log, calls the `crash-fixes` core,
 * prints, and applies the way `install` does. Dry-run by default (Constitution P4).
 */
import * as path from 'node:path';

import {
  type CrashFixPlan,
  type CrashFixRequest,
  type DiagnosisReport,
  type GameLauncher,
  type InstanceFs,
  type JarTransport,
  type LoaderFamily,
  type MachineProbe,
  type ModSourceProvider,
  type PackFormat,
  type PackSnapshot,
  type PackState,
  type SelectedFixes,
  type TestBootResult,
  buildFixRequest,
  heapBudgetMb,
  planCrashFixes,
  renderFixApplied,
  renderFixPlan,
  renderFixRequest,
  selectFixes,
} from '../../core/index.ts';
import { createJarTransport } from '../../integration/download/index.ts';
import { GuardedInstanceFs } from '../../integration/instance-fs/index.ts';
import { createGameLauncher } from '../../integration/launcher/index.ts';
import { NodeMachineProbe } from '../../integration/machine/index.ts';
import { createModrinthProvider } from '../../integration/modrinth/index.ts';
import { PackwizFormat } from '../../integration/packwiz/index.ts';
import { type DiagnoseRunDetail, runDiagnose } from './diagnose.ts';
import { type GateStep, type TestBootFlags, type TestBootPorts, readLaunchProfile, testBootStep } from './testboot-gate.ts';
import { realTestBootPorts } from './testboot-ports.ts';

/** `list` shows the proposals; `all` or numbers choose them (FR-16). */
export type FixChoice = 'list' | 'all' | readonly number[];

export interface DiagnoseFixOptions {
  readonly instancePath: string;
  readonly crashPath?: string;
  readonly logPath?: string;
  readonly minecraft?: string;
  readonly loader?: LoaderFamily;
  readonly json?: boolean;
  readonly fix: FixChoice;
  /** Apply the chosen fixes (default false = preview only). */
  readonly apply?: boolean;
  /** Test-boot choices, as on `install` (spec 0029). */
  readonly testBoot?: TestBootFlags;
  /** The most memory (MB) the machine can give the game — the spec 0027 seam (FR-8). */
  readonly maxXmxMb?: number;
}

export interface DiagnoseFixPorts {
  readonly instanceFs: InstanceFs;
  readonly packFormat: PackFormat;
  readonly provider: ModSourceProvider;
  readonly transport?: JarTransport;
  readonly launcher?: Pick<GameLauncher, 'discoverJdks'>;
  /** When present, a fix is test-booted before it is kept (spec 0029). */
  readonly testBoot?: TestBootPorts;
  /** When present, a memory fix never exceeds what this PC can give (spec 0027 FR-8). */
  readonly machine?: MachineProbe;
}

/** The request as data, without the jar bytes (they stay in the process). */
export type CrashFixRequestView = Omit<CrashFixRequest, 'changes'>;

/** The structured outcome behind the printed text (spec 0022 FR-2) — also the `--json` output. */
export interface DiagnoseFixRunDetail {
  /** `null` when no crash report or log was found. */
  readonly report: DiagnosisReport | null;
  /** `null` when the folder has no pack description to fix. */
  readonly pack: { readonly name: string; readonly minecraft: string; readonly loader: string } | null;
  readonly plan?: CrashFixPlan;
  readonly selection?: SelectedFixes;
  readonly request?: CrashFixRequestView;
  readonly testBoot?: TestBootResult;
  /** True once the fix was written. */
  readonly applied?: boolean;
  readonly written?: readonly string[];
  readonly changeId?: string;
  /** A plain-language reason when nothing could be planned or applied. */
  readonly message?: string;
}

/** Parse `--fix` text: `list`, `all`, or `1` / `1,3`. `null` for anything else (a usage error). */
export function parseFixChoice(text: string): FixChoice | null {
  const value = text.trim().toLowerCase();
  if (value === 'list' || value === 'all') return value;
  if (!/^\d+(\s*,\s*\d+)*$/.test(value)) return null;
  const numbers = value.split(',').map((n) => Number(n.trim()));
  return numbers.every((n) => Number.isSafeInteger(n) && n > 0) ? numbers : null;
}

function viewOf(request: CrashFixRequest): CrashFixRequestView {
  return {
    proposals: request.proposals,
    label: request.label,
    next: request.next,
    profile: request.profile,
    files: request.files,
    jarsInstalled: request.jarsInstalled,
    failures: request.failures,
    ok: request.ok,
    ...(request.reason !== undefined ? { reason: request.reason } : {}),
  };
}

/** Diagnose → plan fixes → (preview chosen) → (apply after the test boot). Returns an exit code. */
export async function runDiagnoseFix(
  options: DiagnoseFixOptions,
  ports: DiagnoseFixPorts,
  write: (text: string) => void,
  onDetail?: (detail: DiagnoseFixRunDetail) => void,
): Promise<number> {
  const json = options.json === true;
  const say = json ? () => {} : write;
  const finish = (detail: DiagnoseFixRunDetail, code: number): number => {
    onDetail?.(detail);
    if (json) write(`${JSON.stringify(detail, null, 2)}\n`);
    return code;
  };

  let state: PackState;
  try {
    state = await ports.packFormat.readPack(options.instancePath);
  } catch {
    const message =
      `No pack description made by this tool was found in ${options.instancePath} (pack.toml). Fixes change the ` +
      'pack, so they need one; `mpa diagnose` without --fix still explains the crash.';
    say(`${message}\n`);
    return finish({ report: null, pack: null, message }, 1);
  }
  const pack = { name: state.name, minecraft: state.minecraft.raw, loader: `${state.loader.family} ${state.loader.version}` };
  const snapshot: PackSnapshot = { state, profile: await readLaunchProfile(ports.instanceFs, options.instancePath) };

  // The diagnosis itself, grounded on the pack's own version and loader unless the user said otherwise.
  let diagnosis: DiagnoseRunDetail | undefined;
  await runDiagnose(
    {
      instancePath: options.instancePath,
      ...(options.crashPath ? { crashPath: options.crashPath } : {}),
      ...(options.logPath ? { logPath: options.logPath } : {}),
      minecraft: options.minecraft ?? state.minecraft.raw,
      loader: options.loader ?? state.loader.family,
      partOfFix: true,
    },
    ports.instanceFs,
    say,
    undefined,
    (d) => {
      diagnosis = d;
    },
  );
  const report = diagnosis?.report ?? null;
  if (!report) return finish({ report: null, pack, message: 'No crash report or log was found, so there is nothing to fix.' }, 0);

  const jarsPresent = ports.instanceFs.listFiles
    ? (await ports.instanceFs.listFiles(options.instancePath, 'mods')).map((f) => path.posix.basename(f))
    : undefined;
  const maxXmxMb = options.maxXmxMb ?? (ports.machine ? heapBudgetMb((await ports.machine.read()).totalRamMb) : undefined);
  const plan = await planCrashFixes(report, snapshot, {
    provider: ports.provider,
    ...(ports.launcher ? { launcher: ports.launcher } : {}),
    ...(maxXmxMb !== undefined ? { maxXmxMb } : {}),
    ...(jarsPresent ? { jarsPresent } : {}),
  });
  if (options.fix === 'list') {
    say(renderFixPlan(plan, { instancePath: options.instancePath }));
    return finish({ report, pack, plan }, 0);
  }

  const selection = selectFixes(plan, options.fix);
  if (selection.error !== undefined) {
    say(`\n${selection.error}\n`);
    return finish({ report, pack, plan, selection, message: selection.error }, 1);
  }
  if (selection.skippedRemovals.length > 0) {
    say(
      `\nLeft out of "all" because they remove a mod: fix ${selection.skippedRemovals.map((p) => p.number).join(', ')}. ` +
        'Choose them by number if you want them.\n',
    );
  }

  const request = await buildFixRequest(selection.chosen, snapshot, {
    instanceDir: options.instancePath,
    instanceFs: ports.instanceFs,
    packFormat: ports.packFormat,
    ...(ports.transport ? { transport: ports.transport } : {}),
  });
  say(renderFixRequest(request, { applying: options.apply === true }));
  const base = { report, pack, plan, selection, request: viewOf(request) };
  if (!request.ok) return finish({ ...base, ...(request.reason ? { message: request.reason } : {}) }, 1);
  if (options.apply !== true) return finish(base, 0); // dry-run by default (FR-10)

  let gate: GateStep | undefined;
  if (ports.testBoot) {
    gate = await testBootStep({
      ports: ports.testBoot,
      instanceFs: ports.instanceFs,
      gameDir: options.instancePath,
      changes: request.changes,
      profile: request.profile,
      state: request.next,
      flags: options.testBoot ?? {},
      write: say,
    });
    if (!gate.apply) return finish({ ...base, testBoot: gate.result, applied: false }, 1); // nothing written (0029 FR-1)
  }

  const result = await ports.instanceFs.apply(ports.instanceFs.plan(options.instancePath, request.changes), {
    confirm: true,
    label: request.label,
    ...(gate?.record ? { testBoot: gate.record } : {}),
  });
  say(
    renderFixApplied({
      applied: result.applied,
      written: result.written,
      ...(result.reason !== undefined ? { reason: result.reason } : {}),
      ...(result.changeId !== undefined ? { changeId: result.changeId } : {}),
      instancePath: options.instancePath,
    }),
  );
  return finish(
    {
      ...base,
      ...(gate ? { testBoot: gate.result } : {}),
      applied: result.applied,
      written: result.written,
      ...(result.changeId !== undefined ? { changeId: result.changeId } : {}),
      ...(result.reason !== undefined ? { message: result.reason } : {}),
    },
    result.applied ? 0 : 1,
  );
}

/** Wire the real catalog, jar download, guarded filesystem, JDK discovery and test boot. */
export async function runDiagnoseFixCli(options: DiagnoseFixOptions): Promise<number> {
  return runDiagnoseFix(
    options,
    {
      instanceFs: new GuardedInstanceFs(),
      packFormat: new PackwizFormat(),
      provider: createModrinthProvider(),
      transport: createJarTransport(),
      launcher: createGameLauncher(),
      testBoot: realTestBootPorts(),
      machine: new NodeMachineProbe({ readGpus: false }),
    },
    (text) => process.stdout.write(text),
  );
}
