/**
 * The single guarded boundary for touching a user's game instance (Constitution P4).
 *
 * Detection is read-only. Mutations are **dry-run by default**: callers build a {@link ChangePlan},
 * review it, then `apply` it with explicit `confirm` — at which point a backup is taken
 * **before** anything is written. Nothing in Phase 0 writes through this yet; the guard exists
 * so that when features do, the safety contract is already enforced in one place.
 */

/** Read-only facts about a candidate instance directory (never mutates it). */
export interface InstanceInfo {
  readonly path: string;
  readonly hasMods: boolean;
  readonly hasConfig: boolean;
  readonly hasOptionsTxt: boolean;
  readonly hasVersions: boolean;
  /** True when enough markers are present to treat this as a real game instance. */
  readonly looksLikeInstance: boolean;
}

/** A single intended change, relative to the instance directory. */
export type FileChange =
  | { readonly kind: 'write'; readonly relPath: string; readonly contents: string }
  | { readonly kind: 'write-bytes'; readonly relPath: string; readonly contents: Uint8Array }
  | { readonly kind: 'delete'; readonly relPath: string }
  /**
   * Streamed copy of another instance file onto `relPath` (spec 0028: how undo restores a backup
   * without loading it into memory). The adapter re-hashes the source and refuses the whole plan
   * when it no longer matches `sha256`. The source may live under the history folder; the target
   * may not.
   */
  | { readonly kind: 'copy'; readonly relPath: string; readonly fromRelPath: string; readonly sha256: string }
  /** Remove a folder only if it is empty; a non-empty or missing folder is left as it is (spec 0028). */
  | { readonly kind: 'remove-dir'; readonly relPath: string };

/** The instance-relative folder holding backups and change history (spec 0028). */
export const HISTORY_DIR = '.mpa-backups';
/** The change-entry file name inside each backup folder (spec 0028). */
export const CHANGE_ENTRY_FILE = '.mpa-change.json';
/** The change-entry schema tag (spec 0028). */
export const CHANGE_ENTRY_SCHEMA = 'mpa-change/1';

/**
 * The test-boot result stored with a change (spec 0029 FR-14). Optional: entries written before
 * spec 0029, and changes that needed no test, have none and read as "not tested".
 */
export interface ChangeTestResult {
  readonly outcome: 'passed' | 'partial' | 'untestable' | 'not-available' | 'skipped' | 'failed' | 'timed-out';
  /** True when the user kept the change despite a failed or timed-out test. */
  readonly keptDespiteFailure?: boolean;
  readonly durationMs?: number;
  /** Names of the mods left out of the boot. */
  readonly excluded?: readonly string[];
}

/** A file's state at one moment: absent, or present with the SHA-256 of its bytes (spec 0028). */
export type FileState = { readonly present: false } | { readonly present: true; readonly sha256: string };

/**
 * One file touched by a change (spec 0028 FR-1). When `before.present`, its byte copy lives at the
 * same relative path inside the change's backup folder.
 */
export interface ChangeFileRecord {
  readonly relPath: string;
  readonly before: FileState;
  readonly after: FileState;
}

/**
 * The record of one confirmed apply (spec 0028), stored as
 * `<HISTORY_DIR>/<id>/<CHANGE_ENTRY_FILE>`. `applying` means the writes had started but did not
 * all finish; undo can still return such a change to its before-state.
 */
export interface ChangeEntry {
  readonly schema: typeof CHANGE_ENTRY_SCHEMA;
  readonly id: string;
  readonly createdAt: string;
  readonly label: string;
  readonly status: 'applying' | 'applied';
  readonly files: readonly ChangeFileRecord[];
  /** Folders the change created (did not exist before), instance-relative, deepest first. */
  readonly createdDirs: readonly string[];
  /** The test boot that preceded this change (spec 0029 FR-14); absent = not tested. */
  readonly testBoot?: ChangeTestResult;
}

/** A reviewable set of intended changes — produced without performing any I/O. */
export interface ChangePlan {
  readonly instanceDir: string;
  readonly changes: readonly FileChange[];
}

export interface ApplyOptions {
  /** Must be explicitly `true`; otherwise `apply` refuses and returns the dry-run reason. */
  readonly confirm: boolean;
  /** Where backups are written; defaults to a timestamped dir under the instance. */
  readonly backupDir?: string;
  /** Names the action in the change history (e.g. `build`, `install`, `undo <id>`) — spec 0028. */
  readonly label?: string;
  /** The test-boot result to store with the change (spec 0029 FR-14). */
  readonly testBoot?: ChangeTestResult;
}

export interface ApplyResult {
  readonly applied: boolean;
  /** Set when a backup was taken (always, before any write, when applied). */
  readonly backupPath?: string;
  /** Relative paths actually written/deleted. */
  readonly written: readonly string[];
  /** Explanation when `applied` is false (e.g. confirmation withheld). */
  readonly reason?: string;
  /** The change-history entry id recorded for this apply (spec 0028). */
  readonly changeId?: string;
}

export interface InstanceFs {
  /** Read-only probe; returns `null` when `dir` does not exist. */
  detectInstance(dir: string): Promise<InstanceInfo | null>;
  /**
   * Read-only: return a UTF-8 text file's contents relative to the instance, or `null` if it does
   * not exist. Refuses to read outside the instance directory. Never writes (Constitution P4).
   */
  readText(instanceDir: string, relPath: string): Promise<string | null>;
  /**
   * Read-only: return a file's raw bytes relative to the instance, or `null` if it does not exist.
   * Same path-escape guard as {@link readText}; never writes. Optional so existing implementations
   * need no change; the guarded adapter implements it (idempotency in spec 0018 relies on it).
   */
  readBytes?(instanceDir: string, relPath: string): Promise<Uint8Array | null>;
  /**
   * Read-only: list every **file** under the instance (or under `relDir` within it), as
   * forward-slash paths relative to the instance root. Never writes; anything resolving outside the
   * instance (symlink, junction) is skipped rather than followed. Optional so existing
   * implementations need no change; export overrides (spec 0024) rely on it.
   */
  listFiles?(instanceDir: string, relDir?: string): Promise<string[]>;
  /**
   * Read-only: the SHA-256 (hex) of a file relative to the instance, streamed, or `null` when it
   * does not exist. Same path-escape guard as {@link readBytes}. Optional so existing
   * implementations need no change; history and undo (spec 0028) require it.
   */
  hashFile?(instanceDir: string, relPath: string): Promise<string | null>;
  /** Build a dry-run plan. Performs no filesystem writes. */
  plan(instanceDir: string, changes: readonly FileChange[]): ChangePlan;
  /** Apply a plan — refuses without `confirm`; backs up before writing when confirmed. */
  apply(plan: ChangePlan, options: ApplyOptions): Promise<ApplyResult>;
}
