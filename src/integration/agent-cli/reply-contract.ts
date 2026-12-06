/**
 * The contract shared by the sign-in-based adapters (spec 0031): how a whole {@link ChatRequest}
 * becomes **one prompt** for a stateless CLI run, which JSON Schema the CLI's structured-output
 * option enforces, and how the answer is validated back into a {@link ChatCompletion}.
 *
 * The reply envelope is `{ message, tool_calls: [{ name, arguments_json }] }`. Tool arguments travel
 * as a **JSON string** — the port's own `ToolCall.arguments` shape — because strict structured-output
 * modes cannot express "any object matching one of N schemas with optional fields". The tool names
 * are an `enum` in the schema; each tool's own parameter schema is given to the model in the prompt
 * and the core still validates the arguments before executing anything (spec 0017 FR-3). A reply
 * that breaks the envelope is an {@link AgentReplyError}; the core already degrades on a thrown
 * `complete` (spec 0017 FR-6).
 */
import { randomUUID } from 'node:crypto';

import type { ChatCompletion, ChatMessage, ChatRequest, ToolCall } from '../../core/ports/chat-model.ts';

export class AgentReplyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AgentReplyError';
  }
}

/** Fixed framing: the CLI is used as a plain model, never as an agent with its own tools. */
export const MODEL_ONLY_INSTRUCTIONS = [
  'You are the language model behind a Minecraft modpack assistant app.',
  'You are NOT a coding agent here: you have no tools of your own, you cannot read files, browse,',
  'or run commands, and you must not try. The app runs its own tools for you when you ask for them',
  'in your reply. Reply only with the JSON object the reply format describes.',
].join(' ');

function hasTools(request: ChatRequest): boolean {
  return request.toolChoice !== 'none' && (request.tools?.length ?? 0) > 0;
}

/** The JSON Schema the CLI's structured-output option enforces for this request. */
export function replySchema(request: ChatRequest): Record<string, unknown> {
  const properties: Record<string, unknown> = { message: { type: 'string' } };
  if (hasTools(request)) {
    properties.tool_calls = {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['name', 'arguments_json'],
        properties: {
          name: { type: 'string', enum: (request.tools ?? []).map((t) => t.name) },
          arguments_json: { type: 'string' },
        },
      },
    };
  }
  return { type: 'object', additionalProperties: false, required: Object.keys(properties), properties };
}

function renderTurn(m: ChatMessage): string {
  if (m.role === 'tool') {
    return `[result of tool call ${m.toolCallId ?? '?'}${m.name ? ` (${m.name})` : ''}]\n${m.content}`;
  }
  const calls = (m.toolCalls ?? []).map((c) => `- ${c.name} (id ${c.id}): ${c.arguments}`);
  const text = m.content.trim() === '' ? '' : `\n${m.content}`;
  return `[${m.role}]${text}${calls.length > 0 ? `\nrequested tool calls:\n${calls.join('\n')}` : ''}`;
}

/** The whole request as one prompt (sent on stdin; stateless — the CLI keeps no session). */
export function renderPrompt(request: ChatRequest): string {
  const system = request.messages.filter((m) => m.role === 'system').map((m) => m.content);
  const turns = request.messages.filter((m) => m.role !== 'system').map(renderTurn);
  const parts = [MODEL_ONLY_INSTRUCTIONS];
  if (system.length > 0) parts.push(`## Instructions from the app\n${system.join('\n\n')}`);
  if (hasTools(request)) {
    const tools = (request.tools ?? []).map(
      (t) => `### ${t.name}\n${t.description}\nparameters (JSON Schema): ${JSON.stringify(t.parameters)}`,
    );
    const policy =
      request.toolChoice === 'required'
        ? 'You MUST request at least one tool call in this reply.'
        : 'Request tool calls only when they help; otherwise answer in "message" with an empty "tool_calls".';
    parts.push(
      '## Tools the app can run for you\n' +
        'To use one, add {"name", "arguments_json"} to "tool_calls", where "arguments_json" is a JSON ' +
        `object encoded as a string that matches the tool's parameters. ${policy}\n\n${tools.join('\n\n')}`,
    );
  }
  parts.push(`## Conversation so far\n${turns.join('\n\n')}`);
  parts.push(
    hasTools(request)
      ? '## Your reply\nReply with the next assistant turn as JSON: {"message": string, "tool_calls": [...]}. "message" may be empty when you call tools.'
      : '## Your reply\nReply with the next assistant turn as JSON: {"message": string}.',
  );
  return parts.join('\n\n');
}

