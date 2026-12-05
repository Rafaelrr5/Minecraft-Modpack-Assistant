/**
 * Test boot screen (spec 0029 FR-8/FR-9/FR-11/FR-17, desktop parity FR-19) — turn test boots on or
 * off, set their time limit, remove their downloads, and test a pack on demand.
 *
 * Mirrors `mpa testboot` one control per flag, through the same command:
 *  - status is read when the screen opens (reads the settings only);
 *  - turning test boots on first shows the consent text — the CLI's own words, sent by the main
 *    process — and needs one explicit tick before anything is remembered (AC-15);
 *  - removing downloads is confirmed first;
 *  - "Test this pack now" starts the pack in a separate test area and writes nothing to it.
 */
import { useEffect, useState } from 'react';
import type { CapabilityResult, TestBootScreenDetail } from '../../shared/ipc-contract.ts';
import { LogStream } from '../components/LogStream.tsx';
import { Outcome } from '../components/Outcome.tsx';
import { TestBootOutcome } from '../components/TestBoot.tsx';
import { useWorkflow } from '../workflow.ts';

export interface TestBootScreenProps {
  readonly expert: boolean;
}

type Notice = { readonly tone: 'ok' | 'warn' | 'err'; readonly headline: string; readonly detail?: string };

/** The first line the command printed — its plain-language answer for one action. */
function firstLine(output: string): string {
  return output.split(/\r?\n/).find((line) => line.trim() !== '')?.trim() ?? '';
}

