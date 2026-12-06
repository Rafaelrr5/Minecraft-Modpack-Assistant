/**
 * The two conversational capabilities behind the desktop app (spec 0022, T-0022-10 / FR-6, FR-7).
 * **Electron-free**, like `services.ts`, so it is covered by `npm run check` with fakes.
 *
 * Both methods take an {@link InteractiveIo} — the same `question`/`write` seam the CLI drives from
 * the terminal — and hand it, unchanged, to the **same** runners the CLI uses: `runDiscover`
 * (spec 0001) and `runAssistantSession` (spec 0017). Nothing about the conversation is
 * re-implemented here (Constitution P2); this layer only collects the transcript, reports the
 * structured result, and turns "the user closed the window" into a clean, non-error ending.
 *
 * Safety is the core's: Discover never writes to an instance, and the Assistant's only write
 * (`apply_build`) is still gated by its in-dialogue confirmation — which the desktop presents as an
 * on-screen Confirm (see `interactive-session.ts`). Choosing the language model reuses the CLI's
 * `MPA_LLM_PROVIDER` selector — an API key, or the user's Claude Code / Codex sign-in (spec 0031);
 * with neither the Assistant runs its deterministic mode, as on the CLI.
 */
import {
  type InstanceFs,
  type LoaderVersionProvider,
  type Logger,
  type ModSourceProvider,
  type PackFormat,
  runAssistantSession,
} from '../core/index.ts';
import { createModrinthProvider } from '../integration/modrinth/index.ts';
import { createOfficialLoaderVersions } from '../integration/loader-versions/official-loader-versions.ts';
import { GuardedInstanceFs } from '../integration/instance-fs/index.ts';
import { PackwizFormat } from '../integration/packwiz/index.ts';
import { ConsoleLogger } from '../integration/logging/console-logger.ts';

import { runDiscover } from '../cli/commands/discover.ts';
import { selectChatModel } from '../cli/commands/assistant.ts';
import {
  type ChatModelFactories,
  DEFAULT_FACTORIES,
  type SignInCheck,
  checkCliSignIn,
  describeEgress,
  describeNoProvider,
  providerLabel,
  resolveLlmProvider,
  usesSignIn,
} from '../cli/commands/chat-model-select.ts';

import { type InteractiveIo, SessionCancelledError } from './interactive-session.ts';
import type {
  AssistantCallOptions,
  AssistantInfo,
  AssistantRunDetail,
  CapabilityResult,
  DiscoverCallOptions,
  DiscoverRunDetail,
} from './shared/ipc-contract.ts';

/** Exit code for a conversation the user closed (the shell convention for an interrupted run). */
export const EXIT_CANCELLED = 130;

/** Ports for the conversations; every one overridable so tests run offline with fakes. */
export interface InteractivePorts {
  readonly provider: ModSourceProvider;
  readonly loaderVersions: LoaderVersionProvider;
  readonly instanceFs: InstanceFs;
  readonly packFormat: PackFormat;
  readonly logger: Logger;
  /** Environment the provider selector reads (`MPA_LLM_PROVIDER`, key presence). */
  readonly env: Record<string, string | undefined>;
  /** Chat model factories, used only after the user pressed Start. */
  readonly factories: ChatModelFactories;
  /** Asks the installed Claude Code / Codex whether the user is signed in (spec 0031). */
  readonly checkSignIn: SignInCheck;
}

export interface InteractiveServices {
  discover(options: Omit<DiscoverCallOptions, 'sessionId'>, io: InteractiveIo): Promise<CapabilityResult<DiscoverRunDetail>>;
  assistantInfo(): Promise<AssistantInfo>;
  assistant(options: Omit<AssistantCallOptions, 'sessionId'>, io: InteractiveIo): Promise<CapabilityResult<AssistantRunDetail>>;
}

