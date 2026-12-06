/**
 * Tests for the desktop's conversational services (spec 0022, T-0022-10 / FR-7, AC-5). No network
 * and no keys: the environment is a plain object, the chat model is scripted, and the factories
 * that would build a real model throw if they are ever called when they should not be.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import type { ChatModel } from '../core/index.ts';
import {
  ScriptedChatModel,
  fakeInstanceFs,
  fakePackFormat,
  noopLogger,
  says,
  toolCalls,
} from '../core/assistant/__fixtures__/fakes.ts';
import { FakeProvider } from '../core/orchestration/__fixtures__/fake-provider.ts';
import { fakeLoaderVersions } from '../core/orchestration/__fixtures__/fake-loader-versions.ts';
import { createInteractiveServices, EXIT_CANCELLED, type InteractivePorts } from './interactive-services.ts';
import { type InteractiveIo, SessionCancelledError, createInteractiveSession } from './interactive-session.ts';

const mustNotBuild = (): ChatModel => {
  throw new Error('a chat model must not be constructed here');
};

const allMustNotBuild = { nvidia: mustNotBuild, google: mustNotBuild, 'claude-code': mustNotBuild, codex: mustNotBuild };

function ports(over: Partial<InteractivePorts> = {}): Partial<InteractivePorts> {
  return {
    provider: new FakeProvider([{ slug: 'mod-a', projectId: 'pA' }]),
    loaderVersions: fakeLoaderVersions({ versions: { 'neoforge@1.21.1': '21.1.62' } }),
    instanceFs: fakeInstanceFs(),
    packFormat: fakePackFormat,
    logger: noopLogger,
    env: {},
    factories: allMustNotBuild,
    // No real CLI is ever asked: nothing is installed unless a test says so.
    checkSignIn: () => Promise.resolve('not-installed'),
    ...over,
  };
}

/** An IO that answers from a queue; when it runs dry it behaves like a closed window. */
function scriptedIo(answers: string[]): InteractiveIo & { writes: string[]; asked: string[] } {
  const writes: string[] = [];
  const asked: string[] = [];
  return {
    writes,
    asked,
    write: (text) => writes.push(text),
    question(prompt) {
      asked.push(prompt);
      const next = answers.shift();
      return next === undefined ? Promise.reject(new SessionCancelledError()) : Promise.resolve(next);
    },
  };
}

test('assistantInfo with no key: no provider, a clear reason, and nothing constructed', async () => {
  const info = await createInteractiveServices(ports()).assistantInfo();
  assert.equal(info.provider, null);
  assert.match(info.note, /No LLM provider key is set/);
});

test('assistantInfo names the provider the MPA_LLM_PROVIDER selector would pick, without building it', async () => {
  const google = await createInteractiveServices(ports({ env: { GEMINI_API_KEY: 'test-placeholder' } })).assistantInfo();
  assert.equal(google.provider, 'google');
  assert.equal(google.providerLabel, 'Google Gemini');
  assert.equal(google.access, 'key');
  assert.match(google.egress ?? '', /Google/);
  const forced = await createInteractiveServices(
    ports({ env: { MPA_LLM_PROVIDER: 'nvidia', GEMINI_API_KEY: 'test-placeholder' } }),
  ).assistantInfo();
  assert.equal(forced.provider, null, 'an explicit provider without its key is not silently swapped');
  assert.match(forced.note, /NVIDIA_API_KEY is not set/);
});

test('assistant with no key degrades to guided questions and says so (AC-5)', async () => {
  const io = scriptedIo(['a cozy magic pack']);
  const result = await createInteractiveServices(ports()).assistant({}, io);
  assert.equal(result.exitCode, EXIT_CANCELLED, 'the scripted IO closed the conversation');
  assert.equal(result.data?.mode, 'deterministic');
  assert.match(result.output, /No LLM provider key is set/);
  assert.match(result.output, /deterministic mode/);
  assert.ok(io.writes.every((w) => w.endsWith('\n')), 'each line streams as a whole line');
});

test('noLlm runs without a model even when a key is configured', async () => {
  const io = scriptedIo([]);
  const result = await createInteractiveServices(ports({ env: { NVIDIA_API_KEY: 'test-placeholder' } })).assistant(
    { noLlm: true },
    io,
  );
  assert.equal(result.data?.mode, 'deterministic');
  assert.match(result.output, /Language model disabled/);
});

