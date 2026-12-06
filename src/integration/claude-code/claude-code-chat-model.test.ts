/**
 * Claude Code adapter tests (spec 0031) — every run goes through a fake process runner, so no Claude
 * Code is started. The signed-out fixture is the JSON result Claude Code 2.1.282 really printed on
 * this machine with an expired sign-in (fields trimmed; no personal data).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync } from 'node:fs';

import type { ChatRequest } from '../../core/ports/chat-model.ts';
import type { ProcessRunner, RunOptions } from '../agent-cli/process-runner.ts';
import { CliRunError } from '../agent-cli/process-runner.ts';
import { AgentReplyError } from '../agent-cli/reply-contract.ts';
import {
  ClaudeCodeChatModel,
  ClaudeCodeCliError,
  checkClaudeCodeSignIn,
  claudeArgs,
  createClaudeCodeChatModel,
} from './claude-code-chat-model.ts';

const request: ChatRequest = {
  messages: [
    { role: 'system', content: 'You help build modpacks.' },
    { role: 'user', content: 'Will create work on neoforge 1.21.1?' },
  ],
  tools: [{ name: 'resolve_mods', description: 'Resolve mods.', parameters: { type: 'object', properties: {} } }],
  toolChoice: 'auto',
};

const ENV = {
  PATH: '/bin',
  ANTHROPIC_API_KEY: 'sk-ant-placeholder',
  anthropic_auth_token: 'placeholder',
  ANTHROPIC_BASE_URL: 'https://example.invalid',
  CLAUDE_CODE_USE_BEDROCK: '1',
  GEMINI_API_KEY: 'placeholder',
  KEEP_ME: '1',
};

/** Recorded with an expired sign-in (`claude -p --output-format json …`, 2.1.282). */
const SIGNED_OUT_RESULT = {
  type: 'result',
  subtype: 'success',
  is_error: true,
  terminal_reason: 'api_error',
  result: 'Failed to authenticate: OAuth session expired and could not be refreshed',
  total_cost_usd: 0,
  num_turns: 1,
};

function fakeClaude(stdout: string, exitCode = 0): ProcessRunner & { seen: { args?: readonly string[]; options?: RunOptions; cwdEntries?: string[] } } {
  const seen: { args?: readonly string[]; options?: RunOptions; cwdEntries?: string[] } = {};
  const run: ProcessRunner = (_exe, args, options) => {
    seen.args = args;
    seen.options = options;
    seen.cwdEntries = options.cwd !== undefined && existsSync(options.cwd) ? readdirSync(options.cwd) : undefined;
    return Promise.resolve({ exitCode, stdout, stderr: '' });
  };
  return Object.assign(run, { seen });
}

const success = (structured: unknown): string =>
  JSON.stringify({
    type: 'result',
    is_error: false,
    result: '',
    structured_output: structured,
    modelUsage: { 'claude-sonnet-x': {} },
    usage: { input_tokens: 100, output_tokens: 20 },
  });

function model(run: ProcessRunner): ClaudeCodeChatModel {
  return new ClaudeCodeChatModel({ executable: 'C:\\claude\\claude.exe', run, env: ENV });
}

test('claude-code: model-only flags, transcript on stdin, stripped env, empty temp cwd removed', async () => {
  const run = fakeClaude(success({ message: 'Yes, Create supports it.', tool_calls: [] }));
  const completion = await model(run).complete(request);
  assert.equal(completion.content, 'Yes, Create supports it.');
  assert.equal(completion.model, 'claude-sonnet-x');
  assert.deepEqual(completion.usage, { promptTokens: 100, completionTokens: 20, totalTokens: 120 });

  const args = run.seen.args ?? [];
  assert.equal(args[0], '-p');
  assert.equal(args[args.indexOf('--output-format') + 1], 'json');
  assert.deepEqual(JSON.parse(args[args.indexOf('--json-schema') + 1] ?? '{}').required, ['message', 'tool_calls']);
  assert.equal(args[args.indexOf('--tools') + 1], '', 'all built-in tools disabled');
  assert.equal(args[args.indexOf('--disallowedTools') + 1], 'mcp__*');
  assert.equal(args[args.indexOf('--setting-sources') + 1], '', 'no user/project settings');
  for (const flag of ['--strict-mcp-config', '--no-session-persistence', '--disable-slash-commands', '--system-prompt']) {
    assert.ok(args.includes(flag), `missing ${flag}`);
  }
  assert.ok(!args.some((a) => a.includes('Will create work')), 'no user text in the arguments');
  assert.match(run.seen.options?.stdin ?? '', /Will create work on neoforge 1\.21\.1\?/);

  const env = run.seen.options?.env ?? {};
  for (const name of ['ANTHROPIC_API_KEY', 'anthropic_auth_token', 'ANTHROPIC_BASE_URL', 'CLAUDE_CODE_USE_BEDROCK', 'GEMINI_API_KEY']) {
    assert.equal(name in env, false, `${name} must not reach Claude Code`);
  }
  assert.equal(env.KEEP_ME, '1');
  assert.deepEqual(run.seen.cwdEntries, [], 'Claude Code sees an empty folder');
  assert.equal(existsSync(run.seen.options?.cwd ?? ''), false, 'the temp folder is deleted afterwards');
});

