/**
 * Tests for the shared LLM-provider resolver (spec 0021 FR-6, spec 0031): the `MPA_LLM_PROVIDER`
 * switch and the auto-detect order (API keys first, then a signed-in Claude Code / Codex). The
 * sign-in check is a fake, so no process, network or model construction is involved.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  type CliProvider,
  type SignInCheck,
  type SignInState,
  describeEgress,
  describeNoProvider,
  providerLabel,
  resolveLlmProvider,
} from './chat-model-select.ts';

/** A sign-in check answering from a table; records which CLIs were asked. */
function signIns(states: Partial<Record<CliProvider, SignInState>> = {}): SignInCheck & { asked: CliProvider[] } {
  const asked: CliProvider[] = [];
  const check = (provider: CliProvider): Promise<SignInState> => {
    asked.push(provider);
    return Promise.resolve(states[provider] ?? 'not-installed');
  };
  return Object.assign(check, { asked });
}

test('auto: prefers NVIDIA when NVIDIA_API_KEY is set, without asking any CLI', async () => {
  const check = signIns({ codex: 'signed-in' });
  const r = await resolveLlmProvider({ NVIDIA_API_KEY: 'nvapi-x', GEMINI_API_KEY: 'AIza-y' }, check);
  assert.equal(r.provider, 'nvidia');
  assert.deepEqual(check.asked, [], 'API keys decide first; no CLI is started');
});

test('auto: falls back to Google when only a Google key is set', async () => {
  assert.equal((await resolveLlmProvider({ GEMINI_API_KEY: 'AIza-y' }, signIns())).provider, 'google');
  assert.equal((await resolveLlmProvider({ GOOGLE_API_KEY: 'AIza-y' }, signIns())).provider, 'google');
});

test('auto (0031): no key → a signed-in Claude Code, then a signed-in Codex', async () => {
  assert.equal((await resolveLlmProvider({}, signIns({ 'claude-code': 'signed-in', codex: 'signed-in' }))).provider, 'claude-code');
  assert.equal((await resolveLlmProvider({}, signIns({ 'claude-code': 'signed-out', codex: 'signed-in' }))).provider, 'codex');
});

test('auto: no provider when no key is set and no CLI is signed in', async () => {
  const r = await resolveLlmProvider({}, signIns({ 'claude-code': 'signed-out' }));
  assert.equal(r.provider, null);
  assert.equal(r.reason, 'no-key');
});

test('explicit MPA_LLM_PROVIDER=google selects Google even when an NVIDIA key is present', async () => {
  const r = await resolveLlmProvider({ MPA_LLM_PROVIDER: 'google', NVIDIA_API_KEY: 'nvapi-x', GEMINI_API_KEY: 'AIza-y' }, signIns());
  assert.equal(r.provider, 'google');
});

test('explicit MPA_LLM_PROVIDER=nvidia selects NVIDIA even when a Google key is present', async () => {
  const r = await resolveLlmProvider({ MPA_LLM_PROVIDER: 'nvidia', NVIDIA_API_KEY: 'nvapi-x', GEMINI_API_KEY: 'AIza-y' }, signIns());
  assert.equal(r.provider, 'nvidia');
});

test('explicit provider is case/whitespace-insensitive', async () => {
  assert.equal((await resolveLlmProvider({ MPA_LLM_PROVIDER: '  GOOGLE ', GEMINI_API_KEY: 'AIza-y' }, signIns())).provider, 'google');
  assert.equal((await resolveLlmProvider({ MPA_LLM_PROVIDER: ' Codex', NVIDIA_API_KEY: 'k' }, signIns({ codex: 'signed-in' }))).provider, 'codex');
});

test('explicit google with no Google key → no provider, specific reason', async () => {
  const r = await resolveLlmProvider({ MPA_LLM_PROVIDER: 'google', NVIDIA_API_KEY: 'nvapi-x' }, signIns());
  assert.equal(r.provider, null);
  assert.equal(r.reason, 'requested-google-no-key');
});

test('explicit nvidia with no NVIDIA key → no provider, specific reason', async () => {
  const r = await resolveLlmProvider({ MPA_LLM_PROVIDER: 'nvidia', GEMINI_API_KEY: 'AIza-y' }, signIns());
  assert.equal(r.provider, null);
  assert.equal(r.reason, 'requested-nvidia-no-key');
});

test('explicit claude-code / codex (0031): signed in → selected even with an API key present', async () => {
  const check = signIns({ 'claude-code': 'signed-in' });
  const r = await resolveLlmProvider({ MPA_LLM_PROVIDER: 'claude-code', NVIDIA_API_KEY: 'nvapi-x' }, check);
  assert.equal(r.provider, 'claude-code');
  assert.deepEqual(check.asked, ['claude-code'], 'only the requested CLI is asked');
});

test('explicit claude-code signed out / codex not installed (0031) → a sign-in message, never a key prompt', async () => {
  const out = await resolveLlmProvider({ MPA_LLM_PROVIDER: 'claude-code' }, signIns({ 'claude-code': 'signed-out' }));
  assert.equal(out.provider, null);
  assert.equal(out.reason, 'requested-cli-signed-out');
  const outMsg = describeNoProvider(out);
  assert.match(outMsg, /Claude Code is not signed in/);
  assert.match(outMsg, /claude auth login/);
  assert.doesNotMatch(outMsg, /API_KEY/);

  const missing = await resolveLlmProvider({ MPA_LLM_PROVIDER: 'codex' }, signIns());
  assert.equal(missing.reason, 'requested-cli-not-installed');
  const missingMsg = describeNoProvider(missing);
  assert.match(missingMsg, /Codex is not installed/);
  assert.match(missingMsg, /codex login/);
  assert.doesNotMatch(missingMsg, /API_KEY/);
});

test('unknown MPA_LLM_PROVIDER → no provider, reason carries the raw value', async () => {
  const r = await resolveLlmProvider({ MPA_LLM_PROVIDER: 'openai', GEMINI_API_KEY: 'AIza-y' }, signIns());
  assert.equal(r.provider, null);
  assert.equal(r.reason, 'unknown-provider');
  assert.equal(r.requested, 'openai');
});

test('providerLabel is human-readable', () => {
  assert.equal(providerLabel('nvidia'), 'NVIDIA');
  assert.equal(providerLabel('google'), 'Google Gemini');
  assert.equal(providerLabel('claude-code'), 'Claude Code');
  assert.equal(providerLabel('codex'), 'Codex');
});

test('describeEgress (0031) names the company and the route', () => {
  assert.match(describeEgress('codex'), /OpenAI through your Codex sign-in.*ChatGPT plan/);
  assert.match(describeEgress('claude-code'), /Anthropic through your Claude Code sign-in.*Claude plan/);
  assert.match(describeEgress('nvidia'), /NVIDIA.*key/);
  assert.match(describeEgress('google'), /Google.*key/);
});

test('describeNoProvider names both key vars and the sign-in route for the auto no-key case', () => {
  const msg = describeNoProvider({ provider: null, reason: 'no-key' });
  assert.match(msg, /NVIDIA_API_KEY/);
  assert.match(msg, /GEMINI_API_KEY/);
  assert.match(msg, /Claude Code nor Codex is signed in/);
});

test('describeNoProvider echoes the unknown provider value', () => {
  const msg = describeNoProvider({ provider: null, reason: 'unknown-provider', requested: 'openai' });
  assert.match(msg, /openai/);
  for (const p of ['nvidia', 'google', 'claude-code', 'codex']) assert.match(msg, new RegExp(`"${p}"`));
});
