/**
 * The conversation surface shared by the Discover and Assistant screens (spec 0022, T-0022-10 /
 * FR-6). A conversation is one long-running call on the main process; while it runs, the app writes
 * lines (streamed log events) and asks questions (prompt events), and the user answers here.
 *
 * Everything is keyed by a session id this hook picks, so lines from another screen never land in
 * this transcript. Leaving the screen ends the conversation: the main process drops the pending
 * question and removes its listener, and the call resolves as "closed".
 *
 * A question that asks to **write** to the instance is never answered from the text box: it renders
 * the same Confirm card every write screen uses, and only its two buttons can answer it (the main
 * process also refuses any other reply to that question).
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import type { PromptKind } from '../../shared/ipc-contract.ts';
import { ConfirmWrite } from './ConfirmWrite.tsx';

export interface Turn {
  /** `app` — something the app said; `ask` — a question; `you` — the user's answer. */
  readonly who: 'app' | 'ask' | 'you';
  readonly text: string;
}

export interface PendingQuestion {
  readonly prompt: string;
  readonly kind: PromptKind;
}

export interface Conversation {
  readonly running: boolean;
  readonly turns: readonly Turn[];
  readonly pending: PendingQuestion | null;
  /** Begin a conversation; `run` receives the new session id and makes the call. */
  start<T>(run: (sessionId: string) => Promise<T>): Promise<T | undefined>;
  answer(text: string): void;
  /** End the running conversation (no-op when none is running). */
  stop(): void;
}

function newSessionId(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

/** Drive one conversation at a time for a screen. */
export function useConversation(prefix: string): Conversation {
  const [running, setRunning] = useState(false);
  const [turns, setTurns] = useState<Turn[]>([]);
  const [pending, setPending] = useState<PendingQuestion | null>(null);
  const idRef = useRef<string | null>(null);

  useEffect(() => {
    const offLog = window.mpa.onLog((sessionId, text) => {
      if (sessionId !== idRef.current) return;
      setTurns((prev) => [...prev, { who: 'app', text }]);
    });
    const offPrompt = window.mpa.onPrompt((sessionId, prompt, kind) => {
      if (sessionId !== idRef.current) return;
      setTurns((prev) => [...prev, { who: 'ask', text: prompt }]);
      setPending({ prompt, kind });
    });
    return () => {
      offLog();
      offPrompt();
      // Leaving the screen ends the conversation on the main process too.
      const live = idRef.current;
      idRef.current = null;
      if (live !== null) void window.mpa.cancelSession(live).catch(() => undefined);
    };
  }, []);

  const start = useCallback(
    async <T,>(run: (sessionId: string) => Promise<T>): Promise<T | undefined> => {
      const id = newSessionId(prefix);
      idRef.current = id;
      setTurns([]);
      setPending(null);
      setRunning(true);
      try {
        return await run(id);
      } finally {
        if (idRef.current === id) {
          setRunning(false);
          setPending(null);
        }
      }
    },
    [prefix],
  );

  const answer = useCallback((text: string) => {
    const id = idRef.current;
    if (id === null || text.length === 0) return;
    window.mpa.reply(id, text);
    setTurns((prev) => [...prev, { who: 'you', text }]);
    setPending(null);
  }, []);

  const stop = useCallback(() => {
    const id = idRef.current;
    if (id !== null) void window.mpa.cancelSession(id).catch(() => undefined);
  }, []);

  return { running, turns, pending, start, answer, stop };
}

/** The transcript plus the right answer control for the current question. */
export function ConversationView({
  conversation,
  placeholder,
  quickYes,
}: {
  readonly conversation: Conversation;
  readonly placeholder: string;
  /** Label for the one-click "yes" offered on a brief confirmation. */
  readonly quickYes?: string;
}): JSX.Element {
  const { turns, pending, running, answer, stop } = conversation;
  const [draft, setDraft] = useState('');
  const [force, setForce] = useState(false);
  const endRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    endRef.current?.scrollTo({ top: endRef.current.scrollHeight });
  }, [turns, pending]);

  useEffect(() => {
    setForce(false);
  }, [pending]);

  const send = (): void => {
    const text = draft.trim();
    if (text === '') return;
    answer(text);
    setDraft('');
  };

  // The write confirmation describes itself in the line the app wrote just before asking.
  const lastSaid = [...turns].reverse().find((t) => t.who === 'app')?.text.trim() ?? '';
  const destructive = /OVERWRITES/.test(lastSaid);

  return (
    <section className="chat" aria-label="Conversation">
      <div ref={endRef} className="chat-log" aria-live="polite">
        {turns.length === 0 && <p className="muted">The conversation appears here.</p>}
        {turns.map((turn, i) => (
          <div key={`turn-${i}`} className={`chat-turn chat-${turn.who}`}>
            {turn.text.replace(/\s+$/, '')}
          </div>
        ))}
      </div>

      {pending !== null && pending.kind === 'confirm-write' && (
        <ConfirmWrite
          title="Write this build into your instance folder?"
          summary={`${lastSaid} Nothing is written unless you confirm.`}
          destructive={destructive}
          force={force}
          onForceChange={setForce}
          onConfirm={() => answer('yes')}
          onCancel={() => answer('no')}
          busy={false}
        />
      )}

      {pending !== null && pending.kind !== 'confirm-write' && (
        <div className="chat-answer">
          <label className="span-2">
            Your answer
            <textarea
              rows={2}
              value={draft}
              placeholder={placeholder}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  send();
                }
              }}
              autoFocus
            />
          </label>
          <div className="actions">
            <button className="btn" disabled={draft.trim() === ''} onClick={send}>
              Send
            </button>
            {pending.kind === 'confirm-brief' && quickYes !== undefined && (
              <button className="btn ghost" onClick={() => answer('yes')}>
                {quickYes}
              </button>
            )}
          </div>
        </div>
      )}

      {running && (
        <div className="actions">
          <button className="btn ghost" onClick={stop}>
            End conversation
          </button>
          {pending === null && <span className="muted small-note">Working…</span>}
        </div>
      )}
    </section>
  );
}
