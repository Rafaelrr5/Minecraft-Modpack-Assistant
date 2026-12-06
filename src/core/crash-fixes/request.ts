/**
 * Turn chosen crash fixes into one request (spec 0030 FR-10/FR-11/FR-15): the next pinned
 * `PackState`, the next launch settings, and every file change — pack description, launch settings
 * and jars together, as `build` + `install` would leave them. Jars are fetched and verified against
 * their pinned hashes here (spec 0018); one failure refuses the whole request. Nothing is written:
 * the caller runs the `0029` gate and then the guarded `InstanceFs` apply.
 */
import type { JavaMajor, PackState, PackStateMod } from '../domain/index.ts';
import type { FileChange, InstanceFs, JarTransport, PackFormat } from '../ports/index.ts';
import { LAUNCH_PROFILE_FILE, type LaunchProfile } from '../build/types.ts';
import { parseLaunchProfile, renderLaunchProfileJson } from '../build/launch-profile.ts';
import { planDownload } from '../install/install.ts';
import { MODS_DIR } from '../install/types.ts';
import type {
  CrashFixPlan,
  CrashFixProposal,
  CrashFixRequest,
  FixFileEffect,
  FixSelection,
  PackSnapshot,
  SelectedFixes,
} from './types.ts';

/** What a proposal touches, for the conflict check (FR-15). */
function touches(p: CrashFixProposal): string[] {
  return [...p.modChanges.map((c) => `mod:${c.slug}`), ...(p.launchChange ? [`launch:${p.launchChange.field}`] : [])];
}

function touchName(key: string): string {
  if (key === 'launch:java') return 'the Java setting';
  if (key === 'launch:memory') return 'the memory setting';
  return key.slice('mod:'.length);
}

/** Pick proposals by the user's selection: "all" leaves removals out (FR-6); numbers are exact. */
export function selectFixes(plan: CrashFixPlan, selection: FixSelection): SelectedFixes {
  let chosen: CrashFixProposal[];
  let skippedRemovals: CrashFixProposal[] = [];
  if (selection === 'all') {
    chosen = plan.proposals.filter((p) => !p.removesMod);
    skippedRemovals = plan.proposals.filter((p) => p.removesMod);
    if (chosen.length === 0) {
      return {
        chosen,
        skippedRemovals,
        error:
          skippedRemovals.length > 0
            ? `The only fixes remove a mod, which is never done as part of "all". Choose it by its number: ${skippedRemovals.map((p) => p.number).join(', ')}.`
            : 'There is no fix to apply.',
      };
    }
  } else {
    chosen = [];
    for (const n of [...new Set(selection)]) {
      const proposal = plan.proposals.find((p) => p.number === n);
      if (!proposal) {
        const range = plan.proposals.length > 0 ? `fixes are numbered 1 to ${plan.proposals.length}` : 'there are no fixes';
        return { chosen: [], skippedRemovals, error: `There is no fix number ${n} (${range}).` };
      }
      chosen.push(proposal);
    }
    if (chosen.length === 0) return { chosen, skippedRemovals, error: 'No fix was chosen.' };
  }
  const owner = new Map<string, number>();
  for (const p of chosen) {
    for (const key of touches(p)) {
      const other = owner.get(key);
      if (other !== undefined && other !== p.number) {
        return {
          chosen: [],
          skippedRemovals,
          error: `Fixes ${other} and ${p.number} both change ${touchName(key)}; choose one of them.`,
        };
      }
      owner.set(key, p.number);
    }
  }
  return { chosen, skippedRemovals };
}

/** The pack after the chosen mod changes (pure). */
export function nextPackState(state: PackState, proposals: readonly CrashFixProposal[]): PackState {
  let mods: PackStateMod[] = [...state.mods];
  for (const change of proposals.flatMap((p) => p.modChanges)) {
    if (change.action === 'remove') {
      mods = mods.filter((m) => m.slug !== change.slug);
    } else if (change.after) {
      const after = change.after;
      const at = mods.findIndex((m) => m.slug === change.slug);
      if (at >= 0) mods[at] = after;
      else mods.push(after);
    }
  }
  return { ...state, mods };
}

/** The launch settings after the chosen launch changes, re-parsed before use (P3). */
export function nextLaunchProfile(
  profile: LaunchProfile | null,
  proposals: readonly CrashFixProposal[],
  minecraft: string,
): LaunchProfile | null {
  if (!profile) return null;
  let next: LaunchProfile = profile;
  for (const p of proposals) {
    const change = p.launchChange;
    if (!change) continue;
    if (change.field === 'java') {
      next = {
        ...next,
        java: {
          majorVersion: change.to as JavaMajor,
          rationale: `Minecraft ${minecraft} requires Java ${change.to} (DOMAIN-KNOWLEDGE §2); set by a crash fix.`,
        },
      };
    } else {
      next = {
        ...next,
        memory: {
          xmxMb: change.to,
          jvmArgs: [...next.memory.jvmArgs.filter((a) => !/^-Xmx/i.test(a)), `-Xmx${change.to}m`],
          rationale: `${p.details ?? ''} Set by a crash fix.`.trim(),
        },
      };
    }
  }
  return next === profile ? profile : parseLaunchProfile(renderLaunchProfileJson(next));
}

/** Does `relPath` exist in the instance? Uses the cheapest probe the adapter offers; never writes. */
async function exists(fs: InstanceFs, dir: string, relPath: string): Promise<boolean> {
  if (fs.hashFile) return (await fs.hashFile(dir, relPath)) !== null;
  if (fs.readBytes) return (await fs.readBytes(dir, relPath)) !== null;
  return (await fs.readText(dir, relPath)) !== null;
}

