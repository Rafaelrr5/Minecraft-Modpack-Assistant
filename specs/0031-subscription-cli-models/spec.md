# Spec 0031 — Language Model Through Your Claude Code or Codex Sign-in

> **Artifact:** `spec.md` — **WHAT & WHY**. No implementation detail (in [`plan.md`](./plan.md)).

| | |
| --- | --- |
| **Spec ID** | `0031` |
| **Status** | `done` (live Claude Code run pending the owner's sign-in — AC-7 / T-0031-10) |
| **Roadmap phase** | Agent/LLM boundary (extends `0009`/`0021`; consumed by `0017`, `0020`, `0022`) |
| **Author / date** | Project owner + Claude · 2026-12-06 |
| **Related specs** | `0009` (`ChatModel` port), `0017` (assistant), `0020` (NL authoring), `0021` (`MPA_LLM_PROVIDER`), `0022` (desktop, FR-7 disclosure) · [ADR 0013](../../docs/decisions/0013-sign-in-cli-as-language-model.md) |

---

## 1. Summary

Every language-model feature — the guided `assistant`, `quests`/`kubejs --describe`, and the desktop
Assistant — can now use the user's own **Claude Code** or **Codex** sign-in (a Claude or ChatGPT plan)
instead of an API key. Two new providers, `claude-code` and `codex`, sit behind the unchanged
`ChatModel` port. Each model turn runs the vendor's CLI once, as a **model only**: it gets the whole
conversation, answers with either a message or requests for the app's own tools, and is not allowed to
read the user's files, run anything, or use its own tools.

## 2. Problem & motivation

Specs `0009`/`0021` made the model features depend on an NVIDIA or Google API key. Many users pay for
a Claude or ChatGPT plan and are already signed in to Claude Code or Codex, but have no API key, so
they only got the deterministic fallback. The owner asked that these features also work through those
sign-ins ("make it so codex and claude code can act além de api"). The supported way to use such a
sign-in is the vendor's own CLI (DOMAIN-KNOWLEDGE §12); those CLIs are agents, so using one safely as
a *model* is the core of this spec ([ADR 0013](../../docs/decisions/0013-sign-in-cli-as-language-model.md)).

## 3. Users & audience

- **Beginner** — signed in to Codex or Claude Code once; the assistant just works, no key, and the
  app says plainly where messages go and that the plan's limits apply.
- **Expert** — forces a provider with `MPA_LLM_PROVIDER=claude-code|codex`, keeps API keys first in
  auto mode, and can read exactly which CLI flags are used (plan §2).
- **Internal consumers** — `0017`/`0020`/`0022` get two more `ChatModel` implementations through the
  same selector, with no change to the core.

## 4. User stories

- As a **ChatGPT subscriber signed in to Codex**, I want `mpa assistant` to use my plan, so I don't
  need an OpenAI API key.
- As a **Claude subscriber**, I want the same through Claude Code.
- As a **user whose sign-in expired**, I want a plain "sign in with that tool" message, never a
  request for an API key, and the guided questions still work.
- As a **careful user**, I want the CLI to see none of my files and run nothing, and to be told,
  before I start, which company receives my messages.

## 5. Functional requirements

- **FR-1** — Provide two adapters implementing the existing `ChatModel` port: **Claude Code** and
  **Codex**. No new port; the core is untouched.
- **FR-2** — Each `complete` call is **one stateless CLI run**: the whole request (app instructions,
  tool definitions, every turn) goes in on **stdin**; the CLI's **structured-output** option forces the
  answer into a JSON envelope `{message, tool_calls[{name, arguments_json}]}` whose tool names come
  from the request; the reply is **validated again** on our side and mapped to the port (plain message,
  or tool calls whose arguments the core validates as before). A malformed or off-schema reply is an
  error (the core already degrades on it).
- **FR-3** — **Model only, never agent.** The CLI's own tools, MCP servers, plugins, skills/commands,
  user and project settings, and session files are turned off with its documented flags; it runs in a
  **fresh empty temporary folder that is deleted afterwards**; it is started **without a shell**
  (the real executable; user text only on stdin); every run has a time limit and an output-size limit,
  and the whole process tree is killed when either is hit or the run is cancelled.
- **FR-4** — **Sign-in, not keys.** The variables that would make the CLI use an API key or another
  endpoint (`ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN`, `ANTHROPIC_BASE_URL`, cloud-provider switches;
  `OPENAI_API_KEY`, `CODEX_API_KEY`, `OPENAI_BASE_URL`) and this app's own keys are removed from its
  environment. The app never reads or copies the CLI's credential files.
- **FR-5** — **Selection.** `MPA_LLM_PROVIDER` accepts `claude-code` and `codex`. When unset, API keys
  keep priority (NVIDIA, then Google — unchanged), then a signed-in Claude Code, then a signed-in
  Codex, asked of the installed CLI (`claude auth status` JSON `loggedIn`; `codex login status` with a
  ChatGPT sign-in). Not installed / not signed in → a plain message telling the user to sign in with
  that CLI (never an API-key prompt), and the existing no-model fallback still runs.
- **FR-6** — **Disclosure** (0022 FR-7; CLI parity with 0017): before anything is sent, the CLI note
  and the desktop Assistant screen name the company and the route — "Your messages go to OpenAI through
  your Codex sign-in (your ChatGPT plan's limits apply)" / "to Anthropic through your Claude Code
  sign-in (your Claude plan's limits apply)". The renderer still cannot choose a provider or pass keys.
- **FR-7** — **Every consumer** uses the shared selector: `assistant`, `quests --describe`,
  `kubejs --describe` (CLI and desktop).

## 6. Non-functional requirements

- **Offline tests** with a fake process runner: prompt on stdin, schema-valid replies, tool calls,
  malformed JSON, `is_error`, timeout, not signed in, env stripping, temporary folder created empty and
  removed. Selector and desktop-service tests never start a real CLI.
- **Secret-safe logs**: request logs carry sizes only; CLI output (which can echo the transcript) is
  never logged or put in error messages.
- **No new dependency**; Node standard library only.
- **Sourced flags**: every flag is verified against the CLI's `--help` on the pinned version and the
  official docs (DOMAIN-KNOWLEDGE §12).

## 7. Inputs & outputs (contract sketch)

- **Inputs:** the same `ChatRequest`; the selector reads `MPA_LLM_PROVIDER`, the API-key variables,
  and asks the installed CLIs about their sign-in.
- **Outputs:** the same `ChatCompletion`; `AssistantInfo` gains `access: 'key' | 'sign-in'` and an
  `egress` sentence.

## 8. Acceptance criteria

- **AC-1** — Given a fake runner, When the Codex / Claude Code adapter completes a request, Then the
  transcript is on stdin (not in arguments), the safety flags are present, the API-key variables are
  absent from the child environment, the working folder is empty during the run and gone afterwards,
  and plain / tool-call replies map to the port. *(adapter tests)*
- **AC-2** — Given a malformed, off-schema, `is_error`, failed, or timed-out run, Then `complete`
  rejects with an error and the temporary folder is still removed. *(adapter tests)*
- **AC-3** — Given `MPA_LLM_PROVIDER` and the keys / sign-ins, Then the selector picks API keys first,
  then Claude Code, then Codex; a requested CLI that is missing or signed out yields a sign-in message
  (no API-key prompt). *(selector tests + live Claude Code message)*
- **AC-4** — Given a signed-in Codex, When `mpa assistant` runs a short scripted conversation, Then
  the session uses Codex, discloses the route, and reaches real tool calls (brief, resolve,
  pre-flight). *(live, evidencias)*
- **AC-5** — Given a signed-in Codex, When `quests --describe` (and `kubejs --describe`) run, Then a
  valid definition is drafted and only a dry-run plan is shown. *(live, evidencias)*
- **AC-6** — Given the desktop app, When the Assistant screen opens with a sign-in provider, Then it
  names the company and route and still needs the tick + Start; the renderer cannot pick a provider
  or pass keys (existing guard tests). *(service tests + desktop e2e)*
- **AC-7** — Given a signed-in **Claude Code**, When `mpa assistant` runs, Then the conversation goes
  through it end to end. *(live — pending: Claude Code is signed out on the test machine; re-login is
  the owner's step)*

## 9. Out of scope

- Using the sign-in tokens directly over HTTP (rejected in ADR 0013).
- Streaming, per-turn model choice in the UI, cost reporting.
- Other agent CLIs (Gemini CLI, etc.) — same pattern, later if asked.

## 10. Open questions

- **Flag drift** — the flags are pinned to Claude Code 2.1.282 and Codex 0.153.4; re-verify on major
  upgrades (DOMAIN-KNOWLEDGE §12).
- **Claude Code `--tools ""` with `--json-schema`** — whether disabling all built-in tools leaves the
  structured-output mechanism working could not be checked live (signed out). *Default:* keep; the
  pending live run (AC-7) settles it.

---

## Constitution Gate

| # | Principle | Status | Notes |
| --- | --- | --- | --- |
| 1 | Spec-first | Pass | This spec + ADR 0013 precede the adapters. |
| 2 | Module-first, CLI-first, UI-agnostic core | Pass | Adapters in `integration/claude-code`, `integration/codex` (+ shared `agent-cli`); selector in `cli/`; core unchanged (architecture test). |
| 3 | Validation discipline | Pass | Reply validated against the envelope schema on our side; tool arguments still validated by the core; offline adapter/selector tests. |
| 4 | User-data safety | Pass | No instance writes; the CLI sees an empty folder and has its tools off; destination disclosed before sending. |
| 5 | Sourced & version-pinned domain knowledge | Pass | Flags and auth behaviour cited in DOMAIN-KNOWLEDGE §12 [S48]–[S53], pinned to the measured versions; the model is never a fact source. |
| 6 | Provider-agnostic & licensing-aware | Pass | Same port; the user's own plan, through the vendor's documented CLI; no credential files read. |
| 7 | Declarative, reproducible pack state | N/A | Does not touch pack state. |
| 8 | Dual-audience progressive disclosure | Pass | Auto-detect + plain sign-in messages for beginners; `MPA_LLM_PROVIDER` and documented flags for experts. |
| 9 | Simplicity, YAGNI & observability | Justified deviation | A process per turn instead of HTTP (ADR 0013) — the only documented route to a sign-in; bounded, logged by size. |
