/**
 * Crash fixes on the Explain-a-crash screen (spec 0030 FR-17, AC-17) — "Fix this" per fixable
 * finding: preview → explicit confirm (plus a separate tick when a mod would be removed) → result
 * with the test-boot outcome. Everything shown comes from the structured result
 * (`DiagnoseFixRunDetail`), never from parsing printed text; the wording is the CLI's own.
 */
import { useState } from 'react';
import type { CapabilityResult, DiagnoseFixRunDetail } from '../../shared/ipc-contract.ts';
import { ConfirmWrite } from './ConfirmWrite.tsx';
import { Outcome } from './Outcome.tsx';
import {
  INITIAL_TEST_BOOT_CHOICES,
  type TestBootChoiceState,
  TestBootChoices,
  TestBootOutcome,
  testBootFlags,
} from './TestBoot.tsx';

type FixPlan = NonNullable<DiagnoseFixRunDetail['plan']>;
type Proposal = FixPlan['proposals'][number];

export interface CrashFixPanelProps {
  readonly instancePath: string;
  readonly crashPath: string;
  readonly expert: boolean;
  /** Category → plain sentence, shared with the findings list above. */
  readonly categoryLabel: Readonly<Record<string, string>>;
}

export function CrashFixPanel({ instancePath, crashPath, expert, categoryLabel }: CrashFixPanelProps): JSX.Element {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [listed, setListed] = useState<CapabilityResult<DiagnoseFixRunDetail> | null>(null);
  const [preview, setPreview] = useState<{ proposal: Proposal; result: CapabilityResult<DiagnoseFixRunDetail> } | null>(null);
  // The preview that was last confirmed: "Try again" and "Keep without testing" re-run it (spec 0029 FR-13).
  const [lastConfirmed, setLastConfirmed] = useState<typeof preview>(null);
  const [applied, setApplied] = useState<CapabilityResult<DiagnoseFixRunDetail> | null>(null);
  const [choices, setChoices] = useState<TestBootChoiceState>(INITIAL_TEST_BOOT_CHOICES);
  const [allowRemoval, setAllowRemoval] = useState(false);

  const base = { instancePath, ...(crashPath.trim() !== '' ? { crashPath: crashPath.trim() } : {}) };

  const call = async (
    action: () => Promise<CapabilityResult<DiagnoseFixRunDetail>>,
    done: (r: CapabilityResult<DiagnoseFixRunDetail>) => void,
  ): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      done(await action());
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  };

  const look = (): Promise<void> =>
    call(
      () => window.mpa.diagnoseFix(base),
      (r) => {
        setListed(r);
        setPreview(null);
        setApplied(null);
      },
    );

  const previewFix = (proposal: Proposal): Promise<void> =>
    call(
      () => window.mpa.diagnoseFix({ ...base, pick: String(proposal.number) }),
      (r) => {
        setPreview({ proposal, result: r });
        setApplied(null);
        setAllowRemoval(false);
      },
    );

  const confirm = (target = preview): Promise<void> => {
    if (!target) return Promise.resolve();
    setLastConfirmed(target);
    return call(
      () => window.mpa.diagnoseFix({ ...base, pick: String(target.proposal.number), apply: true, ...testBootFlags(choices) }),
      (r) => {
        setApplied(r);
        setPreview(null);
      },
    );
  };

  const plan = listed?.data?.plan;
  const request = preview?.result.data?.request;
  const appliedData = applied?.data;

  return (
    <section className="report">
      <h2>Fix it</h2>
      <p className="muted small-note">
        Looks up builds in the mod catalog. Nothing in your pack changes until you confirm a fix, and
        every fix can be undone from the History screen.
      </p>
      <div className="actions">
        <button className="btn" disabled={busy || instancePath.trim() === ''} onClick={() => void look()}>
          {busy && !preview ? 'Looking…' : plan ? 'Look again' : 'Look for fixes'}
        </button>
      </div>

      {error !== null && <Outcome tone="err" headline="Fixes could not be worked out." detail={<code>{error}</code>} />}
      {listed && !plan && (
        <Outcome tone="warn" headline={listed.data?.message ?? 'No fixes could be worked out.'} />
      )}

      {plan && plan.items.length > 0 && (
        <ol className="list">
          {plan.items.map((item) => (
            <li key={`fix-${item.findingIndex}`}>
              <strong>{categoryLabel[item.category] ?? item.category}</strong>
              {item.status === 'fixable' && (
                <>
                  <p>{item.proposal.summary}</p>
                  {item.proposal.suspected && <p className="muted">Likely cause, not proven by the log.</p>}
                  {item.proposal.removesMod && <p className="warn-line">This fix removes a mod from your pack.</p>}
                  {expert && item.proposal.details !== undefined && <p className="muted small-note">{item.proposal.details}</p>}
                  {/* After a fix is kept the listed plan is stale; "Look again" lists what is left. */}
                  {appliedData?.applied !== true && (
                    <button className="btn" disabled={busy} onClick={() => void previewFix(item.proposal)}>
                      Fix this
                    </button>
                  )}
                </>
              )}
              {item.status === 'already-fixed' && (
                <p>
                  <span className="tag tag-muted">already fixed</span> {item.message}
                </p>
              )}
              {item.status === 'not-fixable' && (
                <p>
                  <span className="tag tag-warn">can&apos;t fix automatically</span> {item.reason}
                </p>
              )}
            </li>
          ))}
        </ol>
      )}

      {preview && request && !request.ok && (
        <Outcome tone="err" headline="This fix can't be applied." detail={request.reason ?? ''} />
      )}

      {preview && request?.ok && (
        <>
          <h2 className="muted small">What would change</h2>
          <ul className="list">
            {request.files.map((f) => (
              <li key={`${f.action}-${f.relPath}`}>
                <span className={`tag ${f.action === 'delete' ? 'tag-warn' : 'tag-muted'}`}>
                  {f.action === 'delete' ? 'remove' : 'write'}
                </span>
                <code>{f.relPath}</code>
              </li>
            ))}
          </ul>
          {preview.proposal.warnings.map((w) => (
            <p key={w} className="warn-line">
              {w}
            </p>
          ))}
          {!request.jarsInstalled && (
            <p className="muted">
              Your pack&apos;s mods are not downloaded in this folder yet: only the pack description changes.
              Download them with the Install step afterwards.
            </p>
          )}
          <TestBootChoices value={choices} onChange={setChoices} expert={expert} disabled={busy} />
          <ConfirmWrite
            title={`Apply this fix: ${preview.proposal.summary}`}
            summary={`${request.files.length} file(s) in ${instancePath} change. A backup is taken first, and History can undo it.`}
            destructive={preview.proposal.removesMod}
            destructiveWarning={preview.proposal.warnings[0] ?? 'This removes a mod from your pack.'}
            forceLabel="I understand this removes the mod"
            force={allowRemoval}
            onForceChange={setAllowRemoval}
            onConfirm={() => void confirm()}
            onCancel={() => setPreview(null)}
            busy={busy}
          />
        </>
      )}

      {appliedData?.testBoot && (
        <TestBootOutcome
          result={appliedData.testBoot}
          expert={expert}
          onTryAgain={() => void confirm(lastConfirmed)}
          onKeepWithoutTest={() => {
            setChoices({ ...choices, noTestBoot: true });
            setPreview(lastConfirmed);
          }}
          busy={busy}
        />
      )}
      {applied && appliedData?.applied === true && (
        <Outcome
          tone="ok"
          headline="Fix kept."
          detail="Run the game again to check. You can undo this fix any time from the History screen."
        />
      )}
      {applied && appliedData?.applied !== true && (
        <Outcome
          tone="warn"
          headline="Nothing was changed."
          detail={appliedData?.message ?? (appliedData?.testBoot ? '' : applied.output)}
        />
      )}
    </section>
  );
}
