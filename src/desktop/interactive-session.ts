/**
 * Conversation sessions for the two interactive screens (spec 0022, T-0022-10 / FR-6) — the
 * **Electron-free** half of the prompt/reply channel, so its lifecycle is covered by `npm run check`.
 *
 * Discover (spec 0001) and Assistant (spec 0017) are loops that ask the user a question, wait for a
 * line, and carry on. The core already runs them over a two-method seam (`question`, `write`); this
 * module provides that seam over a message bus:
 *
 *  - `write(text)` streams a line to the renderer (a `LOG_EVENT` keyed by the session id);
 *  - `question(prompt)` sends a `PROMPT_EVENT` and resolves with the matching `REPLY_EVENT`.
 *
 * Properties this module owns, rather than leaving them to each screen:
 *
 *  - **One pending question at a time, one listener per question.** The reply listener is added
 *    when the question is asked and removed when it is answered *or* the session ends, so a closed
 *    screen never leaves a listener behind on the main process (tested with a fake bus).
 *  - **Cancel is final.** `cancel()` rejects the pending question with {@link SessionCancelledError},
 *    so the core loop unwinds instead of waiting forever; later questions reject immediately and
 *    later writes are dropped.
 *  - **A write confirmation is a button, not free text.** When the assistant asks to apply a build
 *    (its only write, spec 0017 FR-4), the prompt is tagged `confirm-write` and only the exact replies
 *    `yes`/`no` are accepted — anything else is ignored, so typing into a text box can never stand
 *    in for the on-screen Confirm.
 *
 * Who may reply (own top-level renderer frame) and the reply's shape are checked by the injected
 * `accept` function (wired to `guardReply` in `main/interactive.ts`) before this module sees it.
 */

/** The minimal IO surface the core's interactive loops depend on (`DiscoverIo` / `AssistantIo`). */
export interface InteractiveIo {
  write(text: string): void;
  question(prompt: string): Promise<string>;
}

/**
 * How the renderer should present a prompt:
 *  - `text` — a free answer box;
 *  - `confirm-brief` — the brief is shown; an answer box plus a one-click "yes";
 *  - `confirm-write` — the assistant wants to write to the instance; Confirm / Don't write buttons only.
 */
export type PromptKind = 'text' | 'confirm-brief' | 'confirm-write';

/**
 * The exact prompts the core asks before its confirmations. Kept as patterns over the core's own
 * text (the core is not changed for the desktop, FR-1); `interactive-session.test.ts` reads the core
 * sources and fails if either prompt drifts away from these patterns.
 */
export const CONFIRM_WRITE_PROMPT = /^Apply this build to your instance\?/;
export const CONFIRM_BRIEF_PROMPT = /^Confirm this brief\?/;

/** Classify a core prompt for presentation. Pure. */
export function promptKind(prompt: string): PromptKind {
  if (CONFIRM_WRITE_PROMPT.test(prompt)) return 'confirm-write';
  if (CONFIRM_BRIEF_PROMPT.test(prompt)) return 'confirm-brief';
  return 'text';
}

/** The only replies a `confirm-write` prompt accepts — what the two buttons send. */
export const CONFIRM_WRITE_REPLIES: readonly string[] = ['yes', 'no'];

/** Thrown into the core loop when the user closes or cancels the conversation. */
export class SessionCancelledError extends Error {
  constructor(reason = 'The conversation was closed.') {
    super(reason);
    this.name = 'SessionCancelledError';
  }
}

/** A validated reply, as returned by the injected `accept` check. */
export interface AcceptedReply {
  readonly sessionId: string;
  readonly answer: string;
}

/** The subset of `ipcMain` this module needs — injectable so tests need no Electron. */
export interface ReplyBus<E = unknown> {
  on(channel: string, listener: (event: E, ...args: unknown[]) => void): unknown;
  off(channel: string, listener: (event: E, ...args: unknown[]) => void): unknown;
}

/** What the session sends to the renderer. */
export interface SessionOutlet {
  log(sessionId: string, text: string): void;
  prompt(sessionId: string, prompt: string, kind: PromptKind): void;
  /** True once the renderer is gone; sends are skipped and the session cancels itself. */
  isDestroyed(): boolean;
}

