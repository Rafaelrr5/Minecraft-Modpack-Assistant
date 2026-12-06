# ADR 0013 — The user's own Claude Code / Codex sign-in may serve as the language model (a local agent CLI run as a model)

| | |
| --- | --- |
| **Status** | `accepted` (by the project owner's instruction, 2026-12-06) |
| **Date** | 2026-12-06 |
| **Deciders** | Project owner |
| **Related** | Spec [`0031`](../../specs/0031-subscription-cli-models/spec.md); specs `0009`, `0017`, `0020`, `0021`, `0022` (FR-7); [ADR 0006](./0006-native-packwiz-io.md) (no shell-out for pack I/O); Constitution P2, P4, P6, P9 |

---

## Context

Every language-model feature (the guided `assistant`, `quests`/`kubejs --describe`, the desktop
Assistant) needed an API key (NVIDIA or Google, specs `0009`/`0021`). Many users already pay for a
**Claude** or **ChatGPT** plan and are signed in to the **Claude Code** or **Codex** command-line
tools, but have no API key. The owner asked that the features also work through those sign-ins.

Neither vendor offers a documented way for a third-party program to reuse that sign-in over HTTP; the
supported, documented route is to run the vendor's own CLI non-interactively (`claude -p`,
`codex exec`) — docs/DOMAIN-KNOWLEDGE.md §12. Those CLIs are **agents**: by default they can read
files, run commands, browse and load the user's own tools. Running one is a new kind of dependency
for this project: an external program started per model turn, rather than an HTTP call
(ADR 0006 records our preference for in-process work over shelling out, for pack I/O).

## Decision

**We will allow the `ChatModel` port to be served by the user's own Claude Code or Codex sign-in,
by running that CLI as a stateless, tool-less model — one bounded child process per turn — and
never as an agent.** Concretely:

- Two adapters in `integration/` (`claude-code`, `codex`) behind the unchanged `ChatModel` port;
  selected by `MPA_LLM_PROVIDER=claude-code|codex`, or auto-detected after API keys when the CLI
  reports a sign-in.
- The CLI only answers: its tools, MCP servers, plugins, user/project settings and session files are
  switched off with its own documented flags; it runs in a fresh, empty temporary folder deleted
  afterwards; the transcript goes on stdin; the answer must match a JSON Schema and is validated
  again on our side; time and output size are bounded and the whole process tree is killed on
  timeout or cancel.
- It is started **without a shell** (the real executable, never an npm `.cmd` shim through
  `cmd.exe`), with the API-key variables removed from its environment so the sign-in — not a key —
  is used. We never read or copy the CLI's credential files.
- Who receives the conversation is named before anything is sent: "Anthropic through your Claude
  Code sign-in" / "OpenAI through your Codex sign-in", with the plan's limits.

## Options considered

- **Option A — run the official CLI as a sandboxed model (chosen).** Uses only documented flags;
  the sign-in stays inside the vendor's tool; works today. *Cons:* a process per turn (seconds of
  start-up), flag drift across CLI versions, and the CLI's own guardrails are only as strong as its
  flags — mitigated by an empty working folder and tools switched off.
- **Option B — call the vendors' HTTP APIs with the sign-in's tokens.** Faster, but it means
  reading the CLI's credential files and using an undocumented route; unacceptable (secrets,
  terms of use).
- **Option C — API keys only (status quo).** Simplest, but excludes users whose access is a plan,
  which is exactly what the owner asked to fix.

## Consequences

- **Positive:** every language-model feature works for anyone signed in to Claude Code or Codex,
  with no key handled by this app; the core and the port are unchanged (P2/P6).
- **Negative / trade-offs:** each turn starts a process (slower than HTTP); the adapters depend on
  CLI flags that may change — they are pinned to the versions verified in docs/DOMAIN-KNOWLEDGE.md
  §12 and must be re-checked on upgrade; usage counts against the user's plan limits.
- **Follow-ups:** re-verify flags when a CLI major version changes; a live Claude Code run once the
  owner signs in again (spec `0031` evidence).

## Relationship to the constitution / vision

Serves the vision's "anyone, beginner or expert" (no key to obtain) and **P6** (another provider
behind the same port, chosen by the user). **P4**: the CLI sees none of the user's files and cannot
act; the conversation's destination is disclosed before sending. **P2**: adapters only, core
untouched. **P9**: bounded runs, logs carry sizes, never the transcript.
