/**
 * The test-boot gate (spec 0029): before a request that changes what the game loads is applied,
 * boot the pack as it would be after the request, in an isolated test area, and decide whether the
 * request may be kept (FR-1, FR-13).
 *
 *   skip / not needed / not available  → applied as today, recorded "not tested"     FR-2, FR-12, FR-17
 *   every changed mod untestable        → applied, labelled "could not be tested"     FR-13, FR-15
 *   boot                                → passed / partial: applied                    FR-7, FR-15
 *                                         failed / timed-out: not applied (unless the  FR-9, FR-13, FR-16
 *                                         user keeps it anyway), diagnosed via 0010
 *
 * UI-agnostic core (Constitution P2): the boot is reached only through `TestBootRunner`, JDKs only
 * through `GameLauncher.discoverJdks`, settings only through `TestBootSettingsStore`, the instance
 * only through `InstanceFs` (read-only here). Nothing in this module writes the user's instance.
 */
import { createHash } from 'node:crypto';

import type { LaunchProfile } from '../build/types.ts';
import type { PreflightReport } from '../conflicts/index.ts';
import { runDiagnosis } from '../crash-diagnosis/index.ts';
import type { DiagnosisReport } from '../crash-diagnosis/types.ts';
import type { PackState } from '../domain/index.ts';
import { selectJdk } from '../launch/resolve.ts';
import type {
  FileChange,
  GameLauncher,
  InstanceFs,
  Logger,
  NotAvailableReason,
  TestBootRun,
  TestBootRunner,
  TestBootSettingsStore,
} from '../ports/index.ts';
import {
  FATAL_PATTERNS,
  changedJars,
  defaultTimeLimitSec,
  excludedIds,
  findExclusions,
  hasCrashSigns,
  isModJar,
  jarForModId,
  jarsAfter,
  needsTestBoot,
  notCheckedFor,
  parseMissingRequirements,
} from './rules.ts';
import type { ConflictVerdict, ExcludedMod, TestBootRecord, TestBootResult } from './types.ts';

/** Loaders with a proven test boot (spec 0029 Q2). */
export const PROVEN_LOADERS: readonly string[] = ['fabric'];
/** Disk kept free beyond the downloads: the test area copy, its world and logs (FR-12). */
const DISK_HEADROOM_BYTES = 2 * 1024 ** 3;
/** How many times a boot is repeated after leaving out a mod that needs an untestable one. */
const MAX_DEPENDENT_RETRIES = 3;

export interface TestBootGateInput {
  /** The user's game folder (read-only). */
  readonly gameDir: string;
  /** The request's changes, game-folder relative. Empty for an on-demand test (FR-17). */
  readonly changes: readonly FileChange[];
  /** The pack's launch settings after the request: Java major, memory, loader, Minecraft (FR-4). */
  readonly profile: LaunchProfile;
  /** The pack state after the request, when known (names and slugs for messages and exclusions). */
  readonly state?: PackState;
  /** Test the current pack without a change (FR-17). */
  readonly onDemand?: boolean;
  /** Skip the test for this request (FR-17). */
  readonly skip?: boolean;
  /** Apply even after `failed` / `timed-out` (FR-13). */
  readonly keepAnyway?: boolean;
  /** Time limit for this boot, seconds; else the user's setting, else the size-based default (FR-9). */
  readonly timeLimitSec?: number;
  /** Suspected conflicts from pre-flight, to confirm or report not reproduced (FR-16). */
  readonly preflight?: PreflightReport;
}

export interface TestBootGateDeps {
  readonly runner: TestBootRunner;
  readonly launcher: Pick<GameLauncher, 'discoverJdks'>;
  readonly settings: TestBootSettingsStore;
  readonly instanceFs: InstanceFs;
  readonly logger?: Logger;
  readonly onProgress?: (message: string) => void;
  readonly signal?: AbortSignal;
}

/** "45 s" under two minutes, "5 min" above: a sub-minute limit never reads "0 min". */
export function limitText(seconds: number): string {
  return seconds < 120 ? `${Math.round(seconds)} s` : `${Math.round(seconds / 60)} min`;
}

/** A stable per-instance key: one boot at a time and evidence kept per key (FR-10, FR-11). */
export function instanceKeyFor(gameDir: string): string {
  const normalized = gameDir.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
  return createHash('sha256').update(normalized).digest('hex').slice(0, 16);
}

const NOT_AVAILABLE_TEXT: Readonly<Record<NotAvailableReason, string>> = {
  loader: 'test boot is proven for Fabric only',
  platform: 'test boot is not available on this operating system yet',
  'no-helper-build': "the test helper has no build for this Minecraft version yet",
  'no-java': 'the Java version this pack needs was not found',
  'low-memory': 'there is not enough free memory for this pack right now',
  'low-disk': 'there is not enough free disk space for a test boot',
  'verification-failed': 'a downloaded file did not match its expected checksum, so it was deleted',
  'no-consent': 'test boots are off until you turn them on (`mpa testboot --consent`)',
  'download-failed': 'the files a test boot needs could not be downloaded',
  'setup-failed': 'the test copy of your pack could not be set up',
};

