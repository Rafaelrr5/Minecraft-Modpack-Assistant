/**
 * Shared IPC contract between the Electron main process, the preload bridge, and the renderer
 * (spec 0022, FR-3). This module is **Electron- and React-free**: it imports only TYPES, so every
 * layer can depend on it without pulling a runtime in. Channel names + the result envelope live
 * here; the renderer reaches them only through the preload (`window.mpa`).
 */
import type { DoctorReport } from '../../cli/commands/doctor.ts';
import type { OrchestrateOptions, OrchestrateRunDetail } from '../../cli/commands/orchestrate.ts';
import type { BuildOptions, BuildRunDetail } from '../../cli/commands/build.ts';
import type { InstallOptions, InstallRunDetail } from '../../cli/commands/install.ts';
import type { HistoryOptions, UndoOptions, UndoRunDetail } from '../../cli/commands/history.ts';
import type { ChangeHistory } from '../../core/history/types.ts';
import type { LaunchCommandOptions, LaunchRunDetail } from '../../cli/commands/launch.ts';
import type { DiagnoseOptions, DiagnoseRunDetail } from '../../cli/commands/diagnose.ts';
import type { DiagnoseFixRunDetail } from '../../cli/commands/diagnose-fix.ts';
import type { UpdatesOptions } from '../../cli/commands/updates.ts';
import type { MigrateOptions } from '../../cli/commands/migrate.ts';
import type { ExportOptions, ExportRunDetail } from '../../cli/commands/export.ts';
import type { ReleaseOptions, ReleaseRunDetail } from '../../cli/commands/release.ts';
import type { QuestsOptions, QuestsRunDetail } from '../../cli/commands/quests.ts';
import type { KubeJsOptions, KubeJsRunDetail } from '../../cli/commands/kubejs.ts';
import type { TestBootFlags } from '../../cli/commands/testboot-gate.ts';
import type { TestBootCommandDetail, TestBootCommandOptions } from '../../cli/commands/testboot.ts';
import type { TestBootResult } from '../../core/testboot/types.ts';
import type { ModpackBrief } from '../../core/domain/modpack-brief.ts';
import type { PromptKind } from '../interactive-session.ts';
import type {
  AfterSessionOptions,
  FitOptions,
  FitRunDetail,
  TuneOptions,
  TuneRunDetail,
  UndoGpuOptions,
  UndoGpuRunDetail,
} from '../../cli/commands/fit.ts';
import type { AfterSessionReport } from '../../core/fit/types.ts';
import type {
  MigrationReport,
  OrchestrationResult,
  QuestDefinition,
  ScriptDefinition,
  UpdateReport,
} from '../../core/index.ts';

/**
 * The uniform envelope every capability returns: a process-style `exitCode`, the rendered text
 * `output` (what the CLI would have printed — shown in the renderer's log/report pane), and an
 * optional `data` payload carrying the capability's **structured** domain result where one exists.
 */
export interface CapabilityResult<T = undefined> {
  readonly exitCode: number;
  readonly output: string;
  readonly data?: T;
}

/**
 * The test-boot choices (spec 0029 FR-13/FR-17) travel **flat** over IPC — `noTestBoot`,
 * `keepAnyway`, `testTimeLimitSec` next to `apply`/`force` — and the service layer folds them back
 * into the CLI's nested `testBoot` option. One flat object keeps the guard's schema a single level.
 */
export type WithTestBootFlags<T> = Omit<T, 'testBoot'> & TestBootFlags;

/**
 * The Test boot screen's structured result: the command's own detail plus, when the consent screen
 * was asked for (`consent` without `yes`, which writes nothing), the CLI's consent text word for
 * word (spec 0029 FR-8 / AC-25). It is sent from the main process rather than imported here because
 * the text lives in a module that touches the disk, which the renderer bundle must never pull in.
 */
export type TestBootScreenDetail = TestBootCommandDetail;

