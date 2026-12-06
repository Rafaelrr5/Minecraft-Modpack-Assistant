/**
 * Tests for the shared pieces of the sign-in adapters (spec 0031): the reply envelope schema, the
 * one-prompt transcript, reply validation, env stripping, executable lookup, and the real bounded
 * process runner (driven with this Node binary, so no agent CLI is ever started).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import type { ChatRequest } from '../../core/ports/chat-model.ts';
import { findAgentCli } from './find-executable.ts';
import { CliRunError, spawnProcess } from './process-runner.ts';
import { AgentReplyError, envWithout, parseReplyText, renderPrompt, replySchema, toCompletion } from './reply-contract.ts';

const request: ChatRequest = {
  messages: [
    { role: 'system', content: 'You help build modpacks.' },
    { role: 'user', content: 'A cozy farming pack for 1.21.1 on Fabric' },
    { role: 'assistant', content: '', toolCalls: [{ id: 'c1', name: 'build_brief', arguments: '{"theme":"cozy"}' }] },
    { role: 'tool', toolCallId: 'c1', name: 'build_brief', content: 'brief ok' },
  ],
  tools: [
    { name: 'build_brief', description: 'Assemble a brief.', parameters: { type: 'object', properties: { theme: { type: 'string' } } } },
    { name: 'resolve_mods', description: 'Resolve mods.', parameters: { type: 'object', properties: {} } },
  ],
  toolChoice: 'auto',
};

test('replySchema: strict envelope with the tool names as an enum; no tool_calls without tools', () => {
  const schema = replySchema(request) as { required: string[]; properties: Record<string, { items?: { properties: { name: { enum: string[] } } } }> };
  assert.deepEqual(schema.required, ['message', 'tool_calls']);
  assert.deepEqual(schema.properties.tool_calls?.items?.properties.name.enum, ['build_brief', 'resolve_mods']);
  const plain = replySchema({ messages: request.messages }) as { required: string[] };
  assert.deepEqual(plain.required, ['message']);
  assert.deepEqual((replySchema({ ...request, toolChoice: 'none' }) as { required: string[] }).required, ['message']);
});

test('renderPrompt: model-only framing, app instructions, tool catalog and the whole transcript', () => {
  const prompt = renderPrompt(request);
  assert.match(prompt, /You are NOT a coding agent/);
  assert.match(prompt, /## Instructions from the app\nYou help build modpacks\./);
  assert.match(prompt, /### build_brief\nAssemble a brief\./);
  assert.match(prompt, /\[user\]\nA cozy farming pack/);
  assert.match(prompt, /- build_brief \(id c1\): \{"theme":"cozy"\}/);
  assert.match(prompt, /\[result of tool call c1 \(build_brief\)\]\nbrief ok/);
  assert.match(renderPrompt({ ...request, toolChoice: 'required' }), /MUST request at least one tool call/);
});

test('toCompletion: plain answer and tool calls map to the port shape', () => {
  const plain = toCompletion({ message: 'Hello!', tool_calls: [] }, request, 'm');
  assert.deepEqual(plain, { content: 'Hello!', model: 'm', finishReason: 'stop' });
  const call = toCompletion({ message: '', tool_calls: [{ name: 'resolve_mods', arguments_json: '{}' }] }, request, 'm');
  assert.equal(call.finishReason, 'tool_calls');
  assert.equal(call.toolCalls?.length, 1);
  assert.equal(call.toolCalls?.[0]?.name, 'resolve_mods');
  assert.equal(call.toolCalls?.[0]?.arguments, '{}');
  assert.match(call.toolCalls?.[0]?.id ?? '', /^call_/);
});

test('toCompletion: every envelope violation is an AgentReplyError', () => {
  const bad: unknown[] = [
    null,
    [],
    { tool_calls: [] },
    { message: 'x', tool_calls: 'nope' },
    { message: 'x', tool_calls: [{ name: 'rm_rf', arguments_json: '{}' }] },
    { message: 'x', tool_calls: [{ name: 'resolve_mods' }] },
    { message: 'x', tool_calls: [{ name: 'resolve_mods', arguments_json: '{oops' }] },
    { message: 'x', tool_calls: [{ name: 'resolve_mods', arguments_json: '[1]' }] },
  ];
  for (const reply of bad) assert.throws(() => toCompletion(reply, request, 'm'), AgentReplyError, JSON.stringify(reply));
  assert.throws(
    () => toCompletion({ message: 'x', tool_calls: [{ name: 'resolve_mods', arguments_json: '{}' }] }, { messages: [] }, 'm'),
    /not allowed/,
  );
  assert.throws(() => parseReplyText('not json', request, 'm'), AgentReplyError);
});

test('envWithout drops names case-insensitively and keeps the rest', () => {
  const env = envWithout({ OPENAI_API_KEY: 'k', Openai_Api_Key: 'k2', PATH: '/bin', HOME: '/h' }, ['OPENAI_API_KEY']);
  assert.deepEqual(env, { PATH: '/bin', HOME: '/h' });
});

test('findAgentCli: Windows prefers the .exe, follows an npm shim to the native binary, never returns a .cmd', () => {
  const files = new Set([
    'C:\\a\\claude.exe',
    'C:\\npm\\codex.cmd',
    'C:\\npm\\node_modules\\@openai\\codex\\node_modules\\@openai\\codex-win32-x64\\vendor\\x86_64-pc-windows-msvc\\bin\\codex.exe',
    'C:\\npm2\\claude.cmd',
    'C:\\npm2\\node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe',
  ]);
  const opts = (path: string) => ({ env: { Path: path }, platform: 'win32' as const, arch: 'x64', exists: (f: string) => files.has(f) });
  assert.equal(findAgentCli('claude', opts('C:\\a;C:\\npm')), 'C:\\a\\claude.exe');
  assert.equal(findAgentCli('claude', opts('C:\\npm2')), 'C:\\npm2\\node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe');
  assert.match(findAgentCli('codex', opts('C:\\a;C:\\npm')) ?? '', /codex\.exe$/);
  assert.equal(findAgentCli('codex', opts('C:\\a')), undefined, 'not installed');
  const posix = findAgentCli('codex', { env: { PATH: '/x:/usr/bin' }, platform: 'linux', exists: (f) => f === '/usr/bin/codex' });
  assert.equal(posix, '/usr/bin/codex');
});

const node = process.execPath;
const baseRun = { env: process.env, timeoutMs: 10_000, maxOutputBytes: 1024 * 1024 };

test('spawnProcess: stdin in, stdout/stderr/exit code out, no shell (metacharacters stay literal)', async () => {
  const script = "let d='';process.stdin.on('data',c=>d+=c).on('end',()=>{process.stdout.write('got:'+d);process.stderr.write('e');process.exit(3)})";
  const r = await spawnProcess(node, ['-e', script], { ...baseRun, stdin: 'hello & echo pwned | "x"' });
  assert.equal(r.stdout, 'got:hello & echo pwned | "x"');
  assert.equal(r.stderr, 'e');
  assert.equal(r.exitCode, 3);
});

test('spawnProcess: a run past its timeout is killed and rejected', async () => {
  await assert.rejects(
    spawnProcess(node, ['-e', 'setInterval(()=>{},1000)'], { ...baseRun, stdin: '', timeoutMs: 300 }),
    (e: unknown) => e instanceof CliRunError && e.reason === 'timeout',
  );
});

test('spawnProcess: output past the cap is killed and rejected', async () => {
  await assert.rejects(
    spawnProcess(node, ['-e', "setInterval(()=>process.stdout.write('x'.repeat(4096)),5)"], { ...baseRun, stdin: '', maxOutputBytes: 10_000 }),
    (e: unknown) => e instanceof CliRunError && e.reason === 'output-limit',
  );
});

test('spawnProcess: aborting kills the run', async () => {
  const controller = new AbortController();
  const run = spawnProcess(node, ['-e', 'setInterval(()=>{},1000)'], { ...baseRun, stdin: '', signal: controller.signal });
  setTimeout(() => controller.abort(), 100);
  await assert.rejects(run, (e: unknown) => e instanceof CliRunError && e.reason === 'cancelled');
});

test('spawnProcess: a missing executable is rejected as not-started', async () => {
  await assert.rejects(
    spawnProcess('definitely-not-a-real-cli-0031', [], { ...baseRun, stdin: '' }),
    (e: unknown) => e instanceof CliRunError && e.reason === 'not-started',
  );
});