function applyScript(): ScriptedChatModel {
  return new ScriptedChatModel([
    toolCalls({
      name: 'build_brief',
      args: { theme: 'tech', minecraftVersion: '1.21.1', loader: 'neoforge', distribution: 'singleplayer' },
    }),
    toolCalls({ name: 'resolve_mods', args: { include: ['mod-a'] } }),
    toolCalls({ name: 'predict_requirements', args: { target: 'client' } }),
    toolCalls({ name: 'plan_build', args: {} }),
    toolCalls({ name: 'apply_build', args: {} }),
    says('Done with that step.'),
  ]);
}

/**
 * Drive the assistant over the real session layer with a fake bus, answering each prompt the way
 * the screen would: free text for chat turns, a button value for the write confirmation.
 */
async function runOverChannel(confirmAnswers: string[]) {
  const instanceFs = fakeInstanceFs();
  const listeners = new Set<(event: unknown, ...args: unknown[]) => void>();
  const bus = {
    on: (_c: string, l: (event: unknown, ...args: unknown[]) => void) => listeners.add(l),
    off: (_c: string, l: (event: unknown, ...args: unknown[]) => void) => listeners.delete(l),
  };
  const emit = (answer: string): void => {
    for (const l of [...listeners]) l({}, 'a1', answer);
  };
  const chat = ['build it and apply it', 'quit'];
  const kinds: string[] = [];
  const session = createInteractiveSession({
    sessionId: 'a1',
    replyChannel: 'mpa:reply',
    bus,
    accept: (_e, args) => ({ sessionId: String(args[0]), answer: String(args[1]) }),
    outlet: {
      log: () => undefined,
      prompt: (_id, _prompt, kind) => {
        kinds.push(kind);
        setImmediate(() => {
          if (kind === 'confirm-write') {
            // Everything but the button values is ignored; the first button value answers it.
            for (const answer of confirmAnswers.splice(0)) emit(answer);
          } else {
            const next = chat.shift();
            if (next !== undefined) emit(next);
          }
        });
      },
      isDestroyed: () => false,
    },
  });
  const result = await createInteractiveServices(
    ports({ instanceFs, env: { NVIDIA_API_KEY: 'test-placeholder' }, factories: { ...allMustNotBuild, nvidia: () => applyScript() } }),
  ).assistant({ instancePath: '/tmp/inst' }, session.io);
  return { result, instanceFs, kinds, listeners };
}

test('the assistant write gate is the on-screen Confirm: typed text is ignored, "no" writes nothing', async () => {
  const { result, instanceFs, kinds, listeners } = await runOverChannel(['y', 'apply it', 'no']);
  assert.equal(result.data?.mode, 'llm');
  assert.ok(kinds.includes('confirm-write'), 'the apply was presented as a confirmation');
  assert.equal(result.data?.confirmedApply, false);
  assert.equal(instanceFs.applies.length, 0, 'nothing written without Confirm');
  assert.equal(listeners.size, 0, 'no reply listener left after the session ended');
  assert.match(result.output, /send your messages to the configured LLM provider/, 'egress disclosed in-session too');
});

test('pressing Confirm applies through the guarded instance writer, once', async () => {
  const { result, instanceFs } = await runOverChannel(['yes']);
  assert.equal(result.data?.confirmedApply, true);
  assert.equal(instanceFs.applies.length, 1);
  assert.equal(instanceFs.applies[0]?.options.confirm, true);
});

test('assistantInfo (0031) with only a Codex sign-in: names OpenAI and the sign-in route, builds nothing', async () => {
  const asked: string[] = [];
  const info = await createInteractiveServices(
    ports({
      checkSignIn: (p) => {
        asked.push(p);
        return Promise.resolve(p === 'codex' ? 'signed-in' : 'signed-out');
      },
    }),
  ).assistantInfo();
  assert.equal(info.provider, 'codex');
  assert.equal(info.providerLabel, 'Codex');
  assert.equal(info.access, 'sign-in');
  assert.match(info.egress ?? '', /OpenAI through your Codex sign-in \(your ChatGPT plan's limits apply\)/);
  assert.match(info.note, /signed in/);
  assert.deepEqual(asked.sort(), ['claude-code', 'codex']);
});

test('assistantInfo (0031) with Claude Code requested but signed out: a sign-in message, no key prompt', async () => {
  const info = await createInteractiveServices(
    ports({ env: { MPA_LLM_PROVIDER: 'claude-code' }, checkSignIn: () => Promise.resolve('signed-out') }),
  ).assistantInfo();
  assert.equal(info.provider, null);
  assert.match(info.note, /claude auth login/);
  assert.doesNotMatch(info.note, /API_KEY/);
});
