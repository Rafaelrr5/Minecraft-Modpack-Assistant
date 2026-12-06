/**
 * Tests for the conversation channel (spec 0022, T-0022-10 / FR-6) — no Electron: `ipcMain` is
 * replaced by a fake bus that counts listeners, so "closing a conversation leaves nothing behind"
 * is asserted directly, not inferred.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  type AcceptedReply,
  type PromptKind,
  CONFIRM_BRIEF_PROMPT,
  CONFIRM_WRITE_PROMPT,
  SessionCancelledError,
  SessionRegistry,
  createInteractiveSession,
  promptKind,
} from './interactive-session.ts';
import { createInteractiveServices, EXIT_CANCELLED } from './interactive-services.ts';

const REPLY = 'mpa:reply';

/** A stand-in for `ipcMain`: records listeners per channel and lets the test emit replies. */
class FakeBus {
  readonly listeners = new Map<string, Set<(event: unknown, ...args: unknown[]) => void>>();
  on(channel: string, listener: (event: unknown, ...args: unknown[]) => void): void {
    if (!this.listeners.has(channel)) this.listeners.set(channel, new Set());
    this.listeners.get(channel)?.add(listener);
  }
  off(channel: string, listener: (event: unknown, ...args: unknown[]) => void): void {
    this.listeners.get(channel)?.delete(listener);
  }
  count(channel = REPLY): number {
    return this.listeners.get(channel)?.size ?? 0;
  }
  emit(event: unknown, ...args: unknown[]): void {
    for (const listener of [...(this.listeners.get(REPLY) ?? [])]) listener(event, ...args);
  }
}

interface Sent {
  readonly logs: string[];
  readonly prompts: { prompt: string; kind: PromptKind }[];
}

/** Trusted events carry `{ trusted: true }`; the fake `accept` mirrors guardReply's (id, answer) check. */
const accept = (event: unknown, args: readonly unknown[]): AcceptedReply | null => {
  if ((event as { trusted?: boolean } | null)?.trusted !== true) return null;
  const [sessionId, answer] = args;
  if (typeof sessionId !== 'string' || typeof answer !== 'string' || answer.length === 0) return null;
  return { sessionId, answer };
};
const TRUSTED = { trusted: true };

function setup(sessionId = 's1', onPrompt?: (prompt: string, kind: PromptKind) => void) {
  const bus = new FakeBus();
  const sent: Sent = { logs: [], prompts: [] };
  let destroyed = false;
  const session = createInteractiveSession({
    sessionId,
    replyChannel: REPLY,
    bus,
    accept,
    outlet: {
      log: (_id, text) => sent.logs.push(text),
      prompt: (_id, prompt, kind) => {
        sent.prompts.push({ prompt, kind });
        onPrompt?.(prompt, kind);
      },
      isDestroyed: () => destroyed,
    },
  });
  return { bus, sent, session, destroy: () => (destroyed = true) };
}

test('a question adds exactly one reply listener and removes it once answered', async () => {
  const { bus, sent, session } = setup();
  session.io.write('hello\n');
  const answer = session.io.question('What pack? ');
  assert.equal(bus.count(), 1);
  assert.equal(session.waiting, true);
  assert.deepEqual(sent.prompts, [{ prompt: 'What pack? ', kind: 'text' }]);

  bus.emit(TRUSTED, 'other-session', 'not for me');
  bus.emit({ trusted: false }, 's1', 'from a foreign frame');
  assert.equal(bus.count(), 1, 'foreign and mismatched replies leave the question open');

  bus.emit(TRUSTED, 's1', 'a cozy pack');
  assert.equal(await answer, 'a cozy pack');
  assert.equal(bus.count(), 0, 'no listener left behind after the answer');
  assert.deepEqual(sent.logs, ['hello\n']);
});

test('cancel rejects the pending question, removes its listener, and ends the session for good', async () => {
  const { bus, sent, session } = setup();
  const answer = session.io.question('What pack? ');
  assert.equal(bus.count(), 1);

  session.cancel('closed by the test');
  await assert.rejects(answer, SessionCancelledError);
  assert.equal(bus.count(), 0, 'cancel removed the reply listener');
  assert.equal(session.closed, true);

  await assert.rejects(session.io.question('Another? '), SessionCancelledError);
  assert.equal(bus.count(), 0, 'a question after cancel never registers a listener');
  session.io.write('dropped');
  assert.deepEqual(sent.logs, [], 'writes after cancel are dropped');
  session.cancel(); // idempotent
});

