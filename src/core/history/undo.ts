/**
 * `planUndo` / `applyUndo` (spec 0028 FR-3…FR-7, FR-10) — turn one history entry back into an
 * ordinary guarded `ChangePlan`: restore each overwritten or deleted file from its backup copy,
 * remove each file the change created, remove the folders it created once empty. Deterministic;
 * every restore is hash-checked; nothing is written without confirmation, and the undo is itself
 * recorded (so it can be undone again — FR-6).
 */
import {
  HISTORY_DIR,
  type ChangeEntry,
  type FileChange,
  type FileState,
  type InstanceFs,
} from '../ports/instance-fs.ts';
import { listHistory, requireHistoryFs } from './history.ts';
import type { UndoFileStep, UndoPlan, UndoResult } from './types.ts';

export interface PlanUndoOptions {
  /** The entry to undo; defaults to the newest recorded change. */
  readonly id?: string;
  /** Proceed even when files changed since the entry (FR-5). Current versions are backed up first. */
  readonly force?: boolean;
}

function refused(instanceFs: InstanceFs, instanceDir: string, refusal: string, entry?: ChangeEntry): UndoPlan {
  return {
    instanceDir,
    ...(entry ? { entry } : {}),
    steps: [],
    foldersToRemove: [],
    leftoverTempFiles: [],
    drift: [],
    refusal,
    forced: false,
    changePlan: instanceFs.plan(instanceDir, []),
  };
}

function matches(current: string | null | undefined, state: FileState): boolean {
  if (current === undefined) return false; // unreadable (e.g. a folder now sits there)
  return state.present ? current === state.sha256 : current === null;
}

export async function planUndo(
  instanceFs: InstanceFs,
  instanceDir: string,
  options: PlanUndoOptions = {},
): Promise<UndoPlan> {
  const fs = requireHistoryFs(instanceFs);
  const history = await listHistory(fs, instanceDir);

  const item =
    options.id !== undefined
      ? history.items.find((i) => i.id === options.id)
      : history.items.find((i) => i.kind === 'change');
  if (!item) {
    return refused(
      fs,
      instanceDir,
      options.id !== undefined ? `No change with id ${options.id} in this pack's history.` : 'Nothing to undo: this pack has no recorded changes.',
    );
  }
  if (item.kind === 'legacy') {
    return refused(
      fs,
      instanceDir,
      `${item.id} is a backup from before change history existed: it has no record of what changed, ` +
        `so it cannot be undone automatically. Its copies are in ${item.path}.`,
    );
  }
  if (item.kind === 'unreadable') {
    return refused(fs, instanceDir, `The record of change ${item.id} cannot be read (${item.reason}).`);
  }

  const { entry } = item;
  const steps: UndoFileStep[] = [];
  const changes: FileChange[] = [];
  const drift: string[] = [];
  const leftoverTempFiles: string[] = [];

  for (const record of entry.files) {
    const backupRel = `${HISTORY_DIR}/${entry.id}/${record.relPath}`;
    if (record.before.present) {
      const copy = await fs.hashFile(instanceDir, backupRel);
      if (copy !== record.before.sha256) {
        return refused(
          fs,
          instanceDir,
          `The backup copy of ${record.relPath} is ${copy === null ? 'missing' : 'not the original any more'}, ` +
            'so this change cannot be undone exactly. Nothing was written.',
          entry,
        );
      }
    }

    let current: string | null | undefined;
    try {
      current = await fs.hashFile(instanceDir, record.relPath);
    } catch {
      current = undefined;
    }
    // Replaces are atomic, so an interrupted change leaves each file fully before or fully after.
    const clean = matches(current, record.after) || (entry.status === 'applying' && matches(current, record.before));
    if (!clean) drift.push(record.relPath);

    if (record.before.present) {
      const already = current === record.before.sha256;
      steps.push({ relPath: record.relPath, action: already ? 'unchanged' : 'restore', drifted: !clean });
      if (!already) {
        changes.push({ kind: 'copy', relPath: record.relPath, fromRelPath: backupRel, sha256: record.before.sha256 });
      }
    } else {
      const gone = current === null;
      steps.push({ relPath: record.relPath, action: gone ? 'unchanged' : 'remove', drifted: !clean });
      if (!gone) changes.push({ kind: 'delete', relPath: record.relPath });
    }

    if (entry.status === 'applying') {
      const tmp = `${record.relPath}.${entry.id}.mpa-tmp`;
      if ((await fs.hashFile(instanceDir, tmp).catch(() => null)) !== null) {
        leftoverTempFiles.push(tmp);
        changes.push({ kind: 'delete', relPath: tmp });
      }
    }
  }

  // A recorded folder can share its path with a file of the same change (an interrupted plan that
  // wrote `x` and then needed a folder `x/`); the file step already covers that path.
  const filePaths = new Set(entry.files.map((f) => f.relPath.toLowerCase()));
  for (const dir of entry.createdDirs) {
    if (!filePaths.has(dir.toLowerCase())) changes.push({ kind: 'remove-dir', relPath: dir });
  }

  const forced = drift.length > 0 && options.force === true;
  let refusal: string | undefined;
  if (drift.length > 0 && !forced) {
    refusal =
      `${drift.length} file(s) changed after this change was made: ${drift.join(', ')}. ` +
      'Undo would throw those edits away, so it stopped. Re-run with --force to undo anyway ' +
      '(your current versions are backed up first, so that undo can itself be undone).';
  } else if (!steps.some((s) => s.action !== 'unchanged') && leftoverTempFiles.length === 0) {
    refusal = 'Nothing to undo: every file is already as it was before this change.';
  }

  return {
    instanceDir,
    entry,
    steps,
    foldersToRemove: [...entry.createdDirs],
    leftoverTempFiles,
    drift,
    ...(refusal !== undefined ? { refusal } : {}),
    forced,
    changePlan: fs.plan(instanceDir, refusal !== undefined ? [] : changes),
  };
}

/** Apply a previewed undo through the guarded seam; refuses without confirmation (Constitution P4). */
export async function applyUndo(
  instanceFs: InstanceFs,
  plan: UndoPlan,
  options: { readonly confirm: boolean },
): Promise<UndoResult> {
  if (plan.refusal !== undefined || plan.entry === undefined) {
    return { applied: false, reason: plan.refusal ?? 'Nothing to undo.' };
  }
  if (options.confirm !== true) {
    return { applied: false, reason: 'Preview only: nothing was changed. Re-run with --apply to undo.' };
  }
  const result = await instanceFs.apply(plan.changePlan, { confirm: true, label: `undo ${plan.entry.id}` });
  return {
    applied: result.applied,
    ...(result.changeId !== undefined ? { changeId: result.changeId } : {}),
    ...(result.backupPath !== undefined ? { backupPath: result.backupPath } : {}),
    ...(result.reason !== undefined ? { reason: result.reason } : {}),
  };
}
