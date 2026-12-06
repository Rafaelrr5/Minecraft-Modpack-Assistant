/**
 * `assistant` CLI tests (spec 0017, T-0017-10): argument parsing and the missing-key fallback —
 * the two pieces that decide how the session is wired. The session loop itself is exhaustively
 * covered in core (offline); here we only prove the adapter maps flags and degrades without a key,
 * so no network or readline is touched.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { parseAssistantArgs, selectChatModel } from './assistant.ts';
import { helpText } from './help.ts';
import type { ChatModel } from '../../core/index.ts';
import type { SignInCheck } from './chat-model-select.ts';

const stubModel: ChatModel = {
  id: 'stub',
  complete: () => Promise.resolve({ content: '', model: 'stub', finishReason: 'stop' }),
};

/** No CLI is ever started in these tests: nothing is installed. */
const noCli: SignInCheck = () => Promise.resolve('not-installed');
const nvidiaOnly = (create: () => ChatModel) => ({ factories: { nvidia: create }, checkSignIn: noCli });

test('parseAssistantArgs maps --expert/--instance/--no-llm', () => {
  const o = parseAssistantArgs(['--expert', '--instance', '/games/inst', '--no-llm']);
  assert.equal(o.expert, true);
  assert.equal(o.instancePath, '/games/inst');
  assert.equal(o.noLlm, true);
});

test('parseAssistantArgs defaults to beginner, LLM on, no instance', () => {
  const o = parseAssistantArgs([]);
  assert.equal(o.expert, false);
  assert.equal(o.noLlm, false);
  assert.equal(o.instancePath, undefined);
});

test('selectChatModel falls back (and constructs nothing) when no API key is set', async () => {
  let constructed = false;
  const choice = await selectChatModel(
    {},
    {},
    nvidiaOnly(() => {
      constructed = true;
      return stubModel;
    }),
  );
  assert.equal(choice.chatModel, undefined);
  assert.equal(constructed, false, 'must not try to construct a model without a key');
  assert.match(choice.note.toLowerCase(), /deterministic/);
});

test('selectChatModel uses the model when a key is present', async () => {
  const choice = await selectChatModel({}, { NVIDIA_API_KEY: 'nvapi-x' }, nvidiaOnly(() => stubModel));
  assert.equal(choice.chatModel, stubModel);
});

test('selectChatModel honors --no-llm even with a key present', async () => {
  const choice = await selectChatModel({ noLlm: true }, { NVIDIA_API_KEY: 'nvapi-x' }, nvidiaOnly(() => stubModel));
  assert.equal(choice.chatModel, undefined);
  assert.match(choice.note.toLowerCase(), /deterministic|no-llm|disabled/);
});

test('selectChatModel degrades gracefully if model construction throws', async () => {
  const choice = await selectChatModel(
    {},
    { NVIDIA_API_KEY: 'nvapi-x' },
    nvidiaOnly(() => {
      throw new Error('bad config');
    }),
  );
  assert.equal(choice.chatModel, undefined);
  assert.match(choice.note.toLowerCase(), /deterministic|could not/);
});

const googleStub: ChatModel = {
  id: 'google',
  complete: () => Promise.resolve({ content: '', model: 'gemini', finishReason: 'stop' }),
};

const both = { factories: { nvidia: () => stubModel, google: () => googleStub }, checkSignIn: noCli };

test('selectChatModel (0021) auto-selects Google when only a Google key is present', async () => {
  const choice = await selectChatModel({}, { GEMINI_API_KEY: 'AIza-y' }, both);
  assert.equal(choice.chatModel, googleStub);
  assert.match(choice.note, /Google/);
});

test('selectChatModel (0021) honors MPA_LLM_PROVIDER=google over a present NVIDIA key', async () => {
  const choice = await selectChatModel(
    {},
    { MPA_LLM_PROVIDER: 'google', NVIDIA_API_KEY: 'nvapi-x', GEMINI_API_KEY: 'AIza-y' },
    both,
  );
  assert.equal(choice.chatModel, googleStub);
});

test('selectChatModel (0021) degrades on an unknown MPA_LLM_PROVIDER', async () => {
  const choice = await selectChatModel({}, { MPA_LLM_PROVIDER: 'openai', NVIDIA_API_KEY: 'nvapi-x' }, both);
  assert.equal(choice.chatModel, undefined);
  assert.match(choice.note.toLowerCase(), /deterministic/);
});

const codexStub: ChatModel = {
  id: 'codex',
  complete: () => Promise.resolve({ content: '', model: 'codex', finishReason: 'stop' }),
};

test('selectChatModel (0031) uses a signed-in Codex with no key and says where messages go', async () => {
  const choice = await selectChatModel({}, {}, {
    factories: { codex: () => codexStub },
    checkSignIn: (p) => Promise.resolve(p === 'codex' ? 'signed-in' : 'signed-out'),
  });
  assert.equal(choice.chatModel, codexStub);
  assert.match(choice.note, /Codex/);
  assert.match(choice.note, /OpenAI through your Codex sign-in/);
});

test('selectChatModel (0031) MPA_LLM_PROVIDER=claude-code signed out → deterministic, sign-in hint', async () => {
  const choice = await selectChatModel({}, { MPA_LLM_PROVIDER: 'claude-code' }, {
    factories: {
      'claude-code': () => {
        throw new Error('must not construct when signed out');
      },
    },
    checkSignIn: () => Promise.resolve('signed-out'),
  });
  assert.equal(choice.chatModel, undefined);
  assert.match(choice.note, /claude auth login/);
  assert.match(choice.note, /deterministic mode/);
});

test('help lists the assistant command', () => {
  assert.match(helpText(), /\n\s*assistant\b/);
});

test('help lists every MPA_LLM_PROVIDER value, including the sign-in ones (0031)', () => {
  assert.match(helpText(), /MPA_LLM_PROVIDER=nvidia \| google \| claude-code \| codex/);
});
