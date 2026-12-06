/**
 * Codex adapter tests (spec 0031) — every run goes through a fake process runner, so no Codex is
 * started: the transcript must arrive on stdin, the safety flags must be present, the API-key
 * variables must be gone from the child environment, the working folder must be empty while Codex
 * runs and deleted afterwards, and every bad reply must be an error the core degrades on.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, writeFileSync } from 'node:fs';

import type { ChatRequest } from '../../core/ports/chat-model.ts';
import type { ProcessRunner, RunOptions } from '../agent-cli/process-runner.ts';
import { CliRunError } from '../agent-cli/process-runner.ts';
import { AgentReplyError } from '../agent-cli/reply-contract.ts';
import { CodexChatModel, CodexCliError, checkCodexSignIn, createCodexChatModel } from './codex-chat-model.ts';

const request: ChatRequest = {
  messages: [
    { role: 'system', content: 'You help build modpacks.' },
    { role: 'user', content: 'Check sodium for 1.21.1 fabric' },
  ],
  tools: [{ name: 'resolve_mods', description: 'Resolve mods.', parameters: { type: 'object', properties: {} } }],
  toolChoice: 'auto',
};

const ENV = {
  PATH: '/bin',
  OPENAI_API_KEY: 'sk-test-placeholder',
  codex_api_key: 'placeholder',
  OPENAI_BASE_URL: 'https://example.invalid',
  NVIDIA_API_KEY: 'nvapi-placeholder',
  KEEP_ME: '1',
};

interface Seen {
  executable?: string;
  args?: readonly string[];
  options?: RunOptions;
  workExisted?: boolean;
  workEntries?: string[];
}

/** A fake `codex exec`: records the call and writes `reply` where `-o` points. */
function fakeCodex(reply: string | undefined, exitCode = 0): ProcessRunner & { seen: Seen } {
  const seen: Seen = {};
  const run: ProcessRunner = (executable, args, options) => {
    seen.executable = executable;
    seen.args = args;
    seen.options = options;
    const work = args[args.indexOf('-C') + 1] ?? '';
    seen.workExisted = existsSync(work);
    seen.workEntries = readdirSync(work);
    if (reply !== undefined) writeFileSync(args[args.indexOf('-o') + 1] ?? '', reply, 'utf8');
    return Promise.resolve({ exitCode, stdout: reply ?? '', stderr: 'user\n(echoed prompt)' });
  };
  return Object.assign(run, { seen });
}

function model(run: ProcessRunner): CodexChatModel {
  return new CodexChatModel({ executable: 'C:\\codex\\codex.exe', run, env: ENV });
}

