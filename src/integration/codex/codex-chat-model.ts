/**
 * The Codex adapter for {@link ChatModel} (spec 0031): the user's own **Codex CLI sign-in** (a
 * ChatGPT plan) answers as a plain language model — no API key.
 *
 * Each `complete` is one stateless `codex exec` run (flags verified against `codex exec --help`
 * 0.153.4 and the official docs, docs/DOMAIN-KNOWLEDGE.md §12.2):
 *  - the whole transcript goes on **stdin** (`-`); `--output-schema` makes the final answer match the
 *    reply envelope; `-o` writes that final answer to a file we read back;
 *  - it runs in a **fresh, empty temporary folder** (`-C`, also the process cwd) that is deleted
 *    afterwards, with `--sandbox read-only`, `approval_policy="never"`, its shell / exec / web / app /
 *    plugin / multi-agent features **disabled**, `--ignore-user-config` (no user MCP servers or
 *    providers; sign-in still comes from `CODEX_HOME`), `--ignore-rules`, `--ephemeral` (no session
 *    files) and `--skip-git-repo-check`;
 *  - `OPENAI_API_KEY` / `CODEX_API_KEY` / `OPENAI_BASE_URL` (and this app's own keys) are removed
 *    from its environment, so it uses the ChatGPT sign-in, never an API key.
 */
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import * as path from 'node:path';

import type { ChatCompletion, ChatModel, ChatRequest } from '../../core/ports/chat-model.ts';
import type { Logger } from '../../core/ports/logger.ts';
import { noopLogger } from '../logging/console-logger.ts';
import { findAgentCli } from '../agent-cli/find-executable.ts';
import { type ProcessRunner, spawnProcess } from '../agent-cli/process-runner.ts';
import {
  APP_KEY_VARS,
  DEFAULT_MAX_OUTPUT_BYTES,
  DEFAULT_TIMEOUT_MS,
  STATUS_TIMEOUT_MS,
  type SignInState,
  envWithout,
  parseReplyText,
  renderPrompt,
  replySchema,
} from '../agent-cli/reply-contract.ts';

const PROVIDER_ID = 'codex';

/** Variables that would make Codex bill an API key or talk to another endpoint. */
export const CODEX_STRIPPED_ENV = ['OPENAI_API_KEY', 'CODEX_API_KEY', 'OPENAI_BASE_URL', ...APP_KEY_VARS] as const;

/** Codex features that would let it act (run commands, browse, use apps) instead of just answering. */
export const CODEX_DISABLED_FEATURES = [
  'shell_tool',
  'unified_exec',
  'apps',
  'plugins',
  'multi_agent',
  'browser_use',
  'computer_use',
  'image_generation',
  'view_image',
  'hooks',
] as const;

export const CODEX_SIGN_IN_HINT = 'run `codex login` and sign in with your ChatGPT account';

export class CodexCliError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CodexCliError';
  }
}

export interface CodexChatModelOptions {
  /** The resolved native `codex` executable (never an npm `.cmd` shim). */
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

/** The exact `codex exec` arguments for one run (exposed for tests and the evidence). */
export function codexExecArgs(work: string, schemaFile: string, replyFile: string, model?: string): string[] {
  return [
    'exec',
    '--skip-git-repo-check',
    '--ephemeral',
    '--ignore-user-config',
    '--ignore-rules',
    '--sandbox',
    'read-only',
    '-c',
    'approval_policy="never"',
    '-c',
    'web_search="disabled"',
    ...CODEX_DISABLED_FEATURES.flatMap((f) => ['--disable', f]),
    '--color',
    'never',
    '--output-schema',
    schemaFile,
    '-o',
    replyFile,
    '-C',
    work,
    ...(model ? ['-m', model] : []),
    '-',
  ];
}

export class CodexChatModel implements ChatModel {
  readonly id = PROVIDER_ID;

  readonly #executable: string;
  readonly #run: ProcessRunner;
  readonly #env: Record<string, string | undefined>;
  readonly #timeoutMs: number;
  readonly #maxOutputBytes: number;
  readonly #log: Logger;
  readonly #tempRoot: string;

  constructor(options: CodexChatModelOptions) {
    this.#executable = options.executable;
    this.#run = options.run ?? spawnProcess;
    this.#env = envWithout(options.env ?? process.env, CODEX_STRIPPED_ENV);
    this.#timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.#maxOutputBytes = options.maxOutputBytes ?? DEFAULT_MAX_OUTPUT_BYTES;
    this.#log = options.logger ?? noopLogger;
    this.#tempRoot = options.tempRoot ?? tmpdir();
  }

  async complete(request: ChatRequest): Promise<ChatCompletion> {
    const root = await mkdtemp(path.join(this.#tempRoot, 'mpa-codex-'));
    try {
      // Codex sees only `work`, which stays empty: none of the user's files are in view.
      const work = path.join(root, 'work');
      await mkdir(work);
      const schemaFile = path.join(root, 'reply-schema.json');
      const replyFile = path.join(root, 'reply.json');
      await writeFile(schemaFile, JSON.stringify(replySchema(request)), 'utf8');

      // Logs carry the size only — never the transcript or the CLI's output.
      this.#log.debug('codex request', { messages: request.messages.length, tools: request.tools?.length ?? 0 });
      const result = await this.#run(this.#executable, codexExecArgs(work, schemaFile, replyFile, request.model), {
        stdin: renderPrompt(request),
        env: this.#env,
        cwd: work,
        timeoutMs: this.#timeoutMs,
        maxOutputBytes: this.#maxOutputBytes,
      });
      if (result.exitCode !== 0) {
        throw new CodexCliError(
          `Codex did not answer (exit code ${String(result.exitCode)}). If it is signed out, ${CODEX_SIGN_IN_HINT}.`,
        );
      }
      const text = await readFile(replyFile, 'utf8').catch(() => result.stdout);
      return parseReplyText(text, request, request.model ?? PROVIDER_ID);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }
}

/** Ask the installed Codex whether it is signed in with a ChatGPT account (`codex login status`). */
export async function checkCodexSignIn(
  options: { readonly env?: Record<string, string | undefined>; readonly run?: ProcessRunner; readonly executable?: string } = {},
): Promise<SignInState> {
  const env = options.env ?? process.env;
  const executable = options.executable ?? findAgentCli('codex', { env });
  if (executable === undefined) return 'not-installed';
  try {
    const result = await (options.run ?? spawnProcess)(executable, ['login', 'status'], {
      stdin: '',
      env: envWithout(env, CODEX_STRIPPED_ENV),
      timeoutMs: STATUS_TIMEOUT_MS,
      maxOutputBytes: 64 * 1024,
    });
    // Only a ChatGPT sign-in counts; an API-key login is not the subscription route (spec 0031).
    return result.exitCode === 0 && /ChatGPT/i.test(`${result.stdout}\n${result.stderr}`) ? 'signed-in' : 'signed-out';
  } catch {
    return 'signed-out';
  }
}

/** Construct a {@link CodexChatModel} around the Codex found on `PATH`; throws when it is not installed. */
export function createCodexChatModel(options: Partial<CodexChatModelOptions> = {}): CodexChatModel {
  const executable = options.executable ?? findAgentCli('codex', { env: options.env ?? process.env });
  if (executable === undefined) {
    throw new CodexCliError(`Codex is not installed on this computer. Install it, then ${CODEX_SIGN_IN_HINT}.`);
  }
  return new CodexChatModel({ ...options, executable });
}