test('claude-code: a tool-call reply becomes port tool calls; result text is a fallback', async () => {
  const calls = await model(fakeClaude(success({ message: '', tool_calls: [{ name: 'resolve_mods', arguments_json: '{}' }] }))).complete(request);
  assert.equal(calls.toolCalls?.[0]?.name, 'resolve_mods');
  const fromText = await model(
    fakeClaude(JSON.stringify({ is_error: false, result: '{"message":"ok","tool_calls":[]}' })),
  ).complete(request);
  assert.equal(fromText.content, 'ok');
});

test('claude-code: expired sign-in (real fixture) → a plain sign-in message', async () => {
  await assert.rejects(model(fakeClaude(JSON.stringify(SIGNED_OUT_RESULT), 1)).complete(request), (e: unknown) => {
    assert.ok(e instanceof ClaudeCodeCliError);
    assert.match(e.message, /not signed in.*claude auth login/);
    return true;
  });
});

test('claude-code: malformed output, off-schema reply and other is_error runs are errors', async () => {
  await assert.rejects(model(fakeClaude('garbage', 0)).complete(request), ClaudeCodeCliError);
  await assert.rejects(model(fakeClaude(success({ message: 1 }))).complete(request), AgentReplyError);
  await assert.rejects(model(fakeClaude(JSON.stringify({ is_error: false }))).complete(request), AgentReplyError);
  await assert.rejects(
    model(fakeClaude(JSON.stringify({ is_error: true, result: 'overloaded' }), 1)).complete(request),
    /could not answer/,
  );
});

test('claude-code: a timeout from the runner propagates and the temp folder is removed', async () => {
  let cwd = '';
  const run: ProcessRunner = (_e, _a, options) => {
    cwd = options.cwd ?? '';
    return Promise.reject(new CliRunError('timeout', 't'));
  };
  await assert.rejects(model(run).complete(request), (e: unknown) => e instanceof CliRunError && e.reason === 'timeout');
  assert.equal(existsSync(cwd), false);
});

test('claudeArgs passes a requested model and nothing user-written', () => {
  const args = claudeArgs({ ...request, model: 'sonnet' });
  assert.equal(args[args.indexOf('--model') + 1], 'sonnet');
});

test('checkClaudeCodeSignIn: JSON loggedIn decides; API-key env never counts; missing CLI', async () => {
  const status = (stdout: string, exitCode: number): ProcessRunner => (_e, args, options) => {
    assert.deepEqual(args, ['auth', 'status']);
    assert.equal('ANTHROPIC_API_KEY' in options.env, false);
    return Promise.resolve({ exitCode, stdout, stderr: '' });
  };
  const base = { env: ENV, executable: 'claude.exe' };
  assert.equal(await checkClaudeCodeSignIn({ ...base, run: status('{"loggedIn":true,"authMethod":"claude.ai"}', 0) }), 'signed-in');
  assert.equal(await checkClaudeCodeSignIn({ ...base, run: status('{"loggedIn":false,"authMethod":"none"}', 1) }), 'signed-out');
  assert.equal(await checkClaudeCodeSignIn({ ...base, run: status('not json', 1) }), 'signed-out');
  assert.equal(await checkClaudeCodeSignIn({ env: { PATH: '' } }), 'not-installed');
});

test('createClaudeCodeChatModel: not installed → a plain install-and-sign-in message', () => {
  assert.throws(() => createClaudeCodeChatModel({ env: { PATH: '' } }), /Claude Code is not installed.*claude auth login/);
});