/** What the Build screen sends: the CLI's `BuildOptions` with the test-boot choices flattened. */
export type BuildCallOptions = WithTestBootFlags<BuildOptions>;
/** What the Install screen sends: the CLI's `InstallOptions` with the test-boot choices flattened. */
export type InstallCallOptions = WithTestBootFlags<InstallOptions>;

/**
 * What the Explain-a-crash screen sends to look for and apply fixes (spec 0030). `pick` is the CLI's
 * `--fix` value as text (`"1"`, `"1,3"`, `"all"`); absent = list the fixes. The test-boot choices
 * are flat, as on Install.
 */
export type DiagnoseFixCallOptions = Omit<DiagnoseOptions, 'mclogs' | 'json'> &
  TestBootFlags & {
    readonly pick?: string;
    readonly apply?: boolean;
  };

/**
 * Machine fit (spec 0027). The screen checks an instance folder (or a memory figure) — sizing a mod
 * list from the catalog stays on the Resolve screen — and gets the structured reports, never text.
 */
export type FitCallOptions = Omit<FitOptions, 'pack' | 'json'>;
export type FitAfterSessionCallOptions = Omit<AfterSessionOptions, 'json'>;
export type TuneCallOptions = Omit<TuneOptions, 'json'>;
export type UndoGpuCallOptions = Omit<UndoGpuOptions, 'json'>;

/** Options for capabilities whose structured definition is supplied by the UI (not a file path). */
export type QuestsCallOptions = Omit<QuestsOptions, 'defPath' | 'describe'>;
export type KubeJsCallOptions = WithTestBootFlags<Omit<KubeJsOptions, 'defPath' | 'describe' | 'questsPath'>> & {
  readonly questDefinition?: QuestDefinition;
};

/**
 * The resolved set plus the optional requirements/pre-flight reports, in ONE payload (FR-2). The
 * Resolve screen shows dependencies, requirements and pre-flight together, so it must receive them
 * together rather than re-running the resolve three times.
 */
export type OrchestrateResultData = OrchestrationResult & OrchestrateRunDetail;

export type {
  DiagnoseFixRunDetail,
  AfterSessionReport,
  FitRunDetail,
  TuneRunDetail,
  UndoGpuRunDetail,
  DiagnoseRunDetail,
  ExportRunDetail,
  InstallRunDetail,
  BuildRunDetail,
  KubeJsRunDetail,
  LaunchRunDetail,
  OrchestrateRunDetail,
  QuestsRunDetail,
  ReleaseRunDetail,
  TestBootCommandDetail,
  TestBootCommandOptions,
  TestBootFlags,
  TestBootResult,
};

/** `ipcRenderer.invoke(<channel>)` channel names — one per capability. */
export const IPC = {
  doctor: 'mpa:doctor',
  orchestrate: 'mpa:orchestrate',
  build: 'mpa:build',
  install: 'mpa:install',
  launch: 'mpa:launch',
  diagnose: 'mpa:diagnose',
  diagnoseFix: 'mpa:diagnose-fix',
  updates: 'mpa:updates',
  migrate: 'mpa:migrate',
  export: 'mpa:export',
  release: 'mpa:release',
  quests: 'mpa:quests',
  questsDescribe: 'mpa:quests-describe',
  kubejs: 'mpa:kubejs',
  kubejsDescribe: 'mpa:kubejs-describe',
  history: 'mpa:history',
  undo: 'mpa:undo',
  testboot: 'mpa:testboot',
  // Conversations (spec 0022 T-0022-10): each call runs until the conversation ends; the turns
  // travel over PROMPT_EVENT / REPLY_EVENT below, keyed by the caller's session id.
  discover: 'mpa:discover',
  assistantInfo: 'mpa:assistant-info',
  assistant: 'mpa:assistant',
  sessionCancel: 'mpa:session-cancel',
  fit: 'mpa:fit',
  fitAfterSession: 'mpa:fit-after-session',
  tune: 'mpa:tune',
  tuneUndoGpu: 'mpa:tune-undo-gpu',
} as const;

