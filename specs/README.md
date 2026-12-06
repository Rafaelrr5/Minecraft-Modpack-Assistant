# Specs

This folder holds the project's **capability specifications** — the heart of our
[Spec-Driven Development](../docs/decisions/0001-spec-driven-development.md) process. Per
[Constitution Principle 1](../memory/constitution.md#principle-1--spec-first-no-capability-without-a-spec),
**no user-facing capability is built without a spec here first.**

## The SDD flow

```
Constitution  →  Spec (what/why)  →  Plan (how)  →  Tasks  →  Implement  →  Verify
   (gate)          spec.md            plan.md       tasks.md     code        tests/AC
```

- **[`../memory/constitution.md`](../memory/constitution.md)** — the supreme gate; every
  spec is checked against it.
- **`spec.md`** — *what & why*: user stories, requirements, acceptance criteria. **No
  implementation detail.**
- **`plan.md`** — *how*: technical approach, data contracts, integrations.
- **`tasks.md`** — ordered, verifiable units of work.

Templates for each live in [`../templates/`](../templates/).

## Layout & numbering

Each capability is a folder:

```
specs/
  NNNN-kebab-case-name/
    spec.md
    plan.md
    tasks.md
```

- `NNNN` is a zero-padded, monotonically increasing id (`0001`, `0002`, …), assigned in the
  order features are *specified* (not necessarily built).
- The name is short kebab-case describing the capability.

## Lifecycle (status)

Every `spec.md` carries a **Status** that moves through:

| Status | Meaning |
| --- | --- |
| `draft` | Being written; not yet agreed. |
| `planned` | Spec agreed; `plan.md`/`tasks.md` authored; ready to build. |
| `in-progress` | Implementation underway. |
| `done` | All acceptance criteria met; constitution gates pass; docs synced. |

`plan.md` and `tasks.md` mirror the spec's status.

## When are specs written?

Per the constitution, specs are authored **when their phase is picked up** — we do not
front-load specs for every future phase (that would be speculative and violate YAGNI). The
two specs below are seeded **now** as worked examples / explicitly-requested features; the
remaining phases get their specs when work on them begins (see the
[roadmap](../roadmap/README.md), which lists the specs each phase will produce).

## Index

| Spec | Capability | Phase | Status |
| --- | --- | --- | --- |
| [0001](./0001-modpack-discovery/spec.md) | Modpack Discovery — conversation → validated Modpack Brief | 1 | done |
| [0002](./0002-system-requirements-prediction/spec.md) | System Requirements Prediction — min/recommended specs | 2 | done |
| [0003](./0003-project-foundation/spec.md) | Project Foundation — toolchain, domain model, CLI skeleton, logging, guarded `InstanceFs` | 0 | done |
| [0004](./0004-modrinth-provider/spec.md) | Modrinth Provider — `ModSourceProvider` interface + Modrinth adapter + contract tests | 0 | done |
| [0005](./0005-pack-state/spec.md) | Pack State — declarative, packwiz-backed pack state (read/write round-trip) | 0 | done |
| [0006](./0006-mod-orchestration/spec.md) | Mod Orchestration — list intake, dependency resolution, categorization → pinned `PackState` | 2 | done |
| [0007](./0007-conflict-preflight/spec.md) | Conflict Detection & Pre-flight — static conflict + keybinding detection over the resolved set → report with proposed fixes | 3 | done |
| [0008](./0008-build-instance/spec.md) | Pack Build & Launch Configuration — pinned `PackState` + `RequirementsReport` → packwiz workspace + launch profile, materialized through the guarded `InstanceFs` | 4 | done |
| [0009](./0009-nvidia-chat-model/spec.md) | NVIDIA Chat-Model Provider — provider-agnostic `ChatModel` port + OpenAI-compatible NVIDIA adapter (agent/LLM boundary) | 4 | done |
| [0010](./0010-crash-diagnosis/spec.md) | Crash & Log Diagnosis — categorize crash/log into the §6.2 taxonomy with remediation; reconcile `0007` suspicions; optional mclo.gs second opinion (read-only) | 4 | done |
| [0011](./0011-ftbquests-generation/spec.md) | FTB Quests Generation — structured definition → validated FTB Quests **SNBT** (real serializer + parse-back, item-namespace/dependency/cycle checks) written through the guarded `InstanceFs` | 5 | done |
| [0012](./0012-kubejs-generation/spec.md) | KubeJS Generation — structured `ScriptDefinition` → validated **KubeJS** scripts (typed emit model + escaped literals + **real-engine parse-back** via a `ScriptValidator` port; quest-event handlers cross-checked against `0011`'s `QuestDefinition` using the shared `questId`) written through the guarded `InstanceFs` | 5 | done |
| [0013](./0013-update-tracking/spec.md) | Update Tracking — pinned `PackState` → read-only report of available updates (changelogs), lockfile diff, hash-lookup identity, and a **regression re-check** that re-runs the `0007` pre-flight over the candidate set | 6 | done |
| [0014](./0014-version-migration/spec.md) | Version Migration — resolved set + new Minecraft/loader target → read-only migration report (per-mod migratable/blocked, new required Java, loader support, pre-flight at the new version) + a **complete-only** migrated `PackState` | 6 | done |
| [0015](./0015-pack-export/spec.md) | Pack Export — pinned `PackState` → a shareable **`.mrpack`** (primary) or **CurseForge `manifest.json`** pack (secondary), a pure/byte-stable projection; unmappable mods surfaced (never fabricated), documents validated by parse-back, archive written only to a chosen path (dry-run default) | 7 | done |
| [0016](./0016-changelogs-sharing/spec.md) | Changelogs & Sharing — generate a **changelog** between two pack versions (reusing `0013`'s lockfile diff; initial-release when no baseline) + Markdown, and bundle it with the `0015` export (archive + `CHANGELOG.md`) into one shareable, byte-stable release (dry-run default) | 7 | done |
| [0017](./0017-conversational-assistant/spec.md) | Conversational Assistant — a guided NL session that drives discovery → orchestration → requirements → pre-flight → build via **native tool-calling** over the `0009` `ChatModel` (additively extended); deterministic core stays the fact-authority, writes stay guarded, graceful no-LLM fallback (closes MVP Blocker A) | 4 | done |
| [0018](./0018-runnable-build/spec.md) | Runnable Build — fetch each pinned mod jar and **hash-verify before writing** it into `mods/` via the guarded `InstanceFs`, making the `0008` build directly launchable (closes MVP Blocker B) | 4 | done |
| [0019](./0019-launch-diagnose-loop/spec.md) | Launch & Auto-Diagnose Loop — opt-in, confirmed local launch with the pinned Java + `-Xmx`, capture logs, auto-route failures into `0010` diagnosis; closes the build→launch→diagnose loop (closes MVP Blocker C; hosted variant → Phase 8) | 4 | done |
| [0020](./0020-nl-quest-script-authoring/spec.md) | NL Quest & Script Authoring — draft structured `QuestDefinition`/`ScriptDefinition` from a high-level description (via `0017`), then funnel through the existing `0011`/`0012` validators + parse-back before any guarded write (VISION #6) | 5 | done |
| [0021](./0021-google-chat-model/spec.md) | Google (Gemini) Chat-Model Provider — second `ChatModel` adapter via Gemini's **OpenAI-compatible** endpoint (env `GEMINI_API_KEY`/`GOOGLE_API_KEY`, Bearer, no SDK) + an `MPA_LLM_PROVIDER` switch (`nvidia`\|`google`, auto-detect) shared by `assistant` and `quests`/`kubejs --describe`; reuses the `0009` port, core untouched | 4 | done |
| [0022](./0022-desktop-app/spec.md) | Friendly Desktop App — an **Electron** GUI over the full lifecycle as a second adapter (main runs the UI-agnostic core in-process; isolated React renderer); dry-run→confirm safety surfaced on screen; Electron-free composition root covered by `npm run check`, Electron shell built by electron-vite (amends ADR 0003 via ADR 0008). All 16 capabilities have a screen (Discover/Assistant converse over a prompt/reply channel); open: a recorded GUI run for AC-1/AC-5 and the UI review (T-0022-13) | Desktop | in-progress |
| [0023](./0023-distribution-gate/spec.md) | Distribution Gate — `unresolved`/`unsatisfied-dependency`/`incompatible` resolution issues **block** build, export and release (no instance, no archive, no plan to confirm, distinct exit code); one explicit `--allow-unsupported` expert override stamps the artifact `MPA-UNSUPPORTED.txt` and renames archives `-unsupported`; a `provider-error` stays *unknown* and only warns | 7 | done |
| [0024](./0024-export-overrides/spec.md) | Export Overrides — ship the pack's real non-mod content (configs, KubeJS, FTB Quests, resource/shader packs) inside `overrides/`, collected read-only through the guarded `InstanceFs` under a **deny-by-default whitelist** (worlds, logs, backups, `mods/` and credential files can never travel), carried **byte-for-byte** and proven by archive parse-back; an artifact with no overrides is declared **mods-only** | 7 | done |
| [0025](./0025-launchable-handoff/spec.md) | Launchable Handoff — project a pinned pack into a **Prism Launcher** instance (`mmc-pack.json` + `instance.cfg`, pinned loader build and `-Xmx`) or **Modrinth App** `.mrpack` import, verified against the launcher's own metadata feed (an unreachable feed stays *unknown*, never a false "missing"); closes the gap ADR 0007 left — the assistant never bootstraps a Minecraft client, the launcher does | 7 | done |
| [0026](./0026-open-source-release-package/spec.md) | Open-Source Opening Package — licence, contributor guide, security policy + threat model, support policy, changelog, GitHub issue/PR templates, and a README maturity table that separates the stable CLI from the alpha desktop app and from `launch`'s documented limits; plus a credential scan of the whole git history. Documentation only — no runtime change | 8 | done |
| [0027](./0027-machine-fit-tuning/spec.md) | Machine Fit & Performance Tuning — read the user's machine (free/total RAM, integrated vs dedicated GPU + VRAM, CPU) against the `0002` report and the pack's heavy features → `fits` / `fits-if-apps-closed` / `does-not-fit` with the arithmetic; detect the GPU the game actually used and fix OS GPU routing (verified by effect); data-file tuning profiles for heavy mods applied dry-run-first with backup + byte-exact undo; after-session log check (GPU, startup, tick lag, OOM). `mpa fit` / `mpa tune` / desktop Machine fit screen; the graphics preference is the one write outside an instance ([ADR 0012](../docs/decisions/0012-gpu-preference-write-outside-instance.md)); `build` caps `-Xmx` at the machine budget | 4/6 || done |
| [0028](./0028-change-history-undo/spec.md) | Change History & Undo — every confirmed write through the guarded `InstanceFs` records an entry (label, per-file before/after SHA-256, folders created) in its backup folder; `history` lists them, `undo` puts every touched file back byte-for-byte (preview by default, refuses on files edited since unless `--force`, all-or-nothing hash-checked restore, itself recorded so it can be undone); atomic replaces make interrupted changes undoable; CLI + desktop History screen (scope: [ADR 0010](../docs/decisions/0010-built-in-scope-pack-safety.md)) | 6 | done |
| [0029](./0029-test-boot-before-keep/spec.md) | Test Boot Before a Change Is Kept — before a request that changes what the game loads is kept, boot the pack headless and offline in an isolated test area (HeadlessMC, MIT); apply only if it reaches a world, otherwise leave the pack description and game files unchanged and show the `0010` diagnosis; honest `partial` when renderer mods can't be tested; one remembered consent (game ownership, automatic runs, ~1 GB download). Needs [ADR 0011](../docs/decisions/0011-test-boot-runner-downloads-game-files.md) (accepted). Fabric on Windows; elsewhere "not tested" with the reason; a test that can't run *right now* (memory, disk, download) refuses the change until retried or explicitly skipped (amended 2026-12-06) | 4/6 | done |
| [0030](./0030-one-click-crash-fixes/spec.md) | One-Click Crash Fixes — turn each `0010` finding into a numbered, previewable fix to the pack (replace a mod built for another Minecraft version with its newest compatible build, add a missing dependency with what it needs, keep a mod off the wrong side, update or — only as its own explicit choice, with a world warning — remove a failing mod, set the needed Java, raise `-Xmx` to the `0002` figure); pack description, launch settings and hash-verified jars change as one request, test-booted (`0029`) and recorded for `undo` (`0028`); "already fixed" / "can't fix" with the reason instead of guesses. `diagnose --fix` + desktop "Fix this" | 4/6 | done |
| [0031](./0031-subscription-cli-models/spec.md) | Language Model Through Your Claude Code or Codex Sign-in — two more `ChatModel` providers (`claude-code`, `codex`) that use the user's own Claude / ChatGPT plan instead of an API key: each turn runs the vendor CLI once as a tool-less model (transcript on stdin, JSON-schema answer validated again, empty temp folder deleted after, no shell, bounded, API-key variables removed); `MPA_LLM_PROVIDER` gains both, auto order keys → Claude Code → Codex; the CLI note and the desktop Assistant name the company and route before sending ([ADR 0013](../docs/decisions/0013-sign-in-cli-as-language-model.md)). Live through Codex (assistant with tool calls, quests/kubejs --describe); live Claude Code run pending the owner's re-login | 4 | done |

> Specs `0003`–`0005` are the **Phase 0 foundation** (authored when the phase was picked up,
> per the constitution). Future specs (e.g. mod orchestration, conflict resolution, crash
> diagnosis, quests) are listed in their roadmap phases and will be added here as they are
> authored.