function base(outcome: TestBootResult['outcome'], apply: boolean, message: string): TestBootResult {
  return { outcome, apply, message, excluded: [], notChecked: [], conflicts: [] };
}

function notAvailable(reason: NotAvailableReason, detail?: string): TestBootResult {
  const text = NOT_AVAILABLE_TEXT[reason];
  return {
    ...base('not-available', true, `Not tested: ${text}.${detail ? ` (${detail})` : ''}`),
    notAvailableReason: reason,
  };
}

/** Read `0007` suspected conflicts against what the boot showed (FR-16). */
function conflictVerdicts(
  preflight: PreflightReport | undefined,
  passed: boolean,
  diagnosis: DiagnosisReport | undefined,
  loadedNames: ReadonlySet<string>,
): ConflictVerdict[] {
  if (!preflight) return [];
  const out: ConflictVerdict[] = [];
  const blamed = new Set((diagnosis?.findings ?? []).flatMap((f) => f.mods.map((m) => m.toLowerCase())));
  for (const c of preflight.conflicts) {
    if (c.certainty !== 'suspected' || c.mods.length === 0) continue;
    const mods = c.mods.map((m) => m.toLowerCase());
    if (!passed && mods.some((m) => blamed.has(m))) out.push({ mods: c.mods, verdict: 'confirmed' });
    // "Not reproduced" only when every suspect was actually loaded (never when one was left out).
    else if (passed && mods.every((m) => loadedNames.has(m))) out.push({ mods: c.mods, verdict: 'not-reproduced' });
  }
  return out;
}

/** The record stored with the request's history entry (FR-14); `undefined` when nothing to record. */
export function testBootRecordOf(result: TestBootResult): TestBootRecord | undefined {
  if (!result.apply) return undefined;
  switch (result.outcome) {
    case 'passed':
    case 'partial':
    case 'untestable':
    case 'not-available':
    case 'skipped':
    case 'failed':
    case 'timed-out':
      return {
        outcome: result.outcome,
        ...(result.keptDespiteFailure ? { keptDespiteFailure: true } : {}),
        ...(result.durationMs !== undefined ? { durationMs: result.durationMs } : {}),
        ...(result.excluded.length > 0 ? { excluded: result.excluded.map((e) => e.name) } : {}),
      };
    default:
      return undefined;
  }
}

