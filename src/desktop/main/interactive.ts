/**
 * IPC-backed interactive IO (spec 0022, T-0022-10) for the conversational capabilities (discover,
 * assistant). It binds the Electron-free session in `../interactive-session.ts` to the real
 * `ipcMain` and `WebContents`: `write` streams a line to the renderer (`LOG_EVENT`); `question`
 * sends a `PROMPT_EVENT` and resolves with the user's `REPLY_EVENT`. The result is structurally the
 * core's `DiscoverIo`/`AssistantIo`, so those loops run unchanged.
 *
 * The reply is untrusted input like any other IPC payload: it is only accepted from the app's own
 * top-level renderer frame and only when it is a `(string, string)` pair within the size caps
 * (FR-3) — `guardReply` below. Anything else is logged and dropped; the pending question simply
 * stays unanswered rather than resolving with an attacker-chosen value. Cancelling the session
 * removes the pending reply listener, so a closed screen leaves nothing registered on `ipcMain`.
 */
import { ipcMain, type IpcMainEvent, type WebContents } from 'electron';
import { LOG_EVENT, PROMPT_EVENT, REPLY_EVENT } from '../shared/ipc-contract.ts';
import type { RendererTrust } from '../shared/ipc-guard.ts';
import {
  type InteractiveIo,
  type InteractiveSession,
  createInteractiveSession,
} from '../interactive-session.ts';
import { guardReply } from './guard.ts';

export type { InteractiveIo };

/** Start one conversation session bound to a renderer + session id. */
export function startIpcSession(sender: WebContents, sessionId: string, trust: RendererTrust): InteractiveSession {
  return createInteractiveSession<IpcMainEvent>({
    sessionId,
    replyChannel: REPLY_EVENT,
    bus: ipcMain,
    accept: (event, args) => guardReply(event, REPLY_EVENT, args, trust),
    outlet: {
      log: (id, text) => sender.send(LOG_EVENT, id, text),
      prompt: (id, prompt, kind) => sender.send(PROMPT_EVENT, id, prompt, kind),
      isDestroyed: () => sender.isDestroyed(),
    },
  });
}

/** The bare IO of a fresh session (kept for callers that do not need to cancel). */
export function createIpcIo(sender: WebContents, sessionId: string, trust: RendererTrust): InteractiveIo {
  return startIpcSession(sender, sessionId, trust).io;
}