/** main → renderer streaming of capability log/progress text, keyed by a session id. */
export const LOG_EVENT = 'mpa:log';
/**
 * main → renderer: an interactive capability (discover/assistant) asks the user a question.
 * Payload: `(sessionId, prompt, kind)` — `kind` tells the screen how to present it ({@link PromptKind}).
 */
export const PROMPT_EVENT = 'mpa:prompt';
/** renderer → main: the user's answer to a {@link PROMPT_EVENT}. */
export const REPLY_EVENT = 'mpa:reply';

/**
 * Exit code a capability returns when the distribution gate refused the pack (spec 0023). The
 * renderer uses it to show the refusal and withhold the normal confirmation; re-exported here so
 * no UI layer reaches into `core/` directly.
 */
export { EXIT_BLOCKED } from '../../core/distribution/gate.ts';

/** People-facing label for a history entry (spec 0028), shared with the CLI text. Pure. */
export { describeChange } from '../../core/history/render.ts';

export type {
  BuildOptions,
  ChangeHistory,
  HistoryOptions,
  UndoOptions,
  UndoRunDetail,
  DiagnoseOptions,
  DoctorReport,
  ExportOptions,
  InstallOptions,
  KubeJsOptions,
  LaunchCommandOptions,
  MigrateOptions,
  MigrationReport,
  OrchestrateOptions,
  OrchestrationResult,
  QuestDefinition,
  QuestsOptions,
  ReleaseOptions,
  ScriptDefinition,
  UpdateReport,
  UpdatesOptions,
};

// --- Conversations (spec 0022, T-0022-10) ---

export type { ModpackBrief, PromptKind };

/** Every conversation call carries the renderer-chosen id its turns are keyed by. */
export interface SessionCallOptions {
  /** Letters, digits, `-` and `_`, at most 64 characters; must not belong to a live conversation. */
  readonly sessionId: string;
}

/** Start the Discover conversation (spec 0001). It never writes to an instance. */
export interface DiscoverCallOptions extends SessionCallOptions {
  readonly audienceLevel?: 'beginner' | 'expert';
}

/** What the Discover conversation produced. `brief` is set only when the user confirmed it. */
export interface DiscoverRunDetail {
  readonly brief?: ModpackBrief;
  /** True when the user closed the conversation before it finished. */
  readonly cancelled?: boolean;
}

/**
 * What the Assistant screen shows **before** anything is sent (spec 0022 FR-7): which provider the
 * `MPA_LLM_PROVIDER` selector would use (or none), who receives the conversation and by which route
 * (spec 0031), and the plain-language reason. Reading this sends nothing to any provider — it looks
 * at which keys are configured, or asks the installed Claude Code / Codex whether you are signed in;
 * a key or sign-in never leaves main.
 */
export interface AssistantInfo {
  /** `null` → no usable key or sign-in: the session would run without a language model. */
  readonly provider: 'nvidia' | 'google' | 'claude-code' | 'codex' | null;
  /** People-facing provider name, when one is selected. */
  readonly providerLabel?: string;
  /** `key` → an API key set on this computer; `sign-in` → the user's own Claude Code / Codex sign-in. */
  readonly access?: 'key' | 'sign-in';
  /** One sentence: which company receives the conversation, and by which route (spec 0031). */
  readonly egress?: string;
  /** One sentence: why this provider, or why none. */
  readonly note: string;
}

/** Start the Assistant conversation (spec 0017). `noLlm` runs it without a language model. */
export interface AssistantCallOptions extends SessionCallOptions {
  readonly expert?: boolean;
  readonly instancePath?: string;
  readonly noLlm?: boolean;
}

/** What the Assistant conversation produced (its deterministic artifacts, not the chat log). */
export interface AssistantRunDetail {
  /** `llm` when a language model backed the session, `deterministic` otherwise. */
  readonly mode: 'llm' | 'deterministic';
  readonly brief?: ModpackBrief;
  /**
   * True if the user pressed Confirm on a build during the session. Absent when the session was
   * closed early — the transcript then says what happened.
   */
  readonly confirmedApply?: boolean;
  readonly cancelled?: boolean;
}