/** Run the gate for one request (spec 0029). Never writes the user's instance. */
export async function runTestBootGate(input: TestBootGateInput, deps: TestBootGateDeps): Promise<TestBootResult> {
  const log = deps.logger?.child({ module: 'testboot' });
  const { profile } = input;

  if (input.skip) return base('skipped', true, 'Not tested (skipped).');
  if (!input.onDemand && !needsTestBoot(input.changes)) {
    return base('not-needed', true, 'No test needed: this change does not alter what the game loads.');
  }
  if (!PROVEN_LOADERS.includes(profile.loader.family)) return notAvailable('loader');

  const settings = await deps.settings.read();
  if (!settings.consent) return notAvailable('no-consent');

  const game = {
    minecraftVersion: profile.minecraftVersion,
    loader: { family: profile.loader.family, version: profile.loader.version },
  };
  const availability = await deps.runner.availability(game);
  if (!availability.ok) return notAvailable(availability.reason, availability.detail);

  const xmxBytes = profile.memory.xmxMb * 1024 * 1024;
  if (availability.freeMemoryBytes < xmxBytes) {
    return notAvailable(
      'low-memory',
      `${Math.round(availability.freeMemoryBytes / 1024 ** 2)} MB free, the pack uses ${profile.memory.xmxMb} MB`,
    );
  }
  if (availability.freeDiskBytes < availability.downloadBytes + DISK_HEADROOM_BYTES) {
    return notAvailable('low-disk', `${(availability.freeDiskBytes / 1024 ** 3).toFixed(1)} GB free`);
  }

  const jdk = selectJdk(await deps.launcher.discoverJdks(), profile.java.majorVersion);
  if (!jdk) return notAvailable('no-java', `needs Java ${profile.java.majorVersion}`);

  // What the game folder will hold after the request (FR-3), and what must be left out (FR-15).
  const current = (await deps.instanceFs.listFiles?.(input.gameDir, 'mods')) ?? [];
  const jars = jarsAfter(current, input.changes);
  const excluded: ExcludedMod[] = findExclusions(jars, input.state);
  const changed = changedJars(input.changes);
  const onlyJarsChanged = input.changes.every((c) => isModJar(c.relPath));
  const excludedSet = (): Set<string> => new Set(excluded.map((e) => e.relPath.toLowerCase()));
  if (
    !input.onDemand &&
    changed.length > 0 &&
    onlyJarsChanged &&
    changed.every((j) => excludedSet().has(j.toLowerCase()))
  ) {
    return {
      ...base('untestable', true, `This change could not be tested: ${excluded.map((e) => `${e.name} ${e.reason}`).join('; ')}.`),
      excluded,
      totalMods: jars.length,
      testedMods: 0,
    };
  }

  const prepared = await deps.runner.prepare(game, deps.onProgress, jdk.javaPath);
  if (!prepared.ok) return notAvailable(prepared.reason, prepared.detail);

  const timeLimitSec = input.timeLimitSec ?? settings.timeLimitSec ?? defaultTimeLimitSec(jars.length);
  const instanceKey = instanceKeyFor(input.gameDir);
  // The files the request touches, as they are now; re-checked before it may be applied (AC-19).
  const touchedBefore = await touchedState(deps.instanceFs, input.gameDir, input.changes);
  const extraIds = new Set<string>();
  let run: TestBootRun | undefined;

  for (let attempt = 0; attempt <= MAX_DEPENDENT_RETRIES; attempt++) {
    deps.onProgress?.(
      `Testing your pack without a window (up to ${limitText(timeLimitSec)}, ${jars.length - excluded.length} of ${jars.length} mods)…`,
    );
    run = await deps.runner.run(
      {
        area: { gameDir: input.gameDir, changes: input.changes, exclude: excluded.map((e) => e.relPath) },
        game,
        javaPath: jdk.javaPath,
        jvmArgs: profile.memory.jvmArgs,
        timeLimitMs: timeLimitSec * 1000,
        fatalPatterns: FATAL_PATTERNS,
        instanceKey,
        reuseIdenticalPass: true,
      },
      deps.signal,
    );
    log?.info('boot finished', { attempt, kind: run.kind, exitCode: run.exitCode, worldEntered: run.worldEntered });

    // A mod that needs a left-out mod cannot load either: leave it out too and boot again (FR-15).
    const failedEarly = run.kind === 'fatal-line' || (run.kind === 'exited' && run.exitCode !== 0);
    if (!failedEarly) break;
    const ids = new Set([...excludedIds(excluded, input.state), ...extraIds]);
    const dependents = parseMissingRequirements(run.logText).filter((m) => ids.has(m.missingId));
    if (dependents.length === 0) break;
    let added = false;
    for (const d of dependents) {
      const jar = jarForModId(d.requirerId, jars, input.state);
      if (!jar || excludedSet().has(jar.toLowerCase())) continue;
      const missing = excluded.find((e) => ids.has(e.name.toLowerCase()))?.name ?? d.missingId;
      excluded.push({
        relPath: jar,
        name: d.requirerName,
        reason: `needs ${missing}, which can't be tested without a window`,
        evidence: `boot log: ${d.line}`,
      });
      extraIds.add(d.requirerId);
      added = true;
    }
    if (!added) break;
    // Every changed mod left out now? Then the change itself cannot be tested.
    if (!input.onDemand && changed.length > 0 && onlyJarsChanged && changed.every((j) => excludedSet().has(j.toLowerCase()))) {
      return {
        ...base('untestable', true, `This change could not be tested: ${excluded.map((e) => `${e.name} ${e.reason}`).join('; ')}.`),
        excluded,
        totalMods: jars.length,
        testedMods: 0,
      };
    }
  }

  const result = interpret(run!, input, excluded, jars, timeLimitSec);
  if (!result.apply || input.changes.length === 0) return result;
  const touchedAfter = await touchedState(deps.instanceFs, input.gameDir, input.changes);
  const edited = [...touchedBefore.keys()].filter((p) => touchedBefore.get(p) !== touchedAfter.get(p));
  if (edited.length === 0) return result;
  return {
    ...result,
    outcome: 'instance-changed',
    apply: false,
    message:
      `Not applied: ${edited.length === 1 ? `${edited[0]} was` : `${edited.length} files this change touches were`} ` +
      'changed while the test ran, so the tested result no longer matches. Nothing was changed; run it again.',
  };
}

/**
 * sha256 (or absent) of every file a request writes, deletes or replaces. Logs, saves and other files
 * the request does not touch are not included, so they never block it (AC-19).
 */
async function touchedState(
  instanceFs: InstanceFs,
  gameDir: string,
  changes: readonly FileChange[],
): Promise<Map<string, string | null>> {
  const state = new Map<string, string | null>();
  if (!instanceFs.hashFile) return state;
  for (const c of changes) {
    if (c.kind === 'remove-dir' || state.has(c.relPath)) continue;
    state.set(c.relPath, await instanceFs.hashFile(gameDir, c.relPath));
  }
  return state;
}

