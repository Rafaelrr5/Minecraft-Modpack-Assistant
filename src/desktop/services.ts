/**
 * Desktop composition root (spec 0022) — the **Electron-free** backbone of the desktop adapter.
 *
 * It builds the standard port set once and exposes one typed method per capability, each delegating
 * to the **same** injectable capability runner the CLI uses (`runBuild`, `runInstall`, …) so there is
 * no second implementation of any domain logic (Constitution P2; spec 0022 FR-1/AC-8). Every method
 * returns a uniform {@link CapabilityResult}: the rendered `output`, an `exitCode`, and — where the
 * runner exposes one — the **structured** domain result in `data`. An optional `onLog` callback lets
 * the caller stream output as it is produced (the Electron layer wires this to `webContents.send`).
 *
 * This module imports only `core` / `integration` / `cli` + Node — **never** `electron`/`react` — so
 * it (and its tests) are covered by `npm run check` without installing the desktop toolchain.
 * Writes are unchanged: the runners forward `apply`/`force` to the guarded `InstanceFs`, which still
 * owns dry-run-by-default, backup-before-write, and path-escape refusal (Constitution P4).
 */
import {
  type ChatModel,
  type GameLauncher,
  type InstanceFs,
  type JarTransport,
  type LogAnalysisProvider,
  type ModSourceProvider,
  type LoaderVersionProvider,
  type PackFormat,
  type QuestDefinition,
  type ScriptDefinition,
  type ScriptValidator,
  parseOptionsKeybinds,
} from '../core/index.ts';
import { createModrinthProvider } from '../integration/modrinth/index.ts';
import { createOfficialLoaderVersions } from '../integration/loader-versions/official-loader-versions.ts';
import { GuardedInstanceFs } from '../integration/instance-fs/index.ts';
import { PackwizFormat } from '../integration/packwiz/index.ts';
import { createJarTransport } from '../integration/download/index.ts';
import { createGameLauncher } from '../integration/launcher/index.ts';
import { VmScriptValidator } from '../integration/script-validator/index.ts';
import { PackagingExporter } from '../integration/packaging/index.ts';
import { createMcLogsAnalysisProvider } from '../integration/mclogs/index.ts';

import { renderDoctor, runDoctor } from '../cli/commands/doctor.ts';
import { type OrchestrateDeps, type OrchestrateRunDetail, runOrchestrate } from '../cli/commands/orchestrate.ts';
import { type BuildRunDetail, runBuild } from '../cli/commands/build.ts';
import { type InstallRunDetail, runInstall } from '../cli/commands/install.ts';
import { type UndoRunDetail, runHistory, runUndo } from '../cli/commands/history.ts';
import type { ChangeHistory } from '../core/history/types.ts';
import { type LaunchRunDetail, runLaunch } from '../cli/commands/launch.ts';
import { type DiagnoseRunDetail, runDiagnose } from '../cli/commands/diagnose.ts';
import { type DiagnoseFixRunDetail, parseFixChoice, runDiagnoseFix } from '../cli/commands/diagnose-fix.ts';
import { runUpdates } from '../cli/commands/updates.ts';
import { runMigrate } from '../cli/commands/migrate.ts';
import { type ExportRunDetail, type PackExporter, runExport } from '../cli/commands/export.ts';
import { type ReleaseRunDetail, runRelease } from '../cli/commands/release.ts';
import {
  type QuestsRunDetail,
  runQuests,
  runQuestsAuthoring,
  selectAuthoringChatModel,
} from '../cli/commands/quests.ts';
import { type KubeJsRunDetail, runKubeJs, runKubeJsAuthoring } from '../cli/commands/kubejs.ts';
import type { TestBootFlags, TestBootPorts } from '../cli/commands/testboot-gate.ts';
import { realTestBootPorts } from '../cli/commands/testboot-ports.ts';
import { type TestBootCommandDetail, runTestBootCommand } from '../cli/commands/testboot.ts';
import {
  type FitRunDetail,
  type TuneRunDetail,
  type UndoGpuRunDetail,
  runAfterSession,
  runFit,
  runTune,
  runUndoGpu,
} from '../cli/commands/fit.ts';
import type { AfterSessionReport } from '../core/fit/types.ts';
import { type MachinePorts, createMachinePorts } from '../integration/machine/index.ts';

