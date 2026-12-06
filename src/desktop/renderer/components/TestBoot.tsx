/**
 * Test-boot controls and result (spec 0029 FR-13/FR-17/FR-19, AC-25) — shared by every screen
 * whose write changes what the game loads (Build, Install, KubeJS), so the choices and the
 * wording are implemented once and match the terminal.
 *
 *  - {@link TestBootChoices}: the two per-change choices the CLI offers as `--no-test-boot` and
 *    `--keep-anyway` (plus `--test-time-limit` for experts), shown next to the write button.
 *  - {@link TestBootOutcome}: the result of the test that ran before the write, with the same
 *    sentence the CLI prints (`result.message`), the mods left out, what was not checked, and the
 *    diagnosis when the test failed. When the test could not run *right now* (`result.temporary`,
 *    spec 0029 FR-13 amended 2026-12-06), it offers the two ways forward the CLI names: try again,
 *    or keep the change without a test (the screen re-runs the same request with the skip choice,
 *    after the usual confirmation).
 */
import type { TestBootFlags, TestBootResult } from '../../shared/ipc-contract.ts';
import { Outcome, type OutcomeTone } from './Outcome.tsx';

/** What the user ticked; folded into the flat IPC options by {@link testBootFlags}. */
export interface TestBootChoiceState {
  readonly noTestBoot: boolean;
  readonly keepAnyway: boolean;
  /** Seconds as typed; empty = the usual limit. */
  readonly timeLimit: string;
}

export const INITIAL_TEST_BOOT_CHOICES: TestBootChoiceState = { noTestBoot: false, keepAnyway: false, timeLimit: '' };

/** The flat options to send with an apply — only the choices the user actually made. */
export function testBootFlags(choices: TestBootChoiceState): TestBootFlags {
  const seconds = Number(choices.timeLimit);
  return {
    ...(choices.noTestBoot ? { noTestBoot: true } : {}),
    ...(choices.keepAnyway && !choices.noTestBoot ? { keepAnyway: true } : {}),
    ...(choices.timeLimit.trim() !== '' && Number.isSafeInteger(seconds) && seconds > 0
      ? { testTimeLimitSec: seconds }
      : {}),
  };
}

export interface TestBootChoicesProps {
  readonly value: TestBootChoiceState;
  readonly onChange: (next: TestBootChoiceState) => void;
  readonly expert: boolean;
  readonly disabled?: boolean;
}

export function TestBootChoices({ value, onChange, expert, disabled = false }: TestBootChoicesProps): JSX.Element {
  return (
    <fieldset className="testboot-choices" disabled={disabled}>
      <legend>Before this change is kept</legend>
      <p className="muted small-note">
        When test boots are on, your pack is started in the background with this change first. If it
        no longer reaches a world, nothing is changed. Turn test boots on or off on the Test boot
        screen.
      </p>
      <label className="inline">
        <input
          type="checkbox"
          checked={value.noTestBoot}
          onChange={(e) => onChange({ ...value, noTestBoot: e.target.checked })}
        />
        Skip the test boot for this change
      </label>
      <label className="inline">
        <input
          type="checkbox"
          checked={value.keepAnyway}
          disabled={value.noTestBoot}
          onChange={(e) => onChange({ ...value, keepAnyway: e.target.checked })}
        />
        Keep the change even if the test fails (not recommended)
      </label>
      {expert && (
        <label className="testboot-limit">
          Time limit for this test, in seconds (empty = the usual limit)
          <input
            inputMode="numeric"
            value={value.timeLimit}
            disabled={value.noTestBoot}
            onChange={(e) => onChange({ ...value, timeLimit: e.target.value.replace(/[^0-9]/g, '') })}
            placeholder="automatic"
          />
        </label>
      )}
    </fieldset>
  );
}

const TONE: Readonly<Record<TestBootResult['outcome'], OutcomeTone>> = {
  passed: 'ok',
  partial: 'ok',
  untestable: 'warn',
  failed: 'err',
  'timed-out': 'err',
  'not-available': 'warn',
  skipped: 'warn',
  'not-needed': 'ok',
  busy: 'warn',
  cancelled: 'warn',
  'instance-changed': 'warn',
};

