/**
 * Machine fit screen (spec 0027) — "will this pack run on my PC?" and "what can be changed safely
 * so it runs better?".
 *
 * One plain verdict line first; the machine readout and the memory arithmetic are one click away
 * (P8). Tuning follows the same preview → confirm model as every write screen: "Check" computes the
 * plan and writes nothing; the change goes through `ConfirmWrite`. The graphics-card setting lives
 * outside the pack, so it is a separate, opt-in choice with its own undo (ADR 0012), and it is
 * reported as "set, not confirmed yet" until a game session shows the separate card was used.
 * Everything shown comes from the structured results, never from printed text.
 */
import { useState } from 'react';
import type {
  AfterSessionReport,
  CapabilityResult,
  FitRunDetail,
  TuneRunDetail,
  UndoGpuRunDetail,
} from '../../shared/ipc-contract.ts';
import { ConfirmWrite } from '../components/ConfirmWrite.tsx';
import { LogStream } from '../components/LogStream.tsx';
import { Outcome } from '../components/Outcome.tsx';
import { useWorkflow } from '../workflow.ts';

export interface FitScreenProps {
  readonly expert: boolean;
}

const gb = (mb: number | undefined): string => (mb === undefined ? '—' : `${(mb / 1024).toFixed(1)} GB`);

const VERDICT_TONE = { fits: 'ok', 'fits-if-apps-closed': 'warn', 'does-not-fit': 'err', unknown: 'warn' } as const;