export interface FixRequestContext {
  readonly instanceDir: string;
  readonly instanceFs: InstanceFs;
  readonly packFormat: PackFormat;
  /** Needed only when the pack's jars are installed in the folder (new jars are downloaded). */
  readonly transport?: JarTransport;
}

function refused(
  proposals: readonly CrashFixProposal[],
  label: string,
  pack: PackSnapshot,
  reason: string,
  extra: Partial<CrashFixRequest> = {},
): CrashFixRequest {
  return {
    proposals,
    label,
    next: pack.state,
    profile: pack.profile,
    changes: [],
    files: [],
    jarsInstalled: false,
    failures: [],
    ...extra,
    ok: false,
    reason,
  };
}

/** One history label for the request (FR-13): "Fix: a; b". */
export function fixLabel(proposals: readonly CrashFixProposal[]): string {
  return `Fix: ${proposals.map((p) => p.label.replace(/^Fix: /, '')).join('; ')}`;
}

/** Build the request for the chosen proposals. Reads the instance and downloads jars; writes nothing. */
export async function buildFixRequest(
  proposals: readonly CrashFixProposal[],
  pack: PackSnapshot,
  ctx: FixRequestContext,
): Promise<CrashFixRequest> {
  const label = fixLabel(proposals);
  if (proposals.length === 0) return refused(proposals, label, pack, 'No fix was chosen.');
  const { instanceDir: dir, instanceFs: fs } = ctx;
  const next = nextPackState(pack.state, proposals);
  let profile: LaunchProfile | null;
  try {
    profile = nextLaunchProfile(pack.profile, proposals, pack.state.minecraft.raw);
  } catch (error) {
    return refused(proposals, label, pack, `The new launch settings did not validate: ${error instanceof Error ? error.message : String(error)}`);
  }

  // 1. Pack description: write what differs from the folder, delete metafiles of removed mods.
  const changes: FileChange[] = [];
  let nextFiles;
  let currentFiles;
  try {
    nextFiles = ctx.packFormat.assemble(next);
    currentFiles = ctx.packFormat.assemble(pack.state);
  } catch (error) {
    return refused(proposals, label, pack, `The fixed pack description did not validate: ${error instanceof Error ? error.message : String(error)}`);
  }
  for (const file of nextFiles) {
    if ((await fs.readText(dir, file.relPath)) !== file.contents) {
      changes.push({ kind: 'write', relPath: file.relPath, contents: file.contents });
    }
  }
  const nextPaths = new Set(nextFiles.map((f) => f.relPath));
  for (const file of currentFiles) {
    if (!nextPaths.has(file.relPath) && (await exists(fs, dir, file.relPath))) {
      changes.push({ kind: 'delete', relPath: file.relPath });
    }
  }

  // 2. Launch settings.
  if (profile && profile !== pack.profile) {
    changes.push({ kind: 'write', relPath: LAUNCH_PROFILE_FILE, contents: renderLaunchProfileJson(profile) });
  }

  // 3. Jars: the old ones leave, the new ones are fetched and verified — only when this folder has the
  //    pack's jars installed (otherwise `install` downloads them later, as after `build`).
  const jarPath = (m: PackStateMod): string => `${MODS_DIR}/${m.fileName}`;
  let jarsInstalled = false;
  for (const m of pack.state.mods) {
    if (await exists(fs, dir, jarPath(m))) {
      jarsInstalled = true;
      break;
    }
  }
  const toFetch: PackStateMod[] = [];
  for (const p of proposals) {
    for (const change of p.modChanges) {
      const before = change.before;
      const leaves =
        before !== undefined &&
        (change.action === 'remove' ||
          (change.action === 'replace' && change.after?.fileName !== before.fileName) ||
          (change.action === 'set-side' && p.removeJarHere === true));
      if (before && leaves && (await exists(fs, dir, jarPath(before)))) {
        changes.push({ kind: 'delete', relPath: jarPath(before) });
      }
      if ((change.action === 'add' || change.action === 'replace') && change.after) toFetch.push(change.after);
    }
  }
  let failures: { fileName: string; reason: string }[] = [];
  if (jarsInstalled && toFetch.length > 0) {
    if (!ctx.transport) {
      return refused(proposals, label, pack, 'The new jars cannot be downloaded here, so nothing is changed.', { next, profile, jarsInstalled });
    }
    const jars = await planDownload({ ...next, mods: toFetch }, dir, ctx.transport, fs);
    failures = jars.entries
      .filter((e) => e.status === 'failed')
      .map((e) => ({ fileName: e.fileName, reason: e.reason ?? 'unknown' }));
    if (failures.length > 0) {
      return refused(
        proposals,
        label,
        pack,
        `${failures.map((f) => `${f.fileName} (${f.reason})`).join(', ')} could not be downloaded and checked, so nothing is changed.`,
        { next, profile, jarsInstalled, failures },
      );
    }
    changes.push(...jars.changePlan.changes);
  }

  if (changes.length === 0) return refused(proposals, label, pack, 'The pack already matches; nothing would change.', { next, profile, jarsInstalled });
  const files: FixFileEffect[] = changes.map((c) => ({ relPath: c.relPath, action: c.kind === 'delete' ? 'delete' : 'write' }));
  return { proposals, label, next, profile, changes, files, jarsInstalled, failures, ok: true };
}