test('a closed window cancels instead of waiting forever', async () => {
  const { bus, session, destroy } = setup();
  destroy();
  await assert.rejects(session.io.question('Anyone there? '), SessionCancelledError);
  assert.equal(bus.count(), 0);
  assert.equal(session.closed, true);
});

test('a write confirmation accepts only the two button answers, never typed text', async () => {
  const { bus, sent, session } = setup();
  const answer = session.io.question('Apply this build to your instance? [y/N] ');
  assert.equal(sent.prompts[0]?.kind, 'confirm-write');
  bus.emit(TRUSTED, 's1', 'y');
  bus.emit(TRUSTED, 's1', 'sure, go ahead');
  assert.equal(session.waiting, true, 'free text cannot stand in for Confirm');
  bus.emit(TRUSTED, 's1', 'yes');
  assert.equal(await answer, 'yes');
  assert.equal(bus.count(), 0);
});

test('prompts are classified for presentation', () => {
  assert.equal(promptKind('Apply this build to your instance? [y/N] '), 'confirm-write');
  assert.equal(promptKind('Confirm this brief? Type "yes", or tell me what to change: '), 'confirm-brief');
  assert.equal(promptKind('you: '), 'text');
});

test('the confirmation patterns still match the core prompts word for word (drift guard)', async () => {
  const read = (relative: string): Promise<string> =>
    readFile(resolve(dirname(fileURLToPath(import.meta.url)), '../..', relative), 'utf8');
  const session = await read('src/core/assistant/session.ts');
  const apply = /io\.question\('([^']+)'\)/.exec(session.slice(session.indexOf('apply_build')));
  assert.ok(apply, 'the assistant still asks before apply_build');
  assert.match(apply[1] ?? '', CONFIRM_WRITE_PROMPT);
  const discover = await read('src/cli/commands/discover.ts');
  const confirm = /io\.question\('(Confirm this brief\?[^']*)'\)/.exec(discover);
  assert.ok(confirm, 'discover still asks to confirm the brief');
  assert.match(confirm[1] ?? '', CONFIRM_BRIEF_PROMPT);
});

test('the registry refuses a duplicate id and cancels everything on teardown', async () => {
  const registry = new SessionRegistry();
  const a = setup('a');
  const b = setup('b');
  assert.equal(registry.add(a.session), true);
  assert.equal(registry.add(setup('a').session), false, 'a live id cannot be reused');
  assert.equal(registry.add(b.session), true);
  const pending = a.session.io.question('? ');
  registry.cancelAll('window closed');
  await assert.rejects(pending, SessionCancelledError);
  assert.equal(a.bus.count(), 0);
  assert.equal(registry.size, 0);
  assert.equal(registry.cancel('a'), false, 'already gone');
});

// --- The real Discover loop over the channel ------------------------------------------------

test('Discover runs its real loop over the channel and returns the confirmed brief', async () => {
  const answers = ['fabric, 1.21.1, just me, 6gb, exploration, normal', 'none', 'yes'];
  const ref: { bus?: FakeBus } = {};
  const { bus, sent, session } = setup('d1', () => {
    const next = answers.shift();
    // Reply asynchronously, as the renderer would.
    if (next !== undefined) setImmediate(() => ref.bus?.emit(TRUSTED, 'd1', next));
  });
  ref.bus = bus;
  const services = createInteractiveServices();
  const result = await services.discover({}, session.io);

  assert.equal(result.exitCode, 0);
  assert.equal(result.data?.brief?.loader.family, 'fabric');
  assert.equal(result.data?.brief?.minecraftVersion.raw, '1.21.1');
  assert.ok(sent.prompts.some((p) => p.kind === 'confirm-brief'), 'the brief was offered for confirmation');
  assert.match(result.output, /Modpack Brief/);
  assert.match(result.output, /Nothing is written to disk/);
  assert.equal(bus.count(), 0);
});

test('closing Discover mid-conversation ends it cleanly: exit 130, no listener left', async () => {
  const ref: { session?: ReturnType<typeof setup>['session'] } = {};
  const { bus, session } = setup('d2', () => setImmediate(() => ref.session?.cancel()));
  ref.session = session;
  const result = await createInteractiveServices().discover({}, session.io);
  assert.equal(result.exitCode, EXIT_CANCELLED);
  assert.equal(result.data?.cancelled, true);
  assert.equal(result.data?.brief, undefined);
  assert.equal(bus.count(), 0);
});
