/**
 * Machine fit & tuning types (spec 0027). Every report is both machine-readable (the objects
 * themselves; the `-Xmx` feeds `0008`/`0025`) and human-readable (`render.ts`) — FR-8.
 * UI-agnostic core: nothing here imports the CLI or an integration (Constitution P2).
 */
import type { GpuInfo, GpuKind, MachineReadout } from '../ports/machine.ts';
import type { FileChange } from '../ports/instance-fs.ts';

/** The three answers spec 0027 FR-2 names, plus `unknown` when the pack's need is not known. */
export type FitVerdict = 'fits' | 'fits-if-apps-closed' | 'does-not-fit' | 'unknown';

/** Where the pack's memory need came from. */
export type NeedSource = 'requirements' | 'instance' | 'manual';

/** The pack's memory need, in MB of Java heap (`-Xmx`). */
export interface PackNeed {
  /** What the pack should get. */
  readonly recommendedMb: number;
  /** Below this the pack is not expected to run. */
  readonly minMb: number;
  readonly source: NeedSource;
  /** The `-Xmx` the instance is currently set to, when one is set. */
  readonly currentXmxMb?: number;
}

/** A mod set entry as the fit sees it: any of slug, name or jar file name. */
export interface ModRef {
  readonly slug?: string;
  readonly name?: string;
  readonly fileName?: string;
}

export type HeavyKind = 'far-terrain' | 'shader-loader' | 'physics' | 'audio-ray-tracing' | 'dense-worldgen';

/** What a heavy feature costs; `undefined` fields are not quantified by any source. */
export interface HeavyCost {
  /** The heap the mod's own documentation asks for, in MB (raises the recommendation). */
  readonly recommendedHeapMb?: number;
  readonly cpu: boolean;
  readonly gpu: boolean;
}

/** One known costly mod found in the pack (spec 0027 FR-3). */
export interface HeavyFeatureHit {
  readonly id: string;
  readonly name: string;
  readonly kind: HeavyKind;
  readonly cost: HeavyCost;
  /** Plain-language note for the player. */
  readonly note: string;
  readonly source: string;
  /** What in the mod set matched (slug or file name). */
  readonly matchedBy: string;
}

/** The numbers that decided the verdict, all in MB (spec 0027 FR-2). */
export interface FitArithmetic {
  readonly totalMb: number;
  readonly osReserveMb: number;
  readonly jvmOverheadMb: number;
  /** total − OS reserve − JVM overhead: the most heap this machine can give the game. */
  readonly budgetMb: number;
  readonly freeMb: number;
  readonly recommendedMb?: number;
  readonly minMb?: number;
  /** min(recommended, budget): never above the budget. */
  readonly suggestedXmxMb?: number;
  /** The `-Xmx` the warnings are about: the current setting, else the suggestion. */
  readonly chosenXmxMb?: number;
  /** Free memory the suggestion needs to start now (heap + JVM overhead). */
  readonly neededNowMb?: number;
}

/** What the last game log says about the graphics card actually used (spec 0027 FR-4). */
export interface RendererUse {
  readonly renderer: string;
  readonly kind: GpuKind;
  /** The machine adapter it matched, when one did. */
  readonly gpu?: GpuInfo;
}

/** The parsed OS graphics preference for one program. */
export type GpuPreferenceSetting = 'high-performance' | 'power-saving' | 'other' | 'unset' | 'malformed';

/** Routing state for the Java the launcher uses (spec 0027 FR-4, amended at planning). */
export interface GpuRoutingState {
  readonly supported: boolean;
  /** The Java program the preference is for; absent when not known. */
  readonly appPath?: string;
  readonly preference?: GpuPreferenceSetting;
  readonly rawPreference?: string;
  readonly location?: string;
  /** True when the machine has an integrated and a dedicated adapter. */
  readonly hybrid: boolean;
  readonly lastUse?: RendererUse;
  /**
   * `confirmed`: the last game log shows the dedicated card. `set-not-confirmed`: the preference
   * asks for it but no game session has shown it yet. `not-set`, `not-needed`, `unknown` as named.
   */
  readonly status: 'confirmed' | 'set-not-confirmed' | 'not-set' | 'not-needed' | 'unknown';
  readonly message: string;
}

/** The full machine-fit answer (spec 0027 §7). */
export interface FitReport {
  readonly verdict: FitVerdict;
  /** One plain line for a beginner. */
  readonly headline: string;
  readonly machine: MachineReadout;
  readonly arithmetic: FitArithmetic;
  /** The arithmetic in words, one step per line (expert view). */
  readonly steps: readonly string[];
  readonly heavy: readonly HeavyFeatureHit[];
  readonly gpuNotes: readonly string[];
  readonly warnings: readonly string[];
  readonly routing?: GpuRoutingState;
}

/** One proposed setting change (spec 0027 FR-5). */
export interface TuningChange {
  /** File relative to the folder the user named. */
  readonly file: string;
  readonly setting: string;
  readonly label: string;
  readonly before: string;
  readonly after: string;
  readonly reason: string;
  readonly source: string;
}

/** A profile setting that was looked at and left alone, with the reason. */
export interface TuningSkip {
  readonly file: string;
  readonly setting?: string;
  readonly why: string;
}

/** The graphics-preference part of a plan: outside the instance, applied separately (ADR 0012). */
export interface GpuRoutingChange {
  readonly appPath: string;
  readonly location: string;
  readonly before: string | null;
  readonly after: string;
  readonly reason: string;
}

/** The ordered, reviewable tuning plan (spec 0027 §7). Nothing is written to build it. */
export interface TuningPlan {
  readonly changes: readonly TuningChange[];
  readonly skipped: readonly TuningSkip[];
  /** The guarded writes for the instance part (InstanceFs `write` changes). */
  readonly fileChanges: readonly FileChange[];
  readonly gpu?: GpuRoutingChange;
  /** Why the GPU part is absent when it was asked for. */
  readonly gpuSkip?: string;
}

/** What one game session's log says (spec 0027 FR-7). */
export interface SessionSummary {
  readonly renderer?: string;
  readonly rendererLine?: number;
  /** From the first log line to `Sound engine started`; absent when either is missing. */
  readonly startupSeconds?: number;
  readonly tickLagEvents: number;
  readonly maxBehindMs: number;
  readonly outOfMemory: boolean;
  readonly outOfMemoryLine?: number;
}

export type Trend = 'better' | 'worse' | 'same' | 'unknown';

export interface SessionComparisonRow {
  readonly what: string;
  readonly before: string;
  readonly after: string;
  readonly trend: Trend;
}

/** The after-session check (spec 0027 FR-7). */
export interface AfterSessionReport {
  /** `no-new-session`: the log is the same one that was read when the change was applied. */
  readonly status: 'compared' | 'no-baseline' | 'no-new-session' | 'no-log';
  readonly after?: SessionSummary;
  readonly before?: SessionSummary;
  readonly rows: readonly SessionComparisonRow[];
  readonly rendererUse?: RendererUse;
  readonly routing?: GpuRoutingState;
  readonly message: string;
}

/** What `tune --apply` stores in the instance so the next session can be compared (FR-7). */
export interface SessionBaseline {
  readonly schema: 'mpa-fit-baseline/1';
  readonly appliedAt: string;
  /** SHA-256 of `logs/latest.log` when the change was applied; absent when there was none. */
  readonly logSha256?: string;
  readonly before?: SessionSummary;
}

/** The instance-relative file the baseline lives in. */
export const SESSION_BASELINE_FILE = '.mpa-fit/session-before.json';
