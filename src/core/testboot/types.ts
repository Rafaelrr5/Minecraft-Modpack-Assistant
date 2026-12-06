/**
 * Test-boot types (spec 0029) — the outcome of booting a pack headless before a request is kept.
 *
 * UI-agnostic core (Constitution P2): the boot itself is reached only through the injected
 * `TestBootRunner` port; this module decides what to test, what to leave out, how to read the
 * result and whether the request may be applied.
 */
import type { DiagnosisReport } from '../crash-diagnosis/types.ts';
import type { ChangeTestResult, NotAvailableReason } from '../ports/index.ts';

/** One list of outcomes, used everywhere (FR-13). */
export type TestBootOutcome =
  | 'passed'
  | 'partial'
  | 'untestable'
  | 'failed'
  | 'timed-out'
  | 'not-available'
  | 'skipped'
  /** The request does not change what the game loads (FR-2): no boot, nothing recorded. */
  | 'not-needed'
  /** Another test boot of this instance is running (FR-10): the request is not applied. */
  | 'busy'
  /** The user cancelled while the boot ran: the request is not applied. */
  | 'cancelled'
  /** Files the request touches were edited while the boot ran (AC-19): the request is not applied. */
  | 'instance-changed';

/** A mod left out of the boot and why (FR-15). */
export interface ExcludedMod {
  /** Game-folder-relative jar path, e.g. `mods/sodium-fabric-0.8.13+mc1.21.1.jar`. */
  readonly relPath: string;
  /** The mod's display name (or the jar name when unknown). */
  readonly name: string;
  /** Plain-language reason, e.g. "can't run without a window". */
  readonly reason: string;
  /** Where the fact comes from (DOMAIN-KNOWLEDGE §10, or the boot log that showed the dependency). */
  readonly evidence: string;
}

/** A `0007` suspected conflict as the boot left it (FR-16). */
export interface ConflictVerdict {
  readonly mods: readonly string[];
  readonly verdict: 'confirmed' | 'not-reproduced';
}

/** The full result of the test-boot gate for one request. */
export interface TestBootResult {
  readonly outcome: TestBootOutcome;
  /** An on-demand test of the pack as it is (FR-17): there is no change to keep or refuse. */
  readonly onDemand?: boolean;
  /** Whether the caller may apply the request (FR-13 table, plus keep-anyway). */
  readonly apply: boolean;
  /** True when the request is applied despite `failed`/`timed-out` because the user asked (FR-13). */
  readonly keptDespiteFailure?: boolean;
  /** Set for `not-available`. */
  readonly notAvailableReason?: NotAvailableReason;
  /**
   * True when the test could not run *right now* (low memory or disk, a download or setup problem,
   * another boot of this pack running): the request was not applied and nothing was written. The
   * user can run the same request again, or keep it without a test by skipping the test boot
   * (FR-12/FR-13, amended 2026-12-06). Keep-anyway does not apply: it is for failed tests only.
   */
  readonly temporary?: boolean;
  /** One plain-language sentence for the user (P8). */
  readonly message: string;
  readonly durationMs?: number;
  readonly excluded: readonly ExcludedMod[];
  /** Things a pass does not prove for this request (FR-18). */
  readonly notChecked: readonly string[];
  readonly diagnosis?: DiagnosisReport;
  readonly conflicts: readonly ConflictVerdict[];
  /** Expert depth (P8). */
  readonly evidenceDir?: string;
  readonly command?: string;
  /** True when an earlier identical pass was reused instead of booting again. */
  readonly reused?: boolean;
  /** Number of jars in the test area (counted as the user sees them, FR-15). */
  readonly testedMods?: number;
  readonly totalMods?: number;
}

/** What goes into the `0028` history entry (FR-14). */
export type TestBootRecord = ChangeTestResult;
