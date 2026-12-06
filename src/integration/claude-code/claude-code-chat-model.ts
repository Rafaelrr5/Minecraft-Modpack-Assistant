/**
 * The Claude Code adapter for {@link ChatModel} (spec 0031): the user's own **Claude Code sign-in**
 * (a Claude plan) answers as a plain language model — no API key.
 *
 * Each `complete` is one stateless `claude -p` run (flags verified against `claude --help` 2.1.282
 * and the official CLI reference, docs/DOMAIN-KNOWLEDGE.md §12.1):
 *  - the whole transcript goes on **stdin**; `--output-format json` + `--json-schema` return the
 *    answer as `structured_output` in one JSON result (`is_error` marks a failed run);
 *  - `--system-prompt` replaces Claude Code's coding-agent prompt with the fixed model-only framing;
 *    `--tools ""` removes every built-in tool, `--disallowedTools mcp__*` + `--strict-mcp-config`
 *    keep MCP servers out, `--setting-sources ""` loads no user/project settings (no hooks, no
 *    `apiKeyHelper`), `--disable-slash-commands` drops skills, `--no-session-persistence` saves
 *    nothing; it runs in a fresh, empty temporary folder deleted afterwards;
 *  - `ANTHROPIC_API_KEY` / `ANTHROPIC_AUTH_TOKEN` / `ANTHROPIC_BASE_URL` and the cloud-provider
 *    switches are removed from its environment: they outrank the sign-in in Claude Code's documented
 *    precedence, so without them it uses the Claude subscription sign-in.
 */
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import * as path from 'node:path';

import type { ChatCompletion, ChatModel, ChatRequest } from '../../core/ports/chat-model.ts';
import type { Logger } from '../../core/ports/logger.ts';
import { noopLogger } from '../logging/console-logger.ts';
import { findAgentCli } from '../agent-cli/find-executable.ts';
import { type ProcessRunner, spawnProcess } from '../agent-cli/process-runner.ts';
import {
  APP_KEY_VARS,
  AgentReplyError,
  DEFAULT_MAX_OUTPUT_BYTES,
  DEFAULT_TIMEOUT_MS,
  MODEL_ONLY_INSTRUCTIONS,
  STATUS_TIMEOUT_MS,
  type SignInState,
  envWithout,
  parseReplyText,
  renderPrompt,
  replySchema,
  toCompletion,
} from '../agent-cli/reply-contract.ts';

const PROVIDER_ID = 'claude-code';

/** Variables that outrank the subscription sign-in (or reroute it) in Claude Code's auth order. */
export const CLAUDE_STRIPPED_ENV = [
  'ANTHROPIC_API_KEY',
  'ANTHROPIC_AUTH_TOKEN',
  'ANTHROPIC_BASE_URL',
  'CLAUDE_CODE_USE_BEDROCK',
  'CLAUDE_CODE_USE_VERTEX',
  'CLAUDE_CODE_USE_FOUNDRY',
  ...APP_KEY_VARS,
] as const;

export const CLAUDE_SIGN_IN_HINT = 'run `claude auth login` and sign in with your Claude account';

export class ClaudeCodeCliError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ClaudeCodeCliError';
  }
}

export interface ClaudeCodeChatModelOptions {
  /** The resolved native `claude` executable (never an npm `.cmd` shim). */
  readonly executable: string;
  readonly run?: ProcessRunner;
  /** Base environment; the API-key variables are removed before the child sees it. */
  readonly env?: Record<string, string | undefined>;
  readonly timeoutMs?: number;
  readonly maxOutputBytes?: number;
  readonly logger?: Logger;
  /** Parent folder for the per-run empty working folder; defaults to the OS temp folder. */
  readonly tempRoot?: string;
}

/** The exact `claude` arguments for one run (exposed for tests and the evidence). */
export function claudeArgs(request: ChatRequest): string[] {
  return [
    '-p',
    '--output-format',
    'json',
    '--json-schema',
    JSON.stringify(replySchema(request)),
    '--system-prompt',
    MODEL_ONLY_INSTRUCTIONS,
    '--tools',
    '',
    '--disallowedTools',
    'mcp__*',
    '--strict-mcp-config',
    '--setting-sources',
    '',
    '--disable-slash-commands',
    '--no-session-persistence',
    ...(request.model ? ['--model', request.model] : []),
  ];
}

interface ClaudeResult {
  readonly is_error?: boolean;
  readonly result?: unknown;
  readonly structured_output?: unknown;
  readonly modelUsage?: Record<string, unknown>;
  readonly usage?: { readonly input_tokens?: number; readonly output_tokens?: number };
}

const SIGNED_OUT_RE = /authenticat|log ?in|oauth|expired|unauthori[sz]ed/i;