/**
 * The renderer-facing surface exposed on `window.mpa` by the preload (FR-3). Mirrors
 * {@link DesktopServices} one-to-one, minus the main-process `onLog` callback — the renderer
 * subscribes to streamed output via {@link onLog} events instead.
 */
export interface DesktopApi {
  doctor(options?: { readonly instancePath?: string }): Promise<CapabilityResult<DoctorReport>>;
  orchestrate(options: OrchestrateOptions): Promise<CapabilityResult<OrchestrateResultData>>;
  build(options: BuildCallOptions): Promise<CapabilityResult<BuildRunDetail>>;
  install(options: InstallCallOptions): Promise<CapabilityResult<InstallRunDetail>>;
  launch(options: LaunchCommandOptions): Promise<CapabilityResult<LaunchRunDetail>>;
  diagnose(options: DiagnoseOptions): Promise<CapabilityResult<DiagnoseRunDetail>>;
  diagnoseFix(options: DiagnoseFixCallOptions): Promise<CapabilityResult<DiagnoseFixRunDetail>>;
  updates(options: UpdatesOptions): Promise<CapabilityResult<UpdateReport>>;
  migrate(options: MigrateOptions): Promise<CapabilityResult<MigrationReport>>;
  export(options: ExportOptions): Promise<CapabilityResult<ExportRunDetail>>;
  release(options: ReleaseOptions): Promise<CapabilityResult<ReleaseRunDetail>>;
  quests(def: QuestDefinition, options: QuestsCallOptions): Promise<CapabilityResult<QuestsRunDetail>>;
  questsDescribe(description: string, options: QuestsCallOptions): Promise<CapabilityResult<QuestsRunDetail>>;
  kubejs(def: ScriptDefinition, options: KubeJsCallOptions): Promise<CapabilityResult<KubeJsRunDetail>>;
  kubejsDescribe(description: string, options: KubeJsCallOptions): Promise<CapabilityResult<KubeJsRunDetail>>;
  history(options: HistoryOptions): Promise<CapabilityResult<ChangeHistory>>;
  undo(options: UndoOptions): Promise<CapabilityResult<UndoRunDetail>>;
  testboot(options: TestBootCommandOptions): Promise<CapabilityResult<TestBootScreenDetail>>;
  /** Run the Discover conversation; resolves when it ends (confirmed, declined or closed). */
  discover(options: DiscoverCallOptions): Promise<CapabilityResult<DiscoverRunDetail>>;
  /** Which language model the Assistant would use — read before anything is sent (FR-7). */
  assistantInfo(): Promise<AssistantInfo>;
  /** Run the Assistant conversation; resolves when it ends. */
  assistant(options: AssistantCallOptions): Promise<CapabilityResult<AssistantRunDetail>>;
  /** End a running conversation; its pending question is dropped. Resolves even if it already ended. */
  cancelSession(sessionId: string): Promise<boolean>;
  /** Answer the current question of a conversation. */
  reply(sessionId: string, answer: string): void;
  /** Subscribe to a conversation's questions; returns an unsubscribe function. */
  onPrompt(handler: (sessionId: string, prompt: string, kind: PromptKind) => void): () => void;
  fit(options: FitCallOptions): Promise<CapabilityResult<FitRunDetail>>;
  fitAfterSession(options: FitAfterSessionCallOptions): Promise<CapabilityResult<AfterSessionReport>>;
  tune(options: TuneCallOptions): Promise<CapabilityResult<TuneRunDetail>>;
  tuneUndoGpu(options: UndoGpuCallOptions): Promise<CapabilityResult<UndoGpuRunDetail>>;
  /** Subscribe to streamed capability output; returns an unsubscribe function. */
  onLog(handler: (sessionId: string, text: string) => void): () => void;
}