export function FitScreen({ expert }: FitScreenProps): JSX.Element {
  const workflow = useWorkflow();
  const [javaPath, setJavaPath] = useState('');
  const [gpu, setGpu] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fit, setFit] = useState<CapabilityResult<FitRunDetail> | null>(null);
  const [tune, setTune] = useState<CapabilityResult<TuneRunDetail> | null>(null);
  const [session, setSession] = useState<AfterSessionReport | null>(null);
  const [undoGpu, setUndoGpu] = useState<UndoGpuRunDetail | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [force, setForce] = useState(false);

  const instancePath = workflow.instancePath;
  const hasInstance = instancePath.trim().length > 0;
  const java = javaPath.trim().length > 0 ? { javaPath: javaPath.trim() } : {};
  const report = fit?.data?.report;
  const plan = tune?.data?.plan;
  const applied = tune?.data?.instance !== undefined || tune?.data?.gpu !== undefined || tune?.data?.refusal !== undefined;
  const changeCount = (plan?.changes.length ?? 0) + (plan?.gpu ? 1 : 0);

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

  const check = (): Promise<void> =>
    guard(async () => {
      setConfirming(false);
      setUndoGpu(null);
      setSession(null);
      setFit(await window.mpa.fit({ instancePath, ...java }));
      setTune(await window.mpa.tune({ instancePath, ...java, gpu }));
    });

  const apply = (): Promise<void> =>
    guard(async () => {
      setTune(await window.mpa.tune({ instancePath, ...java, gpu, apply: true }));
      setConfirming(false);
      setFit(await window.mpa.fit({ instancePath, ...java }));
    });

  const readSession = (): Promise<void> =>
    guard(async () => {
      setSession((await window.mpa.fitAfterSession({ instancePath, ...java })).data ?? null);
    });

  const undoGraphics = (): Promise<void> =>
    guard(async () => {
      setUndoGpu((await window.mpa.tuneUndoGpu({ apply: true })).data ?? null);
    });

  return (
    <div className="screen">
      <header className="screen-head">
        <h1>Machine fit</h1>
        <p className="muted">
          Checks whether your pack fits this computer — its memory, processor and graphics cards — and
          suggests safe changes so it runs better. You see every change first, and nothing changes
          until you confirm. Changes to the pack can be undone from History.
        </p>
      </header>

      <section className="form-grid">
        <label className="span-2">
          Instance folder
          <input
            value={instancePath}
            onChange={(e) => workflow.set({ instancePath: e.target.value })}
            placeholder="C:\Users\you\AppData\Roaming\PrismLauncher\instances\My Pack"
          />
        </label>
        <label className="span-2">
          Java the launcher uses (optional — read from Prism when set there)
          <input value={javaPath} onChange={(e) => setJavaPath(e.target.value)} placeholder="C:\Program Files\Java\jdk-21\bin\javaw.exe" />
        </label>
        <label className="inline span-2">
          <input type="checkbox" checked={gpu} onChange={(e) => setGpu(e.target.checked)} />
          Also make Java use the separate graphics card (a Windows setting outside the pack; it can be undone)
        </label>
      </section>

      <div className="actions">
        <button className="btn" disabled={!hasInstance || busy} onClick={() => void check()}>
          {busy && fit === null ? 'Checking…' : 'Check this pack'}
        </button>
        <button className="btn ghost" disabled={!hasInstance || busy} onClick={() => void readSession()}>
          Check my last game session
        </button>
      </div>
      {!hasInstance && <p className="hint">Enter the instance folder to continue.</p>}

      {report && (
        <Outcome tone={VERDICT_TONE[report.verdict]} headline={report.headline} detail={report.warnings.length > 0 ? report.warnings.join(' ') : undefined} />
      )}

      {report && (
        <section className="report">
          <details open={expert}>
            <summary>This PC and how the memory was worked out</summary>
            <ul className="list">
              <li>
                Memory: {gb(report.machine.totalRamMb)} total, {gb(report.machine.freeRamMb)} free now · processor: {report.machine.cpuThreads} threads
              </li>
              {report.machine.gpus === 'unknown' ? (
                <li className="muted">Graphics cards: unknown{report.machine.gpuNote ? ` (${report.machine.gpuNote})` : ''}</li>
              ) : (
                report.machine.gpus.map((g) => (
                  <li key={g.name}>
                    <span className="tag">{g.kind === 'dedicated' ? 'separate card' : g.kind === 'integrated' ? 'built-in' : 'unknown'}</span>
                    {g.name}
                    {g.vramMb !== undefined ? ` · ${gb(g.vramMb)} video memory` : ' · video memory unknown'}
                  </li>
                ))
              )}
              {report.steps.map((step) => (
                <li key={step} className="muted">
                  {step}
                </li>
              ))}
            </ul>
          </details>
          {report.heavy.length > 0 && (
            <>
              <h2>Heavy parts of this pack</h2>
              <ul className="list">
                {report.heavy.map((h) => (
                  <li key={h.id}>
                    <strong>{h.name}</strong> <span className="muted">{h.note}.</span>
                  </li>
                ))}
              </ul>
            </>
          )}
          {report.gpuNotes.length > 0 && <p className="muted">{report.gpuNotes[0]}</p>}
          {report.routing && <p className="muted">Graphics card for the game: {report.routing.message}</p>}
        </section>
      )}

      {plan && !applied && (
        <section className="report">
          <h2>{changeCount === 0 ? 'Nothing to change: the settings the assistant knows about are already fine.' : `${changeCount} change(s) suggested`}</h2>
          <ul className="list">
            {plan.changes.map((c) => (
              <li key={`${c.file}:${c.setting}`}>
                <strong>{c.label}</strong>: {c.before} → {c.after}
                <div className="muted">{c.reason}</div>
                {expert && (
                  <div className="muted small-note">
                    {c.file} · {c.setting} · {c.source}
                  </div>
                )}
              </li>
            ))}
            {plan.gpu && (
              <li>
                <strong>Graphics card for Java</strong>: {plan.gpu.before ?? '(no setting)'} → {plan.gpu.after}
                <div className="muted">{plan.gpu.reason}</div>
                {expert && <div className="muted small-note">{plan.gpu.appPath} · {plan.gpu.location}</div>}
              </li>
            )}
          </ul>
          {plan.gpuSkip !== undefined && <p className="muted">Graphics card: {plan.gpuSkip}</p>}
          {expert && plan.skipped.length > 0 && (
            <details>
              <summary>Left as they are ({plan.skipped.length})</summary>
              <ul className="list">
                {plan.skipped.map((s) => (
                  <li key={`${s.file}:${s.setting ?? ''}`} className="muted">
                    {s.file}
                    {s.setting ? ` (${s.setting})` : ''}: {s.why}
                  </li>
                ))}
              </ul>
            </details>
          )}
          {changeCount > 0 && (
            <div className="actions">
              <button className="btn" disabled={busy} onClick={() => setConfirming(true)}>
                Make these changes…
              </button>
            </div>
          )}
        </section>
      )}

      {confirming && plan && (
        <ConfirmWrite
          title={`Make ${changeCount} change(s)?`}
          summary={`Pack files in ${instancePath} are backed up first and can be undone from History.${plan.gpu ? ' The graphics-card setting is recorded and can be undone here.' : ''} Close Prism Launcher before confirming.`}
          destructive={false}
          force={force}
          onForceChange={setForce}
          onConfirm={() => void apply()}
          onCancel={() => setConfirming(false)}
          busy={busy}
        />
      )}

      {tune?.data?.refusal !== undefined && <Outcome tone="warn" headline="Nothing was changed." detail={tune.data.refusal} />}
      {tune?.data?.instance?.applied === true && (
        <Outcome
          tone="ok"
          headline={`Changed ${plan?.changes.length ?? 0} setting(s) in the pack.`}
          detail="A backup was taken first. You can undo this from History."
          nextCapabilityId="history"
          nextLabel="Open History"
        />
      )}
      {tune?.data?.gpu !== undefined && (
        <Outcome
          tone={tune.data.gpu.applied ? 'ok' : 'err'}
          headline={
            tune.data.gpu.applied
              ? 'Java is set to use the separate graphics card — set, not confirmed yet.'
              : 'The graphics-card setting did not read back as written.'
          }
          detail={tune.data.gpu.applied ? 'Play once, close the game, then press “Check my last game session” to confirm it was used.' : tune.data.gpu.reason}
        />
      )}
      {tune?.data?.gpu?.applied === true && (
        <div className="actions">
          <button className="btn ghost" disabled={busy} onClick={() => void undoGraphics()}>
            Undo the graphics-card change
          </button>
        </div>
      )}
      {undoGpu && (
        <Outcome
          tone={undoGpu.applied ? 'ok' : 'warn'}
          headline={undoGpu.applied ? 'The graphics-card setting is back exactly as it was.' : 'The graphics-card setting was not changed.'}
          detail={undoGpu.reason}
        />
      )}

      {session && (
        <section className="report">
          <h2>{session.message}</h2>
          {session.rows.length > 0 && (
            <ul className="list">
              {session.rows.map((r) => (
                <li key={r.what}>
                  <span className={`tag ${r.trend === 'worse' ? 'tag-warn' : r.trend === 'better' ? '' : 'tag-muted'}`}>
                    {r.trend === 'better' ? 'better' : r.trend === 'worse' ? 'worse' : r.trend === 'same' ? 'same' : '—'}
                  </span>
                  <strong>{r.what}</strong>: {r.before === '—' ? r.after : `${r.before} → ${r.after}`}
                </li>
              ))}
            </ul>
          )}
          {session.routing && <p className="muted">Graphics card for the game: {session.routing.message}</p>}
        </section>
      )}

      {error !== null && <Outcome tone="err" headline="The check could not finish." detail={<code>{error}</code>} />}

      {expert && (fit || tune) && (
        <>
          <h2 className="muted small">Full report</h2>
          <pre className="plan">{`${fit?.output ?? ''}${tune?.output ?? ''}`}</pre>
        </>
      )}

      <h2 className="muted small">Live output</h2>
      <LogStream />
    </div>
  );
}
