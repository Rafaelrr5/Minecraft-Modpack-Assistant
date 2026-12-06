/**
 * Crash-fix types (spec 0030) — a `0010` diagnosis turned into concrete, previewable changes to the
 * pack.
 *
 * UI-agnostic core (Constitution P2): the catalog is reached only through `ModSourceProvider`, the
 * disk only through `InstanceFs`/`PackFormat`, and nothing here writes. Applying a request is the
 * caller's job, through the `0029` test-boot gate and the guarded `InstanceFs` (Constitution P4).
 */
import type { CrashCategory } from '../crash-diagnosis/types.ts';
import type { PackState, PackStateMod } from '../domain/index.ts';
import type { FileChange } from '../ports/index.ts';
import type { LaunchProfile } from '../build/types.ts';

/** What a proposal does to the pack (spec FR-2..FR-8). */
export type CrashFixKind = 'update-mod' | 'remove-mod' | 'add-dependency' | 'set-side' | 'set-java' | 'set-memory';

/** One mod-level effect of a proposal, with the pinned entry before and after. */
export interface ModChange {
  readonly action: 'add' | 'remove' | 'replace' | 'set-side';
  readonly slug: string;
  readonly name: string;
  readonly before?: PackStateMod;
  readonly after?: PackStateMod;
  /** For an added dependency: the mod that needs it. */
  readonly requiredBy?: string;
}

/** A launch-setting effect of a proposal (`mpa-launch.json`). */
export interface LaunchChange {
  readonly field: 'java' | 'memory';
  readonly from: number;
  readonly to: number;
}

/** A fix the user can choose, by its number (spec FR-1). */
export interface CrashFixProposal {
  /** 1-based, stable within one plan. */
  readonly number: number;
  /** Index of the finding in the diagnosis report it answers. */
  readonly findingIndex: number;
  readonly category: CrashCategory;
  readonly kind: CrashFixKind;
  /** Beginner-facing one-liner (P8). */
  readonly summary: string;
  /** The `0028` history label, e.g. "Fix: replace fabric-api with its 1.21.1 build". */
  readonly label: string;
  /** Expert depth: versions, files, sources. */
  readonly details?: string;
  readonly modChanges: readonly ModChange[];
  readonly launchChange?: LaunchChange;
  /** True when the fix removes a mod from the pack: never part of "all" (FR-6). */
  readonly removesMod: boolean;
  /** True when the finding's mod was guessed from the error, not proven by the log (FR-5). */
  readonly suspected: boolean;
  readonly warnings: readonly string[];
  /** For `set-side`: this game folder ran as this side, so the mod's jar leaves it (FR-4). */
  readonly removeJarHere?: boolean;
}

interface FindingRef {
  readonly findingIndex: number;
  readonly category: CrashCategory;
  readonly mods: readonly string[];
}

/** What the system can do about one finding (FR-1). */
export type FindingFix =
  | (FindingRef & { readonly status: 'fixable'; readonly proposal: CrashFixProposal })
  | (FindingRef & { readonly status: 'already-fixed'; readonly message: string })
  | (FindingRef & { readonly status: 'not-fixable'; readonly reason: string });

/** Every finding's answer, plus the numbered proposals in order. */
export interface CrashFixPlan {
  readonly items: readonly FindingFix[];
  readonly proposals: readonly CrashFixProposal[];
}

/** The pack as it is on disk: its pinned description and launch settings. */
export interface PackSnapshot {
  readonly state: PackState;
  /** `null` when the folder has no (valid) `mpa-launch.json`. */
  readonly profile: LaunchProfile | null;
}

/** Which proposals the user chose (FR-16): every non-removal fix, or explicit numbers. */
export type FixSelection = 'all' | readonly number[];

export interface SelectedFixes {
  readonly chosen: readonly CrashFixProposal[];
  /** Removals left out of "all" (FR-6), so the user can be told how to choose them. */
  readonly skippedRemovals: readonly CrashFixProposal[];
  /** Set when the selection cannot be honoured (unknown number, conflicting fixes — FR-15). */
  readonly error?: string;
}

/** One planned file effect, for the preview (FR-10). */
export interface FixFileEffect {
  readonly relPath: string;
  readonly action: 'write' | 'delete';
}

/** The chosen fixes as one request (FR-11): the next pack and every file change, nothing written. */
export interface CrashFixRequest {
  readonly proposals: readonly CrashFixProposal[];
  readonly label: string;
  readonly next: PackState;
  /** Launch settings after the request (`null` when the pack has none). */
  readonly profile: LaunchProfile | null;
  readonly changes: readonly FileChange[];
  readonly files: readonly FixFileEffect[];
  /** True when the pack's jars are installed in this folder, so jars change with the description. */
  readonly jarsInstalled: boolean;
  /** Jars that could not be downloaded and verified; any failure refuses the request. */
  readonly failures: readonly { readonly fileName: string; readonly reason: string }[];
  readonly ok: boolean;
  /** Why the request cannot be applied, when `ok` is false. */
  readonly reason?: string;
}