import type {
  BuildCallOptions,
  CapabilityResult,
  DiagnoseFixCallOptions,
  DiagnoseOptions,
  DoctorReport,
  ExportOptions,
  FitAfterSessionCallOptions,
  FitCallOptions,
  TuneCallOptions,
  UndoGpuCallOptions,
  HistoryOptions,
  InstallCallOptions,
  KubeJsCallOptions,
  LaunchCommandOptions,
  MigrateOptions,
  MigrationReport,
  OrchestrateOptions,
  OrchestrateResultData,
  QuestsCallOptions,
  ReleaseOptions,
  TestBootCommandOptions,
  TestBootScreenDetail,
  UpdateReport,
  UndoOptions,
  UpdatesOptions,
} from './shared/ipc-contract.ts';

/** A streaming sink for capability output (wired to the renderer in the Electron layer). */
export type LogSink = (text: string) => void;

/** The port set the desktop wires once; all overridable so the backbone is testable with fakes. */
export interface DesktopPorts {
  readonly loaderVersions: LoaderVersionProvider;
  readonly provider: ModSourceProvider;
  readonly instanceFs: InstanceFs;
  readonly packFormat: PackFormat;
  readonly transport: JarTransport;
  readonly launcher: GameLauncher;
  readonly scriptValidator: ScriptValidator;
  readonly exporter: PackExporter;
  readonly analyser: LogAnalysisProvider;
  /** Optional chat model for the `--describe` authoring paths; falls back to env selection. */
  readonly chatModel?: ChatModel;
  /**
   * Test-boot ports (spec 0029): the runner, the user's settings and JDK discovery. Build, install
   * and kubejs test a change with these before keeping it, exactly as the CLI does.
   */
  readonly testBoot: TestBootPorts;
  /**
   * Machine fit ports (spec 0027): memory/graphics readout, the running-program check and the
   * Windows graphics preference with its change record (ADR 0012).
   */
  readonly machine: MachinePorts;
}

/** The capability surface the Electron main process drives over IPC; mirrors `DesktopApi`. */
export interface DesktopServices {
  doctor(options?: { readonly instancePath?: string }, onLog?: LogSink): Promise<CapabilityResult<DoctorReport>>;
  orchestrate(options: OrchestrateOptions, onLog?: LogSink): Promise<CapabilityResult<OrchestrateResultData>>;
  build(options: BuildCallOptions, onLog?: LogSink): Promise<CapabilityResult<BuildRunDetail>>;
  install(options: InstallCallOptions, onLog?: LogSink): Promise<CapabilityResult<InstallRunDetail>>;
  launch(options: LaunchCommandOptions, onLog?: LogSink): Promise<CapabilityResult<LaunchRunDetail>>;
  diagnose(options: DiagnoseOptions, onLog?: LogSink): Promise<CapabilityResult<DiagnoseRunDetail>>;
  diagnoseFix(options: DiagnoseFixCallOptions, onLog?: LogSink): Promise<CapabilityResult<DiagnoseFixRunDetail>>;
  updates(options: UpdatesOptions, onLog?: LogSink): Promise<CapabilityResult<UpdateReport>>;
  migrate(options: MigrateOptions, onLog?: LogSink): Promise<CapabilityResult<MigrationReport>>;
  export(options: ExportOptions, onLog?: LogSink): Promise<CapabilityResult<ExportRunDetail>>;
  release(options: ReleaseOptions, onLog?: LogSink): Promise<CapabilityResult<ReleaseRunDetail>>;
  quests(def: QuestDefinition, options: QuestsCallOptions, onLog?: LogSink): Promise<CapabilityResult<QuestsRunDetail>>;
  questsDescribe(description: string, options: QuestsCallOptions, onLog?: LogSink): Promise<CapabilityResult<QuestsRunDetail>>;
  kubejs(def: ScriptDefinition, options: KubeJsCallOptions, onLog?: LogSink): Promise<CapabilityResult<KubeJsRunDetail>>;
  kubejsDescribe(description: string, options: KubeJsCallOptions, onLog?: LogSink): Promise<CapabilityResult<KubeJsRunDetail>>;
  history(options: HistoryOptions, onLog?: LogSink): Promise<CapabilityResult<ChangeHistory>>;
  undo(options: UndoOptions, onLog?: LogSink): Promise<CapabilityResult<UndoRunDetail>>;
  testboot(options: TestBootCommandOptions, onLog?: LogSink): Promise<CapabilityResult<TestBootScreenDetail>>;
  fit(options: FitCallOptions, onLog?: LogSink): Promise<CapabilityResult<FitRunDetail>>;
  fitAfterSession(options: FitAfterSessionCallOptions, onLog?: LogSink): Promise<CapabilityResult<AfterSessionReport>>;
  tune(options: TuneCallOptions, onLog?: LogSink): Promise<CapabilityResult<TuneRunDetail>>;
  tuneUndoGpu(options: UndoGpuCallOptions, onLog?: LogSink): Promise<CapabilityResult<UndoGpuRunDetail>>;
}

