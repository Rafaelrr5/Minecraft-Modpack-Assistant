/**
 * Shared LLM-provider resolution for every model-backed command (`assistant`, the `quests`/`kubejs`
 * `--describe` authoring path, and the desktop app). Centralizes the **`MPA_LLM_PROVIDER`** switch
 * (spec 0021 FR-6, extended by spec 0031) so every caller agrees on which provider is chosen; each
 * caller phrases its own user-facing note.
 *
 * Providers: `nvidia` and `google` use an API key from the environment; `claude-code` and `codex`
 * use the user's own **sign-in** to the Claude Code / Codex CLI (spec 0031) — no key at all.
 * When `MPA_LLM_PROVIDER` is unset the order is **auto**: API keys first (NVIDIA, then Google — the
 * pre-existing behaviour), then a signed-in Claude Code, then a signed-in Codex. Sign-in is asked of
 * the installed CLI only when no key decided it, through an injectable check so tests never start a
 * process.
 */
import type { ChatModel } from '../../core/index.ts';
import { createNvidiaChatModel } from '../../integration/nvidia/index.ts';
import { createGoogleChatModel } from '../../integration/google/index.ts';
import {
  CLAUDE_SIGN_IN_HINT,
  checkClaudeCodeSignIn,
  createClaudeCodeChatModel,
} from '../../integration/claude-code/index.ts';
import { CODEX_SIGN_IN_HINT, checkCodexSignIn, createCodexChatModel } from '../../integration/codex/index.ts';
import type { SignInState } from '../../integration/agent-cli/reply-contract.ts';

export type LlmProvider = 'nvidia' | 'google' | 'claude-code' | 'codex';
export type CliProvider = 'claude-code' | 'codex';
export type { SignInState };

const PROVIDERS: readonly LlmProvider[] = ['nvidia', 'google', 'claude-code', 'codex'];

/** Asks an installed CLI whether the user is signed in. Injectable: tests pass a fake. */
export type SignInCheck = (provider: CliProvider, env: Record<string, string | undefined>) => Promise<SignInState>;

export const checkCliSignIn: SignInCheck = (provider, env) =>
  provider === 'codex' ? checkCodexSignIn({ env }) : checkClaudeCodeSignIn({ env });

/** Env vars that carry a Google (AI Studio / Gemini) key, in precedence order. */
const GOOGLE_KEY_VARS = ['GEMINI_API_KEY', 'GOOGLE_API_KEY'] as const;

function hasGoogleKey(env: Record<string, string | undefined>): boolean {
  return GOOGLE_KEY_VARS.some((name) => Boolean(env[name]));
}

/** Why no provider could be resolved — lets each caller render an apt message. */
export type NoProviderReason =
  | 'no-key' // auto mode: no provider key is set and no CLI is signed in
  | 'requested-nvidia-no-key' // MPA_LLM_PROVIDER=nvidia but NVIDIA_API_KEY missing
  | 'requested-google-no-key' // MPA_LLM_PROVIDER=google but GEMINI_API_KEY/GOOGLE_API_KEY missing
  | 'requested-cli-not-installed' // MPA_LLM_PROVIDER=claude-code|codex but that CLI is not installed
  | 'requested-cli-signed-out' // MPA_LLM_PROVIDER=claude-code|codex but that CLI is not signed in
  | 'unknown-provider'; // MPA_LLM_PROVIDER set to something else

export interface ProviderResolution {
  /** The provider to use, or `null` when none is available/selected. */
  readonly provider: LlmProvider | null;
  /** Present only when `provider` is `null`. */
  readonly reason?: NoProviderReason;
  /** The raw `MPA_LLM_PROVIDER` value, when it was set to an unknown provider. */
  readonly requested?: string;
  /** The CLI a `requested-cli-*` reason is about. */
  readonly cli?: CliProvider;
}

/**
 * Resolve which LLM provider to use. Honors an explicit `MPA_LLM_PROVIDER`; otherwise API keys
 * first, then a signed-in CLI. Never constructs a model and never sends anything to a provider.
 */