export class ClaudeCodeChatModel implements ChatModel {
  readonly id = PROVIDER_ID;

  readonly #executable: string;
  readonly #run: ProcessRunner;
  readonly #env: Record<string, string | undefined>;
  readonly #timeoutMs: number;
  readonly #maxOutputBytes: number;
  readonly #log: Logger;
  readonly #tempRoot: string;

  constructor(options: ClaudeCodeChatModelOptions) {
    this.#executable = options.executable;
    this.#run = options.run ?? spawnProcess;
    this.#env = envWithout(options.env ?? process.env, CLAUDE_STRIPPED_ENV);
    this.#timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.#maxOutputBytes = options.maxOutputBytes ?? DEFAULT_MAX_OUTPUT_BYTES;
    this.#log = options.logger ?? noopLogger;
    this.#tempRoot = options.tempRoot ?? tmpdir();
  }

  async complete(request: ChatRequest): Promise<ChatCompletion> {
    // An empty folder as the working directory: no project files, CLAUDE.md or settings in view.
    const work = await mkdtemp(path.join(this.#tempRoot, 'mpa-claude-'));
    try {
      this.#log.debug('claude-code request', { messages: request.messages.length, tools: request.tools?.length ?? 0 });
      const run = await this.#run(this.#executable, claudeArgs(request), {
        stdin: renderPrompt(request),
        env: this.#env,
        cwd: work,
        timeoutMs: this.#timeoutMs,
        maxOutputBytes: this.#maxOutputBytes,
      });
      let parsed: ClaudeResult;
      try {
        parsed = JSON.parse(run.stdout.trim()) as ClaudeResult;
      } catch {
        throw new ClaudeCodeCliError(
          `Claude Code did not answer (exit code ${String(run.exitCode)}). If it is signed out, ${CLAUDE_SIGN_IN_HINT}.`,
        );
      }
      if (parsed.is_error === true || run.exitCode !== 0) {
        // `result` is Claude Code's own error text; only its kind is reported, never echoed.
        const signedOut = typeof parsed.result === 'string' && SIGNED_OUT_RE.test(parsed.result);
        throw new ClaudeCodeCliError(
          signedOut
            ? `Claude Code is not signed in (or the sign-in expired): ${CLAUDE_SIGN_IN_HINT}.`
            : `Claude Code could not answer (exit code ${String(run.exitCode)}).`,
        );
      }
      const model = Object.keys(parsed.modelUsage ?? {})[0] ?? request.model ?? PROVIDER_ID;
      let completion: ChatCompletion;
      if (parsed.structured_output !== undefined) completion = toCompletion(parsed.structured_output, request, model);
      else if (typeof parsed.result === 'string') completion = parseReplyText(parsed.result, request, model);
      else throw new AgentReplyError('the reply had no structured answer');
      const input = parsed.usage?.input_tokens;
      const output = parsed.usage?.output_tokens;
      return typeof input === 'number' && typeof output === 'number'
        ? { ...completion, usage: { promptTokens: input, completionTokens: output, totalTokens: input + output } }
        : completion;
    } finally {
      await rm(work, { recursive: true, force: true });
    }
  }
}

/** Ask the installed Claude Code whether it is signed in (`claude auth status` → JSON `loggedIn`). */
export async function checkClaudeCodeSignIn(
  options: { readonly env?: Record<string, string | undefined>; readonly run?: ProcessRunner; readonly executable?: string } = {},
): Promise<SignInState> {
  const env = options.env ?? process.env;
  const executable = options.executable ?? findAgentCli('claude', { env });
  if (executable === undefined) return 'not-installed';
  try {
    // Same stripped environment as a real run, so an API key in the environment never counts.
    const result = await (options.run ?? spawnProcess)(executable, ['auth', 'status'], {
      stdin: '',
      env: envWithout(env, CLAUDE_STRIPPED_ENV),
      timeoutMs: STATUS_TIMEOUT_MS,
      maxOutputBytes: 64 * 1024,
    });
    const status = JSON.parse(result.stdout.trim()) as { loggedIn?: unknown };
    return status.loggedIn === true ? 'signed-in' : 'signed-out';
  } catch {
    return 'signed-out';
  }
}

/** Construct a {@link ClaudeCodeChatModel} around the Claude Code found on `PATH`; throws when absent. */
export function createClaudeCodeChatModel(options: Partial<ClaudeCodeChatModelOptions> = {}): ClaudeCodeChatModel {
  const executable = options.executable ?? findAgentCli('claude', { env: options.env ?? process.env });
  if (executable === undefined) {
    throw new ClaudeCodeCliError(`Claude Code is not installed on this computer. Install it, then ${CLAUDE_SIGN_IN_HINT}.`);
  }
  return new ClaudeCodeChatModel({ ...options, executable });
}
