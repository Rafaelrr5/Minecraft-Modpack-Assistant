/**
 * Human-readable history and undo text (spec 0028) — dual-audience (Constitution P8): a plain line
 * first, then the expert detail (ids, per-file action, drift). Pure string building.
 */
import type { ChangeEntry } from '../ports/instance-fs.ts';
import type { ChangeHistory, UndoPlan, UndoResult } from './types.ts';

function when(iso: string): string {
  return iso.replace('T', ' ').replace(/\.\d+Z$/, ' UTC').replace(/Z$/, ' UTC');
}

/**
 * A change's label for people: an undo reads "undo of “install”" instead of the raw
 * `undo <id>` the record stores (which stays the machine-readable link).
 */
export function describeChange(entry: ChangeEntry, history: ChangeHistory): string {
  const match = /^undo (.+)$/.exec(entry.label);
  if (!match) return entry.label;
  const target = history.items.find((i) => i.id === match[1]);
  return target?.kind === 'change' ? `undo of “${describeChange(target.entry, history)}”` : entry.label;
}

/** How a change was tested before it was kept (spec 0029 FR-14); older entries read "not tested". */
export function describeTest(entry: ChangeEntry): string {
  const t = entry.testBoot;
  if (!t) return 'not tested';
  if (t.keptDespiteFailure) return 'kept despite a failed test';
  switch (t.outcome) {
    case 'passed':
      return 'tested: started a world';
    case 'partial':
      return `partly tested${t.excluded && t.excluded.length > 0 ? ` (left out: ${t.excluded.join(', ')})` : ''}`;
    case 'skipped':
      return 'not tested (skipped)';
    default:
      return 'not tested';
  }
}

export function renderHistory(history: ChangeHistory): string {
  const lines = [`Change history for: ${history.instanceDir}`];
  if (history.items.length === 0) {
    lines.push('  No changes recorded yet. Every change the assistant makes from now on is listed here.');
    return `${lines.join('\n')}\n`;
  }
  for (const item of history.items) {
    if (item.kind === 'change') {
      const { entry } = item;
      const interrupted = entry.status === 'applying' ? ' — INTERRUPTED, undo recommended' : '';
      const state =
        item.undoneBy !== undefined
          ? `undone by ${item.undoneBy}`
          : item.undoable
            ? 'can be undone'
            : `cannot be undone (${item.reason ?? 'incomplete'})`;
      lines.push(
        `  ${item.id}  ${describeChange(entry, history).padEnd(12)}  ${when(entry.createdAt)}  ${entry.files.length} file(s), ${describeTest(entry)}, ${state}${interrupted}`,
      );
    } else if (item.kind === 'legacy') {
      lines.push(`  ${item.id}  (old backup, ${item.fileCount} file(s), no record — restore by hand from ${item.path})`);
    } else {
      lines.push(`  ${item.id}  (unreadable record: ${item.reason})`);
    }
  }
  lines.push('', 'Newest first. `mpa undo --instance <dir>` previews undoing the newest change.');
  return `${lines.join('\n')}\n`;
}

const MARK = { restore: '↺ put back', remove: '✖ remove  ', unchanged: '= as before' } as const;

export function renderUndoPlan(plan: UndoPlan): string {
  const lines: string[] = [];
  if (!plan.entry) {
    lines.push(`Undo: ${plan.refusal ?? 'nothing to undo.'}`);
    return `${lines.join('\n')}\n`;
  }
  const restore = plan.steps.filter((s) => s.action === 'restore').length;
  const remove = plan.steps.filter((s) => s.action === 'remove').length;
  lines.push(
    `Undo “${plan.entry.label}” from ${when(plan.entry.createdAt)} (${plan.entry.id})`,
    `  Puts back ${restore} file(s), removes ${remove} file(s) it added` +
      (plan.foldersToRemove.length > 0 ? `, and the ${plan.foldersToRemove.length} folder(s) it created once empty.` : '.'),
  );
  for (const step of plan.steps) {
    lines.push(`    ${MARK[step.action]}  ${step.relPath}${step.drifted ? '  ⚠ changed since' : ''}`);
  }
  for (const tmp of plan.leftoverTempFiles) lines.push(`    ✖ remove    ${tmp}  (left by the interruption)`);
  if (plan.forced) {
    lines.push(`  ⚠ --force: ${plan.drift.length} file(s) changed since; their current versions are backed up first.`);
  }
  if (plan.refusal !== undefined) lines.push(`  ✖ ${plan.refusal}`);
  return `${lines.join('\n')}\n`;
}

export function renderUndoResult(result: UndoResult): string {
  if (!result.applied) return `${result.reason ?? 'Nothing was changed.'}\n`;
  return (
    `Undone. This undo is itself recorded as ${result.changeId ?? 'a new change'}` +
    (result.backupPath ? ` (backup: ${result.backupPath})` : '') +
    ', so it can be undone too.\n'
  );
}