/** Build the default real port set (pure constructors — no I/O happens here). */
function defaultPorts(): DesktopPorts {
  return {
    provider: createModrinthProvider(),
    loaderVersions: createOfficialLoaderVersions(),
    instanceFs: new GuardedInstanceFs(),
    packFormat: new PackwizFormat(),
    transport: createJarTransport(),
    launcher: createGameLauncher(),
    scriptValidator: new VmScriptValidator(),
    exporter: new PackagingExporter(),
    analyser: createMcLogsAnalysisProvider(),
    testBoot: realTestBootPorts(),
    machine: createMachinePorts(),
  };
}

/**
 * Fold the flat IPC test-boot choices back into the CLI's nested `testBoot` option (spec 0029).
 * Only choices the user actually made are passed, so an untouched screen behaves like a bare
 * `--apply` on the terminal.
 */
function withTestBoot<T extends TestBootFlags>(options: T): Omit<T, keyof TestBootFlags> & { readonly testBoot?: TestBootFlags } {
  const { noTestBoot, keepAnyway, testTimeLimitSec, ...rest } = options;
  const flags: TestBootFlags = {
    ...(noTestBoot === true ? { noTestBoot: true } : {}),
    ...(keepAnyway === true ? { keepAnyway: true } : {}),
    ...(testTimeLimitSec !== undefined && testTimeLimitSec > 0 ? { testTimeLimitSec } : {}),
  };
  return Object.keys(flags).length > 0 ? { ...rest, testBoot: flags } : rest;
}

/** Accumulate written text while optionally streaming each chunk to a sink. */
function collector(onLog?: LogSink): { write: LogSink; output: () => string } {
  const chunks: string[] = [];
  return {
    write: (text) => {
      chunks.push(text);
      if (onLog) onLog(text);
    },
    output: () => chunks.join(''),
  };
}

/**
 * Construct the desktop service layer. Pass `overrides` to inject fakes (tests) or alternative
 * adapters; anything omitted uses the real adapter the CLI uses.
 */
