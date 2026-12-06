# Plan 0031 — Language Model Through Your Claude Code or Codex Sign-in

> **Artifact:** `plan.md` — **HOW**. Technical approach for [`spec.md`](./spec.md).

| | |
| --- | --- |
| **Spec ID** | `0031` |
| **Status** | `done` (live Claude Code run pending the owner's sign-in — AC-7 / T-0031-10) |
| **Implements** | [`spec.md`](./spec.md) · [ADR 0013](../../docs/decisions/0013-sign-in-cli-as-language-model.md) |

---

## 1. Approach

Treat each CLI as a **stateless completion endpoint**: one child process per `complete`, the whole
`ChatRequest` rendered into one prompt on stdin, the answer forced into a JSON envelope by the CLI's
structured-output option, then validated and mapped back to the port. Shared pieces live in
`integration/agent-cli/`; each vendor adapter only knows its flags, its result format and its
sign-in check.

**Why a JSON-string `arguments_json` instead of one schema per tool:** both CLIs' strict
structured-output modes need every property listed as required and no open objects; tool parameter
schemas have optional fields. The envelope keeps names in an `enum` (so the CLI cannot invent a
tool), the per-tool parameter schemas go to the model in the prompt, and the core's existing
argument validation (0017 FR-3) still runs before any tool executes. The port's `ToolCall.arguments`
is already a JSON string, so nothing is converted.

## 2. Exact invocations (verified: DOMAIN-KNOWLEDGE §12)

**Codex 0.153.4** — `codex exec --skip-git-repo-check --ephemeral --ignore-user-config --ignore-rules
--sandbox read-only -c approval_policy="never" -c web_search="disabled" --disable shell_tool
--disable unified_exec --disable apps --disable plugins --disable multi_agent --disable browser_use
--disable computer_use --disable image_generation --disable view_image --disable hooks --color never
--output-schema <tmp>/reply-schema.json -o <tmp>/reply.json -C <tmp>/work [-m <model>] -`
— cwd `<tmp>/work` (empty); `<tmp>` removed in `finally`. Child env without `OPENAI_API_KEY`,
`CODEX_API_KEY`, `OPENAI_BASE_URL`, `NVIDIA_API_KEY`, `GEMINI_API_KEY`, `GOOGLE_API_KEY`.
Sign-in: `codex login status` → exit 0 and "ChatGPT" in the text.

**Claude Code 2.1.282** — `claude -p --output-format json --json-schema <envelope> --system-prompt
<model-only framing> --tools "" --disallowedTools mcp__* --strict-mcp-config --setting-sources ""
--disable-slash-commands --no-session-persistence [--model <m>]` — cwd a fresh empty temp folder,
removed in `finally`. Result JSON: `is_error`, `result`, `structured_output`, `usage`, `modelUsage`.
Child env without `ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN`, `ANTHROPIC_BASE_URL`,
`CLAUDE_CODE_USE_BEDROCK|VERTEX|FOUNDRY` and this app's keys. Sign-in: `claude auth status` → JSON
`loggedIn`.

**Windows launching** — `findAgentCli` walks `PATH` for `<name>.exe`; an npm `<name>.cmd` shim is
followed to the native binary the package ships (`@anthropic-ai/claude-code/bin/claude.exe`;
`@openai/codex-win32-<arch>/vendor/<triple>/bin/codex.exe`). Spawned with `shell: false`; a `.cmd`
is never run. Timeout/size/abort → `taskkill /pid <pid> /T /F` (POSIX: kill the process group).

## 3. File layout

| File | Role |
| --- | --- |
| `src/integration/agent-cli/process-runner.ts` | `ProcessRunner` seam + `spawnProcess` (no shell, stdin, timeout, byte cap, abort, tree kill). |
| `src/integration/agent-cli/find-executable.ts` | `findAgentCli` (PATH, `.exe` first, npm shim → native binary). |
| `src/integration/agent-cli/reply-contract.ts` | Model-only framing, `replySchema`, `renderPrompt`, `toCompletion`/`parseReplyText`, `envWithout`, bounds, `SignInState`. |
| `src/integration/codex/codex-chat-model.ts` | `CodexChatModel`, `codexExecArgs`, `checkCodexSignIn`, `createCodexChatModel`. |
| `src/integration/claude-code/claude-code-chat-model.ts` | `ClaudeCodeChatModel`, `claudeArgs`, `checkClaudeCodeSignIn`, `createClaudeCodeChatModel`. |
| `src/cli/commands/chat-model-select.ts` | `resolveLlmProvider` (now async, injectable `SignInCheck`), `providerLabel`, `describeEgress`, `describeNoProvider`, `DEFAULT_FACTORIES`, `factoryFor`. |
| `src/cli/commands/assistant.ts`, `quests.ts`, `kubejs.ts` | Selectors await the resolver; notes name the egress route. |
| `src/desktop/interactive-services.ts`, `services.ts`, `main/ipc.ts`, `shared/ipc-contract.ts`, `renderer/screens/AssistantScreen.tsx` | `assistantInfo` async with `access` + `egress`; the screen shows them. |

## 4. Selector changes

`resolveLlmProvider(env, checkSignIn)` becomes `async`; API keys are decided without starting any
process; CLIs are asked only when no key decided it (both in parallel; Claude Code wins a tie). Callers
pass `ChatModelDeps { factories?, checkSignIn? }` instead of positional factories, so tests inject fakes
and never start a CLI.

## 5. Testing

- `agent-cli.test.ts`: schema, prompt, envelope validation, env stripping, executable lookup, and the
  real runner against this Node binary (stdin, exit code, shell metacharacters stay literal, timeout,
  size cap, abort, missing executable).
- `codex-chat-model.test.ts`, `claude-code-chat-model.test.ts`: fake runner (AC-1, AC-2), sign-in
  checks, not-installed factory error. The Claude signed-out fixture is the real result recorded here.
- `chat-model-select.test.ts`, `assistant.test.ts`, `quests.test.ts`, `interactive-services.test.ts`:
  selection order, sign-in messages, disclosure text, no construction without a provider.
- Live runs in [`evidencias/`](./evidencias/).