export function TestBootScreen({ expert }: TestBootScreenProps): JSX.Element {
  const workflow = useWorkflow();
  const [busy, setBusy] = useState(false);
  const [consent, setConsent] = useState<boolean | null>(null);
  const [timeLimitSec, setTimeLimitSec] = useState<number | undefined>(undefined);
  const [statusText, setStatusText] = useState('');
  const [consentText, setConsentText] = useState<string | null>(null);
  const [agreed, setAgreed] = useState(false);
  const [limitInput, setLimitInput] = useState('');
  const [confirmClear, setConfirmClear] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [last, setLast] = useState<CapabilityResult<TestBootScreenDetail> | null>(null);

  const instancePath = workflow.instancePath;
  const hasInstance = instancePath.trim().length > 0;

  const call = async (
    options: Parameters<typeof window.mpa.testboot>[0],
  ): Promise<CapabilityResult<TestBootScreenDetail> | null> => {
    setBusy(true);
    try {
      const outcome = await window.mpa.testboot(options);
      setLast(outcome);
      if (outcome.data) {
        setConsent(outcome.data.consent);
        if (outcome.data.result === undefined && outcome.data.freedBytes === undefined) {
          setTimeLimitSec(outcome.data.timeLimitSec);
        }
      }
      return outcome;
    } catch (cause) {
      setNotice({ tone: 'err', headline: 'The test-boot settings could not be read.', detail: cause instanceof Error ? cause.message : String(cause) });
      return null;
    } finally {
      setBusy(false);
    }
  };

  const refresh = async (): Promise<void> => {
    const outcome = await call({ status: true });
    if (outcome) setStatusText(outcome.output);
  };

  useEffect(() => {
    void refresh();
    // Read once when the screen opens; every action below refreshes what it changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const askConsent = async (): Promise<void> => {
    setNotice(null);
    setAgreed(false);
    const outcome = await call({ consent: true }); // shows the text; writes nothing
    setConsentText(outcome?.data?.consentText ?? null);
  };

  const turnOn = async (): Promise<void> => {
    const outcome = await call({ consent: true, yes: true });
    setConsentText(null);
    setAgreed(false);
    if (outcome) setNotice({ tone: 'ok', headline: firstLine(outcome.output) });
    await refresh();
  };

  const turnOff = async (): Promise<void> => {
    const outcome = await call({ withdraw: true });
    if (outcome) setNotice({ tone: 'ok', headline: firstLine(outcome.output) });
    await refresh();
  };

  const saveLimit = async (): Promise<void> => {
    const seconds = Number(limitInput);
    if (limitInput.trim() === '' || !Number.isSafeInteger(seconds) || seconds < 0) {
      setNotice({ tone: 'warn', headline: 'Enter a whole number of seconds (0 = automatic).' });
      return;
    }
    const outcome = await call({ timeLimitSec: seconds });
    if (outcome) {
      setNotice({ tone: outcome.exitCode === 0 ? 'ok' : 'warn', headline: firstLine(outcome.output) });
      setLimitInput('');
    }
    await refresh();
  };

  const clearDownloads = async (): Promise<void> => {
    setConfirmClear(false);
    const outcome = await call({ clearCache: true });
    if (outcome) setNotice({ tone: 'ok', headline: firstLine(outcome.output) });
  };

  const testNow = async (): Promise<void> => {
    setNotice(null);
    await call({ instancePath });
  };

  const testResult = last?.data?.result;

  return (
    <div className="screen">
      <header className="screen-head">
        <h1>Test boot</h1>
        <p className="muted">
          With test boots on, a change that alters what your game loads is tried first: your pack is
          started in the background, without a window, and the change is kept only if it still
          reaches a world. If it does not, nothing is changed and you are told what broke.
        </p>
      </header>

      <section className="report">
        <h2>
          {consent === null ? 'Reading the settings…' : consent ? 'Test boots are on' : 'Test boots are off'}
        </h2>
        <p className="muted">
          Time limit:{' '}
          {timeLimitSec !== undefined
            ? `${timeLimitSec} seconds`
            : 'automatic (at least 5 minutes, longer for bigger packs)'}
          . Works today for Fabric packs on Windows.
        </p>
        {consent === false && (
          <p className="muted">
            While test boots are off, changes are kept without a test and are marked “not tested”.
          </p>
        )}
        <div className="actions">
          {consent === false && consentText === null && (
            <button className="btn" disabled={busy} onClick={() => void askConsent()}>
              Turn on test boots…
            </button>
          )}
          {consent === true && (
            <button className="btn ghost" disabled={busy} onClick={() => void turnOff()}>
              Turn off test boots
            </button>
          )}
        </div>
        {expert && statusText !== '' && <pre className="plan">{statusText}</pre>}
      </section>

      {consentText !== null && (
        <div className="confirm consent" role="dialog" aria-label="Turn on test boots?">
          <p>
            <strong>Before you turn on test boots</strong>
          </p>
          {/* The CLI wraps its text for an 80-column terminal; rejoin those breaks, keep the words. */}
          <pre className="consent-text">{consentText.replace(/\n {5,}/g, ' ')}</pre>
          <label className="inline">
            <input type="checkbox" checked={agreed} onChange={(e) => setAgreed(e.target.checked)} />
            I own Minecraft: Java Edition and agree to all three
          </label>
          <div className="actions">
            <button className="btn" disabled={busy || !agreed} onClick={() => void turnOn()}>
              Turn on test boots
            </button>
            <button
              className="btn ghost"
              disabled={busy}
              onClick={() => {
                setConsentText(null);
                setAgreed(false);
              }}
            >
              Cancel
            </button>
          </div>
        </div>
      )}

      <section className="form-grid">
        <label>
          Time limit in seconds (0 = automatic)
          <input
            inputMode="numeric"
            value={limitInput}
            onChange={(e) => setLimitInput(e.target.value.replace(/[^0-9]/g, ''))}
            placeholder={timeLimitSec !== undefined ? String(timeLimitSec) : '0'}
          />
        </label>
        <div className="actions align-end">
          <button className="btn ghost" disabled={busy || limitInput === ''} onClick={() => void saveLimit()}>
            Save time limit
          </button>
        </div>
      </section>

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
        <button className="btn" disabled={busy || !hasInstance} onClick={() => void testNow()}>
          {busy && hasInstance ? 'Working…' : 'Test this pack now'}
        </button>
        <button className="btn ghost" disabled={busy} onClick={() => setConfirmClear(true)}>
          Remove test-boot downloads…
        </button>
      </div>
      <p className="hint">
        Testing now starts the pack in a separate test area. Nothing in your instance is changed.
      </p>

      {confirmClear && (
        <div className="confirm" role="dialog" aria-label="Remove test-boot downloads?">
          <p>
            <strong>Remove every test-boot download?</strong>
          </p>
          <p className="muted">
            This removes the downloaded game files, the test tool and old test areas. Your packs and
            instances are not touched. The next test boot downloads what it needs again.
          </p>
          <div className="actions">
            <button className="btn danger" disabled={busy} onClick={() => void clearDownloads()}>
              Remove downloads
            </button>
            <button className="btn ghost" disabled={busy} onClick={() => setConfirmClear(false)}>
              Cancel
            </button>
          </div>
        </div>
      )}

      {testResult !== undefined && <TestBootOutcome result={testResult} expert={expert} />}
      {notice !== null && (
        <Outcome tone={notice.tone} headline={notice.headline} {...(notice.detail !== undefined ? { detail: notice.detail } : {})} />
      )}

      {expert && last && (
        <>
          <h2 className="muted small">Full report</h2>
          <pre className="plan">{last.output}</pre>
        </>
      )}

      <h2 className="muted small">Live output</h2>
      <LogStream />
    </div>
  );
}
