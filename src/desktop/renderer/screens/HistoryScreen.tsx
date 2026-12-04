/**
 * History & undo screen (spec 0028 FR-9) — every change the assistant made to the pack, newest
 * first, and a way back from any of them.
 *
 * Same preview → confirm model as every write screen: "Preview undo" computes exactly which files
 * would be put back or removed and writes nothing; the undo itself goes through `ConfirmWrite`.
 * When files were edited after the change, overwriting those edits is the separate, explicit
 * decision `ConfirmWrite` already models (the edits are still backed up first).
 */
import { useState } from 'react';
import { type CapabilityResult, type ChangeHistory, type UndoRunDetail, describeChange } from '../../shared/ipc-contract.ts';
import { ConfirmWrite } from '../components/ConfirmWrite.tsx';
import { LogStream } from '../components/LogStream.tsx';
import { Outcome } from '../components/Outcome.tsx';
import { useWorkflow } from '../workflow.ts';

export interface HistoryScreenProps {
  readonly expert: boolean;
}

function when(iso: string): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? iso : date.toLocaleString();
}

const ACTION_LABEL = { restore: 'put back', remove: 'remove', unchanged: 'already as before' } as const;

export function HistoryScreen({ expert }: HistoryScreenProps): JSX.Element {
  const workflow = useWorkflow();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [history, setHistory] = useState<ChangeHistory | null>(null);
  const [undo, setUndo] = useState<CapabilityResult<UndoRunDetail> | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [force, setForce] = useState(false);

  const instancePath = workflow.instancePath;
  const hasInstance = instancePath.trim().length > 0;
  const plan = undo?.data?.plan;
  const result = undo?.data?.result;
  const drifted = (plan?.drift.length ?? 0) > 0;
  const canUndo = plan !== undefined && plan.entry !== undefined && (plan.refusal === undefined || drifted);

  const guard = async (work: () => Promise<void>): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      await work();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  };

  const load = (): Promise<void> =>
    guard(async () => {
      const outcome = await window.mpa.history({ instancePath });
      setHistory(outcome.data ?? null);
    });

  const preview = (id: string): Promise<void> =>
    guard(async () => {
      setForce(false);
      setConfirming(false);
      setUndo(await window.mpa.undo({ instancePath, id }));
    });

  const apply = (): Promise<void> =>
    guard(async () => {
      const id = plan?.entry?.id;
      const outcome = await window.mpa.undo({ instancePath, apply: true, ...(id ? { id } : {}), ...(drifted ? { force } : {}) });
      setUndo(outcome);
      setConfirming(false);
      setHistory((await window.mpa.history({ instancePath })).data ?? null);
    });

  const restoreCount = plan?.steps.filter((s) => s.action === 'restore').length ?? 0;
  const removeCount = plan?.steps.filter((s) => s.action === 'remove').length ?? 0;

  return (
    <div className="screen">
      <header className="screen-head">
        <h1>History &amp; undo</h1>
        <p className="muted">
          Every change the assistant makes to your pack is recorded here. Any of them can be undone:
          the files go back exactly as they were. You see the list of files first, and nothing
          changes until you confirm.
        </p>
      </header>

      <section className="form-grid">
        <label className="span-2">
          Instance folder
          <input
            value={instancePath}
            onChange={(e) => workflow.set({ instancePath: e.target.value })}
            placeholder="C:\Users\you\AppData\Roaming\.minecraft"
          />
        </label>
      </section>

      <div className="actions">
        <button className="btn" disabled={!hasInstance || busy} onClick={() => void load()}>
          {busy && history === null ? 'Reading…' : 'Show history'}
        </button>
      </div>
      {!hasInstance && <p className="hint">Enter the instance folder to continue.</p>}

      {history && (
        <section className="report">
          <h2>
            {history.items.length === 0
              ? 'No changes recorded yet'
              : `${history.items.length} change${history.items.length === 1 ? '' : 's'}, newest first`}
          </h2>
          <ul className="list">
            {history.items.map((item) =>
              item.kind === 'change' ? (
                <li key={item.id}>
                  <span
                    className={`tag ${item.entry.status === 'applying' ? 'tag-warn' : item.undoneBy !== undefined ? 'tag-muted' : ''}`}
                  >
                    {item.entry.status === 'applying' ? 'interrupted' : item.undoneBy !== undefined ? 'undone' : 'change'}
                  </span>
                  <strong>{describeChange(item.entry, history)}</strong>{' '}
                  <span className="muted">
                    · {when(item.entry.createdAt)} · {item.entry.files.length} file(s)
                  </span>{' '}
                  <button
                    className="btn-link"
                    style={{ marginLeft: '0.75rem' }}
                    disabled={busy || !item.undoable}
                    onClick={() => void preview(item.id)}
                  >
                    Preview undo
                  </button>
                  {!item.undoable && <div className="muted">{item.reason}</div>}
                  {expert && <div className="muted small-note">{item.id}</div>}
                </li>
              ) : item.kind === 'legacy' ? (
                <li key={item.id}>
                  <span className="tag tag-muted">old backup</span>
                  <span className="muted">
                    {item.fileCount} file(s) from before history existed — restore by hand from {item.path}
                  </span>
                </li>
              ) : (
                <li key={item.id}>
                  <span className="tag tag-err">unreadable</span>
                  <span className="muted">{item.reason}</span>
                </li>
              ),
            )}
          </ul>
        </section>
      )}

      {plan?.entry && result === undefined && (
        <section className="report">
          <h2>
            Undo “{plan.entry.label}”: put back {restoreCount}, remove {removeCount}
          </h2>
          <ul className="list">
            {plan.steps.map((step) => (
              <li key={step.relPath}>
                <span className={`tag ${step.action === 'unchanged' ? 'tag-muted' : ''}`}>
                  {ACTION_LABEL[step.action]}
                </span>
                <code>{step.relPath}</code>
                {step.drifted && <span className="tag tag-warn">edited since</span>}
              </li>
            ))}
          </ul>
          <div className="actions">
            <button className="btn ghost" disabled={busy || !canUndo} onClick={() => setConfirming(true)}>
              Undo this change…
            </button>
          </div>
        </section>
      )}

      {plan?.refusal !== undefined && !drifted && result === undefined && (
        <Outcome tone="warn" headline="This change cannot be undone right now." detail={plan.refusal} />
      )}
      {drifted && result === undefined && (
        <Outcome
          tone="warn"
          headline={`${plan?.drift.length ?? 0} file(s) were changed after this change was made.`}
          detail="Undoing it would replace those edits. They are backed up first, and the undo itself can be undone."
        />
      )}

      {confirming && plan?.entry && (
        <ConfirmWrite
          title={`Undo “${plan.entry.label}”?`}
          summary={`${restoreCount} file(s) put back and ${removeCount} removed in ${plan.instanceDir}.`}
          destructive={drifted}
          force={force}
          onForceChange={setForce}
          onConfirm={() => void apply()}
          onCancel={() => setConfirming(false)}
          busy={busy}
        />
      )}

      {result?.applied === true && (
        <Outcome
          tone="ok"
          headline="Undone. The files are back as they were."
          detail={`This undo is recorded too (${result.changeId ?? 'new entry'}), so you can undo it from the list above.`}
        />
      )}
      {result !== undefined && !result.applied && (
        <Outcome tone="warn" headline="Nothing was changed." detail={result.reason} />
      )}
      {error !== null && <Outcome tone="err" headline="The history could not be read." detail={<code>{error}</code>} />}

      {expert && undo && (
        <>
          <h2 className="muted small">Full report</h2>
          <pre className="plan">{undo.output}</pre>
        </>
      )}

      <h2 className="muted small">Live output</h2>
      <LogStream />
    </div>
  );
}
