/**
 * Types for change history & undo (spec 0028). The entry shape itself lives in the `InstanceFs`
 * port, because the adapter writes it and the core reads it.
 */
import type { ChangeEntry, ChangePlan } from '../ports/instance-fs.ts';

/** One row of a pack's history (FR-2, FR-8). */
export type HistoryItem =
  | {
      readonly kind: 'change';
      readonly id: string;
      readonly entry: ChangeEntry;
      /** Structural check only (entry valid, before-copies present). The preview does the full check. */
      readonly undoable: boolean;
      readonly reason?: string;
      /** The id of a later change that undid this one (its label is `undo <this id>`). */
      readonly undoneBy?: string;
    }
  /** A backup folder from before spec 0028: it holds copies but no record of what changed. */
  | { readonly kind: 'legacy'; readonly id: string; readonly path: string; readonly fileCount: number }
  /** A folder whose entry file could not be read or validated (AC-9). */
  | { readonly kind: 'unreadable'; readonly id: string; readonly reason: string };

export interface ChangeHistory {
  readonly instanceDir: string;
  /** Newest first. */
  readonly items: readonly HistoryItem[];
}

/** What undo does to one file (FR-3). */
export type UndoAction = 'restore' | 'remove' | 'unchanged';

export interface UndoFileStep {
  readonly relPath: string;
  readonly action: UndoAction;
  /** The file no longer matches the state the change left it in (FR-5). */
  readonly drifted: boolean;
}

export interface UndoPlan {
  readonly instanceDir: string;
  /** The entry being undone; absent only when there is nothing to undo at all. */
  readonly entry?: ChangeEntry;
  readonly steps: readonly UndoFileStep[];
  /** Folders the change created, removed again when empty (AC-13). */
  readonly foldersToRemove: readonly string[];
  /** Leftover temp files of an interrupted change, cleaned up by the undo. */
  readonly leftoverTempFiles: readonly string[];
  /** Files that changed since the entry (edited by the user or by a later action). */
  readonly drift: readonly string[];
  /** Set when the undo must not run; the plan is then preview-only. */
  readonly refusal?: string;
  /** True when drift exists and the caller chose to override it (FR-5). */
  readonly forced: boolean;
  /** The guarded change set the confirmed undo applies. */
  readonly changePlan: ChangePlan;
}

export interface UndoResult {
  readonly applied: boolean;
  /** The new history entry the undo itself recorded (FR-6). */
  readonly changeId?: string;
  readonly backupPath?: string;
  readonly reason?: string;
}
