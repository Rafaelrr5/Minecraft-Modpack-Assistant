/**
 * The `history` and `undo` commands (spec 0028) — list a pack's recorded changes and undo one.
 *
 * A **thin adapter** (Constitution P2): planning, hash checks and the guarded apply live in
 * `core/history` and the `InstanceFs` seam. Undo is a preview by default; it writes only with
 * `--apply`, and files edited since the change additionally need `--force` (FR-5).
 */
import {
  type ChangeHistory,
  type InstanceFs,
  type UndoPlan,
  type UndoResult,
  applyUndo,
  listHistory,
  planUndo,
  renderHistory,
  renderUndoPlan,
  renderUndoResult,
} from '../../core/index.ts';
import { GuardedInstanceFs } from '../../integration/instance-fs/index.ts';

export interface HistoryOptions {
  readonly instancePath: string;
  readonly json?: boolean;
}

export interface UndoOptions {
  readonly instancePath: string;
  /** The change to undo; defaults to the newest one. */
  readonly id?: string;
  /** Write the undo (default false = preview). */
  readonly apply?: boolean;
  /** Undo even though files changed since the change (their current versions are backed up). */
  readonly force?: boolean;
  readonly json?: boolean;
}

/** The structured outcome behind the rendered text, for the desktop app (spec 0022 FR-2/FR-4). */
export interface UndoRunDetail {
  readonly plan: UndoPlan;
  /** Present only when the apply step ran. */
  readonly result?: UndoResult;
}

function toJson(value: unknown): string {
  return `${JSON.stringify(value, null, 2)}\n`;
}

/** List the history. Read-only. */
export async function runHistory(
  options: HistoryOptions,
  instanceFs: InstanceFs,
  write: (text: string) => void,
  onDetail?: (history: ChangeHistory) => void,
): Promise<number> {
  const history = await listHistory(instanceFs, options.instancePath);
  onDetail?.(history);
  write(options.json === true ? toJson(history) : renderHistory(history));
  return 0;
}

/** Preview → (optionally) apply an undo. Returns an exit code (1 = refused or not applied). */
export async function runUndo(
  options: UndoOptions,
  instanceFs: InstanceFs,
  write: (text: string) => void,
  onDetail?: (detail: UndoRunDetail) => void,
): Promise<number> {
  const plan = await planUndo(instanceFs, options.instancePath, {
    ...(options.id !== undefined ? { id: options.id } : {}),
    force: options.force === true,
  });

  if (options.apply !== true) {
    onDetail?.({ plan });
    if (options.json === true) write(toJson({ plan: { ...plan, changePlan: undefined } }));
    else {
      write(renderUndoPlan(plan));
      if (plan.refusal === undefined) write('Preview only — nothing changed. Re-run with --apply to undo.\n');
    }
    return plan.refusal === undefined ? 0 : 1;
  }

  const result = await applyUndo(instanceFs, plan, { confirm: true });
  onDetail?.({ plan, result });
  if (options.json === true) write(toJson({ plan: { ...plan, changePlan: undefined }, result }));
  else write(renderUndoPlan(plan) + (plan.refusal === undefined ? renderUndoResult(result) : ''));
  return result.applied ? 0 : 1;
}

export async function runHistoryCli(options: HistoryOptions): Promise<number> {
  return runHistory(options, new GuardedInstanceFs(), (text) => process.stdout.write(text));
}

export async function runUndoCli(options: UndoOptions): Promise<number> {
  return runUndo(options, new GuardedInstanceFs(), (text) => process.stdout.write(text));
}
