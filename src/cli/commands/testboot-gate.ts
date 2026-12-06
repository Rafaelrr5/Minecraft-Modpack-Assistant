/**
 * The test-boot step shared by the commands that change what the game loads (spec 0029): `build`,
 * `install` and `kubejs`. A thin adapter (Constitution P2): it reads the pack's launch profile,
 * hands the request to the core gate, prints the result, and tells the command whether it may apply.
 *
 * Commands receive these ports optionally: without them (tests, embedders) a command behaves exactly
 * as before spec 0029.
 */
import * as path from 'node:path';

import {
  type ChangeTestResult,
  type FileChange,
  type GameLauncher,
  type InstanceFs,
  type LaunchProfile,
  type PackState,
  type PreflightReport,
  type TestBootResult,
  type TestBootRunner,
  type TestBootSettingsStore,
  LAUNCH_PROFILE_FILE,
  parseLaunchProfile,
  renderTestBoot,
  runTestBootGate,
  testBootRecordOf,
} from '../../core/index.ts';

/** The ports a test boot needs; injected so commands are testable without a game. */
export interface TestBootPorts {
  readonly runner: TestBootRunner;
  readonly launcher: Pick<GameLauncher, 'discoverJdks'>;
  readonly settings: TestBootSettingsStore;
  /** When free memory is short, check again before refusing (spec 0029 FR-12, amended 2026-12-06). */
  readonly memoryWait?: { readonly checks: number; readonly intervalMs: number };
}

/** The test-boot choices every gated command accepts (FR-13, FR-17). */
export interface TestBootFlags {
  /**
   * `--no-test-boot`: skip the test for this request. Also the explicit way to keep a request
   * when the test can't run right now (spec 0029 FR-13, amended 2026-12-06).
   */
  readonly noTestBoot?: boolean;
  /** `--keep-anyway`: apply even after a failed or timed-out test (never when the test could not run). */
  readonly keepAnyway?: boolean;
  /** `--test-time-limit <seconds>`: limit for this boot. */
  readonly testTimeLimitSec?: number;
}

export interface GateStep {
  /**
   * May the command apply the request? False after a failed test and when the test can't run right
   * now (`result.temporary`): the command then writes nothing and exits 1.
   */
  readonly apply: boolean;
  /** What to store with the change (spec 0028 entry), when anything. */
  readonly record?: ChangeTestResult;
  readonly result: TestBootResult;
}

/** Read and validate the pack's launch profile; `null` when absent or unreadable. */
export async function readLaunchProfile(instanceFs: InstanceFs, gameDir: string): Promise<LaunchProfile | null> {
  const json = await instanceFs.readText(gameDir, LAUNCH_PROFILE_FILE);
  if (json === null) return null;
  try {
    return parseLaunchProfile(json);
  } catch {
    return null;
  }
}

/** Run the gate for one confirmed request and print its result. */
export async function testBootStep(args: {
  readonly ports: TestBootPorts;
  readonly instanceFs: InstanceFs;
  readonly gameDir: string;
  readonly changes: readonly FileChange[];
  /** The launch settings after the request; `null` when the pack has none (not built by us). */
  readonly profile: LaunchProfile | null;
  readonly state?: PackState;
  readonly flags: TestBootFlags;
  readonly preflight?: PreflightReport;
  readonly onDemand?: boolean;
  readonly write: (text: string) => void;
  readonly signal?: AbortSignal;
}): Promise<GateStep> {
  if (args.profile === null) {
    const result: TestBootResult = {
      outcome: 'not-available',
      apply: true,
      message: `Not tested: this pack has no ${LAUNCH_PROFILE_FILE} (build it with \`mpa build\` first).`,
      excluded: [],
      notChecked: [],
      conflicts: [],
    };
    args.write(renderTestBoot(result));
    return { apply: true, record: { outcome: 'not-available' }, result };
  }
  const result = await runTestBootGate(
    {
      // Resolved, so `my-pack`, `./my-pack` and the absolute path are one instance: one boot at a time
      // and one evidence folder per pack (FR-10), however the path was typed.
      gameDir: path.resolve(args.gameDir),
      changes: args.changes,
      profile: args.profile,
      ...(args.state ? { state: args.state } : {}),
      ...(args.flags.noTestBoot ? { skip: true } : {}),
      ...(args.flags.keepAnyway ? { keepAnyway: true } : {}),
      ...(args.flags.testTimeLimitSec !== undefined ? { timeLimitSec: args.flags.testTimeLimitSec } : {}),
      ...(args.preflight ? { preflight: args.preflight } : {}),
      ...(args.onDemand ? { onDemand: true } : {}),
    },
    {
      runner: args.ports.runner,
      launcher: args.ports.launcher,
      settings: args.ports.settings,
      instanceFs: args.instanceFs,
      onProgress: (message) => args.write(`  ${message}\n`),
      ...(args.ports.memoryWait ? { memoryWait: args.ports.memoryWait } : {}),
      ...(args.signal ? { signal: args.signal } : {}),
    },
  );
  args.write(renderTestBoot(result));
  const record = testBootRecordOf(result);
  return { apply: result.apply, ...(record ? { record } : {}), result };
}