export function createDesktopServices(overrides: Partial<DesktopPorts> = {}): DesktopServices {
  const ports: DesktopPorts = { ...defaultPorts(), ...overrides };

  return {
    async doctor(options = {}, onLog) {
      const report = await runDoctor({
        instanceFs: ports.instanceFs,
        ...(options.instancePath !== undefined ? { instancePath: options.instancePath } : {}),
      });
      const output = renderDoctor(report);
      if (onLog) onLog(output);
      return { exitCode: report.checks.some((c) => c.status === 'fail') ? 1 : 0, output, data: report };
    },

    async orchestrate(options, onLog) {
      const { write, output } = collector(onLog);
      // For pre-flight, read options.txt (read-only) so keybind remaps avoid keys already bound.
      const deps: OrchestrateDeps = { loaderVersions: ports.loaderVersions };
      if (options.preflight && options.instancePath) {
        const optionsTxt = await ports.instanceFs.readText(options.instancePath, 'options.txt');
        if (optionsTxt) Object.assign(deps, { currentKeybinds: parseOptionsKeybinds(optionsTxt) });
      }
      let detail: OrchestrateRunDetail = {};
      const result = await runOrchestrate(options, ports.provider, write, deps, (d) => {
        detail = d;
      });
      return {
        exitCode: result.issues.length > 0 ? 1 : 0,
        output: output(),
        data: { ...result, ...detail },
      };
    },

    async build(options, onLog) {
      const { write, output } = collector(onLog);
      let detail: BuildRunDetail | undefined;
      // `testBoot` + `transport` together turn on the gate, as `runBuildCli` wires them (spec 0029).
      const exitCode = await runBuild(
        withTestBoot(options),
        ports.provider,
        {
          packFormat: ports.packFormat,
          instanceFs: ports.instanceFs,
          loaderVersions: ports.loaderVersions,
          testBoot: ports.testBoot,
          transport: ports.transport,
        },
        write,
        (d) => {
          detail = d;
        },
      );
      return { exitCode, output: output(), ...(detail ? { data: detail } : {}) };
    },

    async install(options, onLog) {
      const { write, output } = collector(onLog);
      let detail: InstallRunDetail | undefined;
      const exitCode = await runInstall(
        withTestBoot(options),
        ports.transport,
        { packFormat: ports.packFormat, instanceFs: ports.instanceFs, testBoot: ports.testBoot },
        write,
        (d) => {
          detail = d;
        },
      );
      return { exitCode, output: output(), ...(detail ? { data: detail } : {}) };
    },

    async history(options, onLog) {
      const { write, output } = collector(onLog);
      let data: ChangeHistory | undefined;
      const exitCode = await runHistory(options, ports.instanceFs, write, (h) => {
        data = h;
      });
      return { exitCode, output: output(), ...(data ? { data } : {}) };
    },

    async undo(options, onLog) {
      const { write, output } = collector(onLog);
      let detail: UndoRunDetail | undefined;
      const exitCode = await runUndo(options, ports.instanceFs, write, (d) => {
        detail = d;
      });
      return { exitCode, output: output(), ...(detail ? { data: detail } : {}) };
    },

    async testboot(options, onLog) {
      const { write, output } = collector(onLog);
      let detail: TestBootCommandDetail | undefined;
      const exitCode = await runTestBootCommand(
        options,
        { ...ports.testBoot, instanceFs: ports.instanceFs, packFormat: ports.packFormat },
        write,
        (d) => {
          detail = d;
        },
      );
      // The consent screen (consent without yes) writes nothing; the detail carries the CLI's exact
      // text, location included, so both front ends show the same words (spec 0029 FR-8 / AC-25).
      const data: TestBootScreenDetail | undefined = detail;
      return { exitCode, output: output(), ...(data ? { data } : {}) };
    },

    async fit(options, onLog) {
      const { write, output } = collector(onLog);
      let detail: FitRunDetail | undefined;
      const exitCode = await runFit(
        options,
        { ...ports.machine, instanceFs: ports.instanceFs, packFormat: ports.packFormat },
        write,
        (d) => {
          detail = d;
        },
      );
      return { exitCode, output: output(), ...(detail ? { data: detail } : {}) };
    },

    async fitAfterSession(options, onLog) {
      const { write, output } = collector(onLog);
      let detail: AfterSessionReport | undefined;
      const exitCode = await runAfterSession(options, { ...ports.machine, instanceFs: ports.instanceFs }, write, (d) => {
        detail = d;
      });
      return { exitCode, output: output(), ...(detail ? { data: detail } : {}) };
    },

    async tune(options, onLog) {
      const { write, output } = collector(onLog);
      let detail: TuneRunDetail | undefined;
      // `apply` goes straight to the guarded seam (instance files) and the recorded graphics
      // preference (ADR 0012); this layer adds no write path of its own (P4).
      const exitCode = await runTune(
        options,
        { ...ports.machine, instanceFs: ports.instanceFs, packFormat: ports.packFormat },
        write,
        (d) => {
          detail = d;
        },
      );
      return { exitCode, output: output(), ...(detail ? { data: detail } : {}) };
    },

    async tuneUndoGpu(options, onLog) {
      const { write, output } = collector(onLog);
      let detail: UndoGpuRunDetail | undefined;
      const exitCode = await runUndoGpu(options, ports.machine, write, (d) => {
        detail = d;
      });
      return { exitCode, output: output(), ...(detail ? { data: detail } : {}) };
    },

    async launch(options, onLog) {
      const { write, output } = collector(onLog);
      let detail: LaunchRunDetail | undefined;
      const exitCode = await runLaunch(
        options,
        ports.launcher,
        { instanceFs: ports.instanceFs },
        write,
        (d) => {
          detail = d;
        },
      );
      return { exitCode, output: output(), ...(detail ? { data: detail } : {}) };
    },

    async diagnose(options, onLog) {
      const { write, output } = collector(onLog);
      let detail: DiagnoseRunDetail | undefined;
      const exitCode = await runDiagnose(
        options,
        ports.instanceFs,
        write,
        options.mclogs ? ports.analyser : undefined,
        (d) => {
          detail = d;
        },
      );
      return { exitCode, output: output(), ...(detail ? { data: detail } : {}) };
    },

    async diagnoseFix(options, onLog) {
      const { write, output } = collector(onLog);
      const { pick, apply, ...rest } = withTestBoot(options);
      // The same parser as `--fix`, so the screen and the terminal accept exactly the same choices.
      const fix = pick === undefined ? 'list' : parseFixChoice(pick);
      if (fix === null) return { exitCode: 2, output: 'Choose fixes by number (for example 1 or 1,3) or "all".\n' };
      let detail: DiagnoseFixRunDetail | undefined;
      const exitCode = await runDiagnoseFix(
        { ...rest, fix, apply: apply === true },
        {
          instanceFs: ports.instanceFs,
          packFormat: ports.packFormat,
          provider: ports.provider,
          transport: ports.transport,
          launcher: ports.launcher,
          testBoot: ports.testBoot,
          machine: ports.machine.machine,
        },
        write,
        (d) => {
          detail = d;
        },
      );
      return { exitCode, output: output(), ...(detail ? { data: detail } : {}) };
    },

    async updates(options, onLog) {
      const { write, output } = collector(onLog);
      const report = await runUpdates(options, ports.provider, write, ports.loaderVersions);
      return { exitCode: report.regression.hasRegression ? 1 : 0, output: output(), data: report };
    },

    async migrate(options, onLog) {
      const { write, output } = collector(onLog);
      const report = await runMigrate(options, ports.provider, write, ports.loaderVersions);
      return { exitCode: report.canMigrate ? 0 : 1, output: output(), data: report };
    },

    async export(options, onLog) {
      const { write, output } = collector(onLog);
      let detail: ExportRunDetail | undefined;
      const exitCode = await runExport(
        options,
        ports.provider,
        ports.exporter,
        write,
        ports.loaderVersions,
        ports.instanceFs,
        (d) => {
          detail = d;
        },
      );
      return { exitCode, output: output(), ...(detail ? { data: detail } : {}) };
    },

    async release(options, onLog) {
      const { write, output } = collector(onLog);
      let detail: ReleaseRunDetail | undefined;
      const exitCode = await runRelease(
        options,
        ports.provider,
        {
          packFormat: ports.packFormat,
          exporter: ports.exporter,
          loaderVersions: ports.loaderVersions,
          instanceFs: ports.instanceFs,
        },
        write,
        (d) => {
          detail = d;
        },
      );
      return { exitCode, output: output(), ...(detail ? { data: detail } : {}) };
    },

    async quests(def, options, onLog) {
      const { write, output } = collector(onLog);
      let detail: QuestsRunDetail | undefined;
      const exitCode = await runQuests(def, options, { instanceFs: ports.instanceFs }, write, (d) => {
        detail = d;
      });
      return { exitCode, output: output(), ...(detail ? { data: detail } : {}) };
    },

    async questsDescribe(description, options, onLog) {
      const { write, output } = collector(onLog);
      const choice = ports.chatModel
        ? { chatModel: ports.chatModel, note: '' }
        : await selectAuthoringChatModel();
      if (!choice.chatModel) return { exitCode: 2, output: `${choice.note}\n` };
      if (choice.note !== '') write(`${choice.note}\n`); // who receives the description (spec 0031)
      let detail: QuestsRunDetail | undefined;
      const exitCode = await runQuestsAuthoring(
        description,
        options,
        { instanceFs: ports.instanceFs, chatModel: choice.chatModel },
        write,
        (d) => {
          detail = d;
        },
      );
      return { exitCode, output: output(), ...(detail ? { data: detail } : {}) };
    },

    async kubejs(def, options, onLog) {
      const { write, output } = collector(onLog);
      let detail: KubeJsRunDetail | undefined;
      const exitCode = await runKubeJs(
        def,
        withTestBoot(options),
        { instanceFs: ports.instanceFs, scriptValidator: ports.scriptValidator, testBoot: ports.testBoot },
        write,
        (d) => {
          detail = d;
        },
      );
      return { exitCode, output: output(), ...(detail ? { data: detail } : {}) };
    },

    async kubejsDescribe(description, options, onLog) {
      const { write, output } = collector(onLog);
      const choice = ports.chatModel
        ? { chatModel: ports.chatModel, note: '' }
        : await selectAuthoringChatModel();
      if (!choice.chatModel) return { exitCode: 2, output: `${choice.note}\n` };
      if (choice.note !== '') write(`${choice.note}\n`); // who receives the description (spec 0031)
      let detail: KubeJsRunDetail | undefined;
      const exitCode = await runKubeJsAuthoring(
        description,
        withTestBoot(options),
        {
          instanceFs: ports.instanceFs,
          scriptValidator: ports.scriptValidator,
          chatModel: choice.chatModel,
          testBoot: ports.testBoot,
        },
        write,
        (d) => {
          detail = d;
        },
      );
      return { exitCode, output: output(), ...(detail ? { data: detail } : {}) };
    },
  };
}