export interface TestBootOutcomeProps {
  readonly result: TestBootResult;
  readonly expert: boolean;
  /** Run the same request again (shown when the test could not run right now). */
  readonly onTryAgain?: () => void;
  /** Keep the request without a test: re-run it with the skip choice, after the usual confirmation. */
  readonly onKeepWithoutTest?: () => void;
  readonly busy?: boolean;
}

/** The test-boot result, in the CLI's words. Renders nothing when no test was needed. */
export function TestBootOutcome({ result, expert, onTryAgain, onKeepWithoutTest, busy = false }: TestBootOutcomeProps): JSX.Element | null {
  if (result.outcome === 'not-needed') return null;
  const failedTest = result.outcome === 'failed' || result.outcome === 'timed-out';
  const tone: OutcomeTone = result.keptDespiteFailure ? 'warn' : TONE[result.outcome];
  const findings = result.diagnosis?.findings ?? [];

  const detail = (
    <>
      {result.excluded.length > 0 && (
        <ul className="list">
          {result.excluded.map((e) => (
            <li key={e.relPath}>
              <span className="tag tag-muted">left out</span>
              <strong>{e.name}</strong> — {e.reason}
              {expert && <div className="muted small-note">{e.evidence}</div>}
            </li>
          ))}
        </ul>
      )}
      {result.notChecked.length > 0 && (
        <ul className="list">
          {result.notChecked.map((n) => (
            <li key={n}>
              <span className="tag tag-muted">not checked</span>
              {n}
            </li>
          ))}
        </ul>
      )}
      {result.conflicts.length > 0 && (
        <ul className="list">
          {result.conflicts.map((c) => (
            <li key={c.mods.join('+')}>
              <span className={`tag ${c.verdict === 'confirmed' ? 'tag-err' : 'tag-muted'}`}>
                {c.verdict === 'confirmed' ? 'conflict confirmed' : 'conflict not seen'}
              </span>
              {c.mods.join(' + ')}
            </li>
          ))}
        </ul>
      )}
      {findings.length > 0 && (
        <div className="testboot-diagnosis">
          <p>
            <strong>What went wrong</strong>
          </p>
          <ul className="list">
            {findings.map((f, i) => (
              <li key={`finding-${i}`}>
                <span className={`tag ${f.certainty === 'certain' ? 'tag-err' : 'tag-warn'}`}>
                  {f.certainty === 'certain' ? 'cause' : 'likely cause'}
                </span>
                {f.explanation}
                <div className="muted">How to fix it: {f.remediation.summary}</div>
                {expert && f.remediation.details !== undefined && (
                  <div className="muted small-note">{f.remediation.details}</div>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}
      {failedTest && !result.keptDespiteFailure && !result.onDemand && (
        <p className="muted">
          Nothing was changed. To keep it anyway (not recommended), tick “Keep the change even if the
          test fails” and confirm again.
        </p>
      )}
      {result.temporary === true && !result.onDemand && (
        <>
          <p className="muted">
            You can try again, or keep the change without a test (it is then recorded as not
            tested).
          </p>
          {(onTryAgain !== undefined || onKeepWithoutTest !== undefined) && (
            <div className="actions">
              {onTryAgain !== undefined && (
                <button className="btn" disabled={busy} onClick={onTryAgain}>
                  Try again
                </button>
              )}
              {onKeepWithoutTest !== undefined && (
                <button className="btn ghost" disabled={busy} onClick={onKeepWithoutTest}>
                  Keep without testing…
                </button>
              )}
            </div>
          )}
        </>
      )}
      {expert && (result.evidenceDir !== undefined || result.command !== undefined || result.durationMs !== undefined) && (
        <div className="muted small-note">
          {result.durationMs !== undefined && <div>took {(result.durationMs / 1000).toFixed(1)} s</div>}
          {result.evidenceDir !== undefined && <div>log: {result.evidenceDir}</div>}
          {result.command !== undefined && <div>command: {result.command}</div>}
        </div>
      )}
    </>
  );

  return <Outcome tone={tone} headline={`Test boot: ${result.message}`} detail={detail} />;
}