function interpret(
  run: TestBootRun,
  input: TestBootGateInput,
  excluded: readonly ExcludedMod[],
  jars: readonly string[],
  timeLimitSec: number,
): TestBootResult {
  const expert = {
    durationMs: run.durationMs,
    excluded,
    notChecked: notCheckedFor(input.changes),
    totalMods: jars.length,
    testedMods: jars.length - excluded.length,
    ...(run.evidenceDir ? { evidenceDir: run.evidenceDir } : {}),
    ...(run.command ? { command: run.command } : {}),
    ...(run.reused ? { reused: true } : {}),
  };
  const seconds = Math.round(run.durationMs / 1000);
  const excludedNames = new Set(excluded.map((e) => e.relPath.toLowerCase()));
  const loadedNames = new Set(
    jars
      .filter((j) => !excludedNames.has(j.toLowerCase()))
      .flatMap((j) => {
        const file = j.slice(j.lastIndexOf('/') + 1).toLowerCase();
        const mod = input.state?.mods.find((m) => m.fileName.toLowerCase() === file);
        return mod ? [mod.slug.toLowerCase(), mod.name.toLowerCase()] : [];
      }),
  );

  if (run.kind === 'busy') {
    return { ...base('busy', false, 'Another test boot of this pack is running; nothing was changed. Try again when it finishes.'), ...expert };
  }
  if (run.kind === 'cancelled') {
    return { ...base('cancelled', false, 'Test cancelled; nothing was changed.'), ...expert };
  }
  if (run.kind === 'setup-failed') {
    return { ...notAvailable('setup-failed', run.detail), ...expert };
  }

  if (run.kind === 'exited' && run.exitCode === 0 && run.worldEntered) {
    const conflicts = conflictVerdicts(input.preflight, true, undefined, loadedNames);
    const when = run.reused ? 'already started a world with these exact files' : `started a world in ${seconds} s`;
    if (excluded.length > 0) {
      const left = excluded.map((e) => e.name).join(' and ');
      return {
        ...base(
          'partial',
          true,
          `Partly tested: your pack ${when}. Tested ${jars.length - excluded.length} of ${jars.length} mods; ${left} can't be tested without a window.`,
        ),
        ...expert,
        conflicts,
      };
    }
    return { ...base('passed', true, `Tested: your pack ${when}.`), ...expert, conflicts };
  }

  const timedOut = run.kind === 'timed-out';
  const diagnosis =
    !timedOut || hasCrashSigns(run.logText, run.crashReportText)
      ? runDiagnosis({
          ...(run.crashReportText ? { crashReportText: run.crashReportText } : {}),
          logText: run.logText,
          context: {
            minecraftVersion: input.profile.minecraftVersion,
            loader: input.profile.loader.family,
            suggestedXmxMb: input.profile.memory.xmxMb,
            ...(input.preflight ? { preflight: input.preflight } : {}),
          },
        })
      : undefined;
  const conflicts = conflictVerdicts(input.preflight, false, diagnosis, loadedNames);
  // An on-demand test has no change to keep or refuse: it only reports on the pack as it is (FR-17).
  const onDemand = input.onDemand === true && input.changes.length === 0;
  const keep = input.keepAnyway === true && !onDemand;
  const kept = onDemand ? '' : keep ? ' Kept anyway, as you asked.' : ' Nothing was changed.';
  const limit = limitText(timeLimitSec);

  if (timedOut) {
    const text = onDemand
      ? `Your pack did not reach a world within ${limit}.`
      : `Not kept: the test did not finish within ${limit}.${kept}`;
    return {
      ...base('timed-out', keep, text),
      ...(onDemand ? { onDemand: true } : {}),
      ...expert,
      ...(diagnosis ? { diagnosis } : {}),
      conflicts,
      ...(keep ? { keptDespiteFailure: true } : {}),
    };
  }

  const reason =
    run.kind === 'exited' && run.exitCode === 0
      ? 'the game closed before entering a world'
      : diagnosis && diagnosis.findings[0]
        ? diagnosis.findings[0].explanation
        : `the game stopped with an error${run.exitCode !== null ? ` (exit code ${run.exitCode})` : ''}`;
  return {
    ...base('failed', keep, onDemand ? `Your pack does not start: ${reason}` : `This change would stop your pack from starting: ${reason}${kept}`),
    ...(onDemand ? { onDemand: true } : {}),
    ...expert,
    ...(diagnosis ? { diagnosis } : {}),
    conflicts,
    ...(keep ? { keptDespiteFailure: true } : {}),
  };
}
