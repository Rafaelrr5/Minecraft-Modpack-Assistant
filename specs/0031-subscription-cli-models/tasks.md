# Tasks 0031 — Language Model Through Your Claude Code or Codex Sign-in

> **Artifact:** `tasks.md` — ordered, verifiable units of work for [`spec.md`](./spec.md) /
> [`plan.md`](./plan.md). Status mirrors the spec.

| | |
| --- | --- |
| **Spec ID** | `0031` |
| **Status** | `done` (live Claude Code run pending the owner's sign-in — AC-7 / T-0031-10) |

---

- [x] **T-0031-01** — Verify every flag and the auth order against `claude --help` 2.1.282,
  `codex exec --help` 0.153.4 and the official docs; record in DOMAIN-KNOWLEDGE §12 [S48]–[S53].
  ADR 0013 (accepted by the owner's instruction). *(FR-3, FR-4)*
- [x] **T-0031-02** — Shared `agent-cli`: bounded no-shell runner with tree kill, executable lookup
  (npm shim → native binary), reply envelope schema / prompt / validation, env stripping. *(FR-2, FR-3)*
- [x] **T-0031-03** — Codex adapter + `codex login status` check. *(FR-1..FR-4)*
- [x] **T-0031-04** — Claude Code adapter + `claude auth status` check. *(FR-1..FR-4)*
- [x] **T-0031-05** — `MPA_LLM_PROVIDER=claude-code|codex`; auto order keys → Claude Code → Codex;
  sign-in messages; selectors in `assistant`, `quests`, `kubejs` and the desktop services. *(FR-5, FR-7)*
- [x] **T-0031-06** — Disclosure: CLI notes and desktop `AssistantInfo` (`access`, `egress`) + screen.
  *(FR-6)*
- [x] **T-0031-07** — Offline tests (adapters with a fake runner, runner against Node, selector,
  desktop services). *(AC-1..AC-3, AC-6)*
- [x] **T-0031-08** — Live: `mpa assistant` through Codex with tool calls; `quests`/`kubejs
  --describe` dry-runs through Codex; Claude Code signed-out message. *(AC-3..AC-5)*
- [x] **T-0031-09** — Docs: specs index, README, help, `.env.example`, IMPLEMENTATION-LOG, CLAUDE.md,
  DOMAIN-KNOWLEDGE, ADR index.
- [ ] **T-0031-10** — Live Claude Code conversation once the owner signs in again
  (`claude auth login`), including whether `--tools ""` keeps structured output working. *(AC-7)*