/** Validate a parsed reply against {@link replySchema} and map it to the port's completion. */
export function toCompletion(reply: unknown, request: ChatRequest, model: string): ChatCompletion {
  if (typeof reply !== 'object' || reply === null || Array.isArray(reply)) {
    throw new AgentReplyError('the reply was not a JSON object');
  }
  const r = reply as Record<string, unknown>;
  if (typeof r.message !== 'string') throw new AgentReplyError('the reply has no "message" text');
  const names = new Set((request.tools ?? []).map((t) => t.name));
  const rawCalls = r.tool_calls ?? [];
  if (!Array.isArray(rawCalls)) throw new AgentReplyError('"tool_calls" is not a list');
  if (rawCalls.length > 0 && !hasTools(request)) throw new AgentReplyError('tool calls were not allowed in this reply');
  const toolCalls: ToolCall[] = rawCalls.map((c: unknown, i) => {
    const call = (typeof c === 'object' && c !== null ? c : {}) as Record<string, unknown>;
    if (typeof call.name !== 'string' || !names.has(call.name)) {
      throw new AgentReplyError(`tool call ${i + 1} names an unknown tool`);
    }
    if (typeof call.arguments_json !== 'string') throw new AgentReplyError(`tool call ${i + 1} has no arguments`);
    let args: unknown;
    try {
      args = JSON.parse(call.arguments_json);
    } catch {
      throw new AgentReplyError(`tool call ${i + 1} arguments are not valid JSON`);
    }
    if (typeof args !== 'object' || args === null || Array.isArray(args)) {
      throw new AgentReplyError(`tool call ${i + 1} arguments are not a JSON object`);
    }
    return { id: `call_${randomUUID().slice(0, 8)}`, name: call.name, arguments: call.arguments_json };
  });
  return {
    content: r.message,
    model,
    finishReason: toolCalls.length > 0 ? 'tool_calls' : 'stop',
    ...(toolCalls.length > 0 ? { toolCalls } : {}),
  };
}

/** Parse the CLI's final message text as JSON, then validate it. */
export function parseReplyText(text: string, request: ChatRequest, model: string): ChatCompletion {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text.trim());
  } catch {
    throw new AgentReplyError('the reply was not valid JSON');
  }
  return toCompletion(parsed, request, model);
}

/** A copy of `env` without the named variables (case-insensitive: Windows env names are). */
export function envWithout(
  env: Record<string, string | undefined>,
  names: readonly string[],
): Record<string, string | undefined> {
  const drop = new Set(names.map((n) => n.toUpperCase()));
  return Object.fromEntries(Object.entries(env).filter(([k]) => !drop.has(k.toUpperCase())));
}

/** This app's own provider keys never go to a third-party CLI. */
export const APP_KEY_VARS = ['NVIDIA_API_KEY', 'GEMINI_API_KEY', 'GOOGLE_API_KEY'] as const;

/** Bounds shared by both adapters. */
export const DEFAULT_TIMEOUT_MS = 180_000;
export const DEFAULT_MAX_OUTPUT_BYTES = 2 * 1024 * 1024;
export const STATUS_TIMEOUT_MS = 20_000;

/** Whether a CLI can be used: installed and signed in with the user's own account. */
export type SignInState = 'signed-in' | 'signed-out' | 'not-installed';