test('codex: transcript on stdin, safety flags, stripped env, empty temp cwd removed afterwards', async () => {
  const run = fakeCodex(JSON.stringify({ message: 'Sodium fits.', tool_calls: [] }));
  const completion = await model(run).complete(request);
  assert.equal(completion.content, 'Sodium fits.');
  assert.equal(completion.finishReason, 'stop');

  const { args = [], options } = run.seen;
  assert.equal(run.seen.executable, 'C:\\codex\\codex.exe');
  assert.equal(args[0], 'exec');
  assert.equal(args.at(-1), '-', 'the prompt is read from stdin, never passed as an argument');
  for (const flag of ['--skip-git-repo-check', '--ephemeral', '--ignore-user-config', '--ignore-rules', '--output-schema', '-o']) {
    assert.ok(args.includes(flag), `missing ${flag}`);
  }
  assert.equal(args[args.indexOf('--sandbox') + 1], 'read-only');
  assert.ok(args.includes('approval_policy="never"'));
  for (const feature of ['shell_tool', 'unified_exec', 'apps', 'plugins', 'browser_use', 'computer_use']) {
    assert.ok(args.some((a, i) => a === feature && args[i - 1] === '--disable'), `feature ${feature} not disabled`);
  }
  assert.ok(!args.some((a) => a.includes('Check sodium')), 'no user text in the arguments');
  assert.match(options?.stdin ?? '', /Check sodium for 1\.21\.1 fabric/);
  assert.match(options?.stdin ?? '', /### resolve_mods/);

  const env = options?.env ?? {};
  for (const name of ['OPENAI_API_KEY', 'codex_api_key', 'OPENAI_BASE_URL', 'NVIDIA_API_KEY']) {
    assert.equal(name in env, false, `${name} must not reach Codex`);
  }
  assert.equal(env.KEEP_ME, '1');

  const work = args[args.indexOf('-C') + 1] ?? '';
  assert.equal(options?.cwd, work);
  assert.equal(run.seen.workExisted, true);
  assert.deepEqual(run.seen.workEntries, [], 'Codex sees an empty folder');
  assert.equal(existsSync(work), false, 'the temp folder is deleted afterwards');
  assert.ok(options !== undefined && options.timeoutMs > 0 && options.maxOutputBytes > 0, 'bounded run');
});

test('codex: a tool-call reply becomes port tool calls', async () => {
  const run = fakeCodex(JSON.stringify({ message: '', tool_calls: [{ name: 'resolve_mods', arguments_json: '{}' }] }));
  const completion = await model(run).complete(request);
  assert.equal(completion.finishReason, 'tool_calls');
  assert.equal(completion.toolCalls?.[0]?.name, 'resolve_mods');
});

test('codex: malformed or off-schema replies are errors, and the temp folder is still removed', async () => {
  for (const reply of ['not json', JSON.stringify({ message: 'x', tool_calls: [{ name: 'delete_world', arguments_json: '{}' }] })]) {
    const run = fakeCodex(reply);
    await assert.rejects(model(run).complete(request), AgentReplyError);
    const work = run.seen.args?.[run.seen.args.indexOf('-C') + 1] ?? '';
    assert.equal(existsSync(work), false);
  }
});

test('codex: a failed run says how to sign in and never echoes its output', async () => {
  const run = fakeCodex(undefined, 1);
  await assert.rejects(model(run).complete(request), (e: unknown) => {
    assert.ok(e instanceof CodexCliError);
    assert.match(e.message, /codex login/);
    assert.doesNotMatch(e.message, /echoed prompt/);
    return true;
  });
});

test('codex: a timeout from the runner propagates and the temp folder is removed', async () => {
  let work = '';
  const run: ProcessRunner = (_exe, args) => {
    work = args[args.indexOf('-C') + 1] ?? '';
    return Promise.reject(new CliRunError('timeout', 'No answer within 1 seconds.'));
  };
  await assert.rejects(model(run).complete(request), (e: unknown) => e instanceof CliRunError && e.reason === 'timeout');
  assert.equal(existsSync(work), false);
});

test('checkCodexSignIn: only a ChatGPT sign-in counts; missing CLI is not-installed', async () => {
  const status = (stdout: string, exitCode: number): ProcessRunner => (_e, args, options) => {
    assert.deepEqual(args, ['login', 'status']);
    assert.equal('OPENAI_API_KEY' in options.env, false, 'an API key in the environment never counts');
    return Promise.resolve({ exitCode, stdout, stderr: '' });
  };
  const base = { env: ENV, executable: 'codex.exe' };
  assert.equal(await checkCodexSignIn({ ...base, run: status('Logged in using ChatGPT', 0) }), 'signed-in');
  assert.equal(await checkCodexSignIn({ ...base, run: status('Logged in using an API key', 0) }), 'signed-out');
  assert.equal(await checkCodexSignIn({ ...base, run: status('Not logged in', 1) }), 'signed-out');
  assert.equal(await checkCodexSignIn({ ...base, run: () => Promise.reject(new CliRunError('timeout', 't')) }), 'signed-out');
  assert.equal(await checkCodexSignIn({ env: { PATH: '' } }), 'not-installed');
});

test('createCodexChatModel: not installed → a plain install-and-sign-in message', () => {
  assert.throws(() => createCodexChatModel({ env: { PATH: '' } }), /Codex is not installed.*codex login/);
});