function defaultPorts(): InteractivePorts {
  return {
    provider: createModrinthProvider(),
    loaderVersions: createOfficialLoaderVersions(),
    instanceFs: new GuardedInstanceFs(),
    packFormat: new PackwizFormat(),
    // Logs go to the main process's stderr, never into the conversation (spec 0017 P9).
    logger: new ConsoleLogger({
      level: 'info',
      sink: (r) => process.stderr.write(`${r.level.toUpperCase()} ${r.msg}\n`),
    }),
    env: process.env,
    factories: DEFAULT_FACTORIES,
    checkSignIn: checkCliSignIn,
  };
}

/** Wrap an IO so every written chunk is also kept for the final `output`. */
function recording(io: InteractiveIo, newline: boolean): { io: InteractiveIo; output: () => string } {
  const chunks: string[] = [];
  return {
    io: {
      write(text) {
        const line = newline && !text.endsWith('\n') ? `${text}\n` : text;
        chunks.push(line);
        io.write(line);
      },
      question: (prompt) => io.question(prompt),
    },
    output: () => chunks.join(''),
  };
}

export function createInteractiveServices(overrides: Partial<InteractivePorts> = {}): InteractiveServices {
  const ports: InteractivePorts = { ...defaultPorts(), ...overrides };

  return {
    async discover(options, io) {
      const rec = recording(io, false);
      try {
        const brief = await runDiscover(rec.io, options.audienceLevel ? { audienceLevel: options.audienceLevel } : {});
        return { exitCode: brief ? 0 : 1, output: rec.output(), data: brief ? { brief } : {} };
      } catch (error) {
        if (error instanceof SessionCancelledError) {
          return { exitCode: EXIT_CANCELLED, output: rec.output(), data: { cancelled: true } };
        }
        throw error;
      }
    },

    async assistantInfo() {
      // Decides from which keys are present, or asks the installed Claude Code / Codex whether you
      // are signed in; constructs no model and sends nothing to any provider.
      const resolution = await resolveLlmProvider(ports.env, ports.checkSignIn);
      if (!resolution.provider) {
        return { provider: null, note: describeNoProvider(resolution) };
      }
      const label = providerLabel(resolution.provider);
      const signIn = usesSignIn(resolution.provider);
      return {
        provider: resolution.provider,
        providerLabel: label,
        access: signIn ? 'sign-in' : 'key',
        egress: describeEgress(resolution.provider),
        note: signIn
          ? `${label} is signed in on this computer, so the assistant would use ${label}.`
          : `A key for ${label} is configured, so the assistant would use ${label}.`,
      };
    },

    async assistant(options, io) {
      const rec = recording(io, true);
      // The same selector and the same user-facing note as `mpa assistant` (parity, spec 0021).
      const choice = await selectChatModel({ ...(options.noLlm === true ? { noLlm: true } : {}) }, ports.env, {
        factories: ports.factories,
        checkSignIn: ports.checkSignIn,
      });
      rec.io.write(choice.note);
      const mode = choice.chatModel ? 'llm' : 'deterministic';
      try {
        const state = await runAssistantSession(
          rec.io,
          {
            provider: ports.provider,
            loaderVersions: ports.loaderVersions,
            instanceFs: ports.instanceFs,
            packFormat: ports.packFormat,
            logger: ports.logger,
            ...(choice.chatModel ? { chatModel: choice.chatModel } : {}),
          },
          {
            audienceLevel: options.expert === true ? 'expert' : 'beginner',
            ...(options.instancePath ? { instancePath: options.instancePath } : {}),
          },
        );
        return {
          exitCode: 0,
          output: rec.output(),
          data: {
            mode,
            confirmedApply: state.userConfirmedApply,
            ...(state.brief ? { brief: state.brief } : {}),
          },
        };
      } catch (error) {
        if (error instanceof SessionCancelledError) {
          return { exitCode: EXIT_CANCELLED, output: rec.output(), data: { mode, cancelled: true } };
        }
        throw error;
      }
    },
  };
}
