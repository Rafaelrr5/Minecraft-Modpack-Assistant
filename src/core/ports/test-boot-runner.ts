/**
 * Test-boot runner port (spec 0029) — the seam between the core's test-boot decisions (what to test,
 * what to leave out, how to read the result, whether the request is kept) and the
 * environment-sensitive act of building an isolated test area and booting the game headless.
 *
 * The core depends only on this interface, so every outcome is tested with a fake runner and CI never
 * boots the game (spec 0029 §6 Determinism, Constitution P3). The real adapter
 * (`src/integration/testboot/`) uses HeadlessMC (MIT), fetched on demand and pinned by checksum
 * ([ADR 0011](../../../docs/decisions/0011-test-boot-runner-downloads-game-files.md)).
 */
import type { FileChange } from './instance-fs.ts';

/** Why a test boot cannot run here (spec 0029 FR-12). */
export type NotAvailableReason =
  | 'loader'
  | 'platform'
  | 'no-helper-build'
  | 'no-java'
  | 'low-memory'
  | 'low-disk'
  | 'verification-failed'
  | 'no-consent'
  | 'download-failed'
  /** The runner was ready but could not set up or start this boot (test area, process start). */
  | 'setup-failed';

/** What the runner needs to know about the game to boot. */
export interface TestBootGame {
  readonly minecraftVersion: string;
  /** Loader family (`fabric`, …) and its pinned build. */
  readonly loader: { readonly family: string; readonly version: string };
}

/** The runner's verdict on whether it can boot this game on this machine, before any download. */
export type RunnerAvailability =
  | {
      readonly ok: true;
      /** Bytes still to download before the first boot of this game (0 when cached). */
      readonly downloadBytes: number;
      /** Where downloads and test areas live — shown in the consent text (FR-8, FR-11). */
      readonly cacheDir: string;
      /** Free memory and disk, for the core's FR-12 checks. */
      readonly freeMemoryBytes: number;
      readonly freeDiskBytes: number;
    }
  | { readonly ok: false; readonly reason: NotAvailableReason; readonly detail: string };

/** The isolated test area: a copy of the game folder with the request applied (FR-3, FR-6). */
export interface TestAreaSpec {
  /** The user's game folder (read-only source). */
  readonly gameDir: string;
  /** The request's changes, relative to `gameDir`, applied to the copy only (never to `gameDir`). */
  readonly changes: readonly FileChange[];
  /** Game-folder-relative files to leave out of the copy (excluded mods, FR-15). */
  readonly exclude: readonly string[];
}

export interface TestBootRequest {
  readonly area: TestAreaSpec;
  readonly game: TestBootGame;
  /** The JDK the core selected for the pack's pinned Java major (FR-4); never guessed. */
  readonly javaPath: string;
  /** The pack's JVM args, including its `-Xmx` (FR-4). */
  readonly jvmArgs: readonly string[];
  /** Hard limit for the boot itself, downloads excluded (FR-9). */
  readonly timeLimitMs: number;
  /** Regex sources: when one matches a log line, stop and report `fatal-line` (FR-9). */
  readonly fatalPatterns: readonly string[];
  /** Stable key for the instance: one boot per key at a time, evidence kept per key (FR-10, FR-11). */
  readonly instanceKey: string;
  /** When true and an earlier boot passed on byte-identical test content, return it without booting. */
  readonly reuseIdenticalPass: boolean;
}

/** What happened in one boot. Interpretation (passed/failed/…) is the core's job. */
export interface TestBootRun {
  readonly kind: 'exited' | 'timed-out' | 'fatal-line' | 'cancelled' | 'busy' | 'setup-failed';
  /** The game's exit code when it exited; `null` otherwise. */
  readonly exitCode: number | null;
  /** True when the helper mod's success marker was seen (entered a world and quit, FR-7). */
  readonly worldEntered: boolean;
  /** The boot's log (bounded tail is fine), for diagnosis. */
  readonly logText: string;
  /** The crash report the boot produced, when any. */
  readonly crashReportText?: string;
  /** The matched fatal line, for `fatal-line`. */
  readonly fatalLine?: string;
  readonly durationMs: number;
  /** Where this boot's evidence (log, command, result) is kept (FR-11). */
  readonly evidenceDir?: string;
  /** SHA-256 over the test area's content and launch settings. */
  readonly fingerprint?: string;
  /** True when an earlier identical pass was returned instead of booting. */
  readonly reused?: boolean;
  /** The command that ran, for experts (P8). */
  readonly command?: string;
  /** Explanation for `busy` / `setup-failed` / `cancelled`. */
  readonly detail?: string;
}

export interface TestBootRunner {
  /** Can this game be booted here? Reads only the runner's own cache and the machine; never downloads. */
  availability(game: TestBootGame): Promise<RunnerAvailability>;
  /**
   * Download (or reuse) the runner, helper mod and game files, verifying each before use (FR-11).
   * `javaPath` is the Java the boot will use; the loader installer runs on it during the download.
   */
  prepare(
    game: TestBootGame,
    onProgress?: (message: string) => void,
    javaPath?: string,
  ): Promise<{ readonly ok: true } | { readonly ok: false; readonly reason: NotAvailableReason; readonly detail: string }>;
  /** Build the test area, boot, enforce limits, kill everything it started, keep the evidence. */
  run(request: TestBootRequest, signal?: AbortSignal): Promise<TestBootRun>;
  /** Remove every download and test area (FR-11). */
  clearCache(): Promise<{ readonly freedBytes: number }>;
  /** Where downloads and test areas are stored, for the consent text (FR-8, AC-15). No I/O. */
  cacheLocation(): string;
}

/** The user's remembered test-boot settings (FR-8, FR-17). */
export interface TestBootSettings {
  /** Set once the user confirmed all three consent points; absent = no consent. */
  readonly consent?: { readonly givenAt: string };
  /** User-chosen boot time limit in seconds; absent = the size-based default (FR-9). */
  readonly timeLimitSec?: number;
}

export interface TestBootSettingsStore {
  read(): Promise<TestBootSettings>;
  write(settings: TestBootSettings): Promise<void>;
}