export interface SessionDeps<E = unknown> {
  readonly sessionId: string;
  readonly replyChannel: string;
  readonly bus: ReplyBus<E>;
  readonly outlet: SessionOutlet;
  /** Sender + shape check for one reply; `null` drops it (the question stays open). */
  readonly accept: (event: E, args: readonly unknown[]) => AcceptedReply | null;
}

export interface InteractiveSession {
  readonly sessionId: string;
  readonly io: InteractiveIo;
  /** End the conversation: reject the pending question, remove its listener, drop later writes. */
  cancel(reason?: string): void;
  /** True after {@link cancel}. */
  readonly closed: boolean;
  /** True while a question is waiting for its reply (exposed for tests and diagnostics). */
  readonly waiting: boolean;
}

/** Create one conversation session bound to a session id and an outlet. */
export function createInteractiveSession<E>(deps: SessionDeps<E>): InteractiveSession {
  const { sessionId, replyChannel, bus, outlet, accept } = deps;
  let closed = false;
  let pending: { listener: (event: E, ...args: unknown[]) => void; reject: (error: Error) => void } | null =
    null;

  const settle = (): void => {
    if (pending === null) return;
    bus.off(replyChannel, pending.listener);
    pending = null;
  };

  const cancel = (reason?: string): void => {
    if (closed) return;
    closed = true;
    const waiting = pending;
    settle();
    waiting?.reject(new SessionCancelledError(reason));
  };

  const io: InteractiveIo = {
    write(text) {
      if (closed || outlet.isDestroyed()) return;
      outlet.log(sessionId, text);
    },
    question(prompt) {
      if (closed) return Promise.reject(new SessionCancelledError());
      if (outlet.isDestroyed()) {
        cancel('The window was closed.');
        return Promise.reject(new SessionCancelledError('The window was closed.'));
      }
      // The core loops are sequential; a second concurrent question would be a bug upstream.
      if (pending !== null) return Promise.reject(new Error('A question is already waiting for an answer.'));
      const kind = promptKind(prompt);
      return new Promise<string>((resolve, reject) => {
        const listener = (event: E, ...args: unknown[]): void => {
          const reply = accept(event, args);
          if (reply === null || reply.sessionId !== sessionId) return;
          if (kind === 'confirm-write' && !CONFIRM_WRITE_REPLIES.includes(reply.answer)) return;
          settle();
          resolve(reply.answer);
        };
        pending = { listener, reject };
        bus.on(replyChannel, listener);
        outlet.prompt(sessionId, prompt, kind);
      });
    },
  };

  return {
    sessionId,
    io,
    cancel,
    get closed() {
      return closed;
    },
    get waiting() {
      return pending !== null;
    },
  };
}

/**
 * The live sessions of one main process, keyed by id. Refuses a duplicate id (a renderer cannot
 * hijack a running conversation by reusing its id) and lets the window's teardown end everything.
 */
export class SessionRegistry {
  readonly #sessions = new Map<string, InteractiveSession>();

  /** Register a session; returns false (and registers nothing) if the id is already live. */
  add(session: InteractiveSession): boolean {
    if (this.#sessions.has(session.sessionId)) return false;
    this.#sessions.set(session.sessionId, session);
    return true;
  }

  has(sessionId: string): boolean {
    return this.#sessions.has(sessionId);
  }

  /** Cancel and forget one session. Returns whether it was live. */
  cancel(sessionId: string, reason?: string): boolean {
    const session = this.#sessions.get(sessionId);
    if (session === undefined) return false;
    session.cancel(reason);
    this.#sessions.delete(sessionId);
    return true;
  }

  /** Forget a session that ended on its own (no cancel needed). */
  remove(sessionId: string): void {
    this.#sessions.delete(sessionId);
  }

  /** Cancel every live session (window closed / app quitting). */
  cancelAll(reason?: string): void {
    for (const id of [...this.#sessions.keys()]) this.cancel(id, reason);
  }

  get size(): number {
    return this.#sessions.size;
  }
}