export async function resolveLlmProvider(
  env: Record<string, string | undefined> = process.env,
  checkSignIn: SignInCheck = checkCliSignIn,
): Promise<ProviderResolution> {
  const requested = env.MPA_LLM_PROVIDER?.trim().toLowerCase();

  if (requested === 'nvidia') {
    return env.NVIDIA_API_KEY ? { provider: 'nvidia' } : { provider: null, reason: 'requested-nvidia-no-key' };
  }
  if (requested === 'google') {
    return hasGoogleKey(env) ? { provider: 'google' } : { provider: null, reason: 'requested-google-no-key' };
  }
  if (requested === 'claude-code' || requested === 'codex') {
    const state = await checkSignIn(requested, env);
    if (state === 'signed-in') return { provider: requested };
    return {
      provider: null,
      reason: state === 'not-installed' ? 'requested-cli-not-installed' : 'requested-cli-signed-out',
      cli: requested,
    };
  }
  if (requested) {
    return { provider: null, reason: 'unknown-provider', requested };
  }

  // Auto: API keys first (the pre-existing default), then a signed-in CLI.
  if (env.NVIDIA_API_KEY) return { provider: 'nvidia' };
  if (hasGoogleKey(env)) return { provider: 'google' };
  const [claude, codex] = await Promise.all([checkSignIn('claude-code', env), checkSignIn('codex', env)]);
  if (claude === 'signed-in') return { provider: 'claude-code' };
  if (codex === 'signed-in') return { provider: 'codex' };
  return { provider: null, reason: 'no-key' };
}

/** Human-readable provider name for user-facing notes. */
export function providerLabel(provider: LlmProvider): string {
  switch (provider) {
    case 'nvidia':
      return 'NVIDIA';
    case 'google':
      return 'Google Gemini';
    case 'claude-code':
      return 'Claude Code';
    case 'codex':
      return 'Codex';
  }
}

/** True when the provider works through the user's own CLI sign-in rather than an API key. */
export function usesSignIn(provider: LlmProvider): provider is CliProvider {
  return provider === 'claude-code' || provider === 'codex';
}

/**
 * One sentence naming **who receives the conversation and by which route** (spec 0022 FR-7, CLI
 * parity per spec 0017) — shown before anything is sent.
 */
export function describeEgress(provider: LlmProvider): string {
  switch (provider) {
    case 'nvidia':
      return 'Your messages go to NVIDIA, using the NVIDIA key set on this computer.';
    case 'google':
      return 'Your messages go to Google, using the Gemini key set on this computer.';
    case 'claude-code':
      return "Your messages go to Anthropic through your Claude Code sign-in (your Claude plan's limits apply).";
    case 'codex':
      return "Your messages go to OpenAI through your Codex sign-in (your ChatGPT plan's limits apply).";
  }
}

function signInHint(cli: CliProvider): string {
  return cli === 'codex' ? CODEX_SIGN_IN_HINT : CLAUDE_SIGN_IN_HINT;
}

/**
 * One-sentence explanation of why no provider was resolved, for a caller's user-facing note.
 * A missing CLI sign-in asks the user to sign in with that CLI — never for an API key.
 */
export function describeNoProvider(resolution: ProviderResolution): string {
  const cli = resolution.cli ?? 'codex';
  const name = providerLabel(cli);
  switch (resolution.reason) {
    case 'requested-nvidia-no-key':
      return 'MPA_LLM_PROVIDER=nvidia but NVIDIA_API_KEY is not set.';
    case 'requested-google-no-key':
      return 'MPA_LLM_PROVIDER=google but GEMINI_API_KEY/GOOGLE_API_KEY is not set.';
    case 'requested-cli-not-installed':
      return `MPA_LLM_PROVIDER=${cli} but ${name} is not installed on this computer. Install it, then ${signInHint(cli)}.`;
    case 'requested-cli-signed-out':
      return `MPA_LLM_PROVIDER=${cli} but ${name} is not signed in. To use it, ${signInHint(cli)}, then try again.`;
    case 'unknown-provider':
      return `MPA_LLM_PROVIDER="${resolution.requested ?? ''}" is not a known provider (use ${PROVIDERS.map((p) => `"${p}"`).join(', ')}).`;
    case 'no-key':
    default:
      return 'No LLM provider key is set (NVIDIA_API_KEY or GEMINI_API_KEY), and neither Claude Code nor Codex is signed in on this computer.';
  }
}

/** Chat-model constructors per provider; callers/tests override any of them. */
export type ChatModelFactories = Readonly<Record<LlmProvider, () => ChatModel>>;

export const DEFAULT_FACTORIES: ChatModelFactories = {
  nvidia: () => createNvidiaChatModel(),
  google: () => createGoogleChatModel(),
  'claude-code': () => createClaudeCodeChatModel(),
  codex: () => createCodexChatModel(),
};

/** The injectable seams of a model choice: constructors and the sign-in check. */
export interface ChatModelDeps {
  readonly factories?: Partial<ChatModelFactories>;
  readonly checkSignIn?: SignInCheck;
}

export function factoryFor(provider: LlmProvider, deps: ChatModelDeps = {}): () => ChatModel {
  return deps.factories?.[provider] ?? DEFAULT_FACTORIES[provider];
}
