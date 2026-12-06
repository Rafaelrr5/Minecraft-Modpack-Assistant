# Implementation log — what each spec actually shipped

> **Not auto-loaded.** Read this when you need the history of *how the code got here* —
> which spec introduced a module, what guarantee it owns, what is deferred. For the
> operating contract (workflow, guardrails, decisions) see [`CLAUDE.md`](../CLAUDE.md);
> for the authoritative per-capability detail see the spec itself under `specs/NNNN-*/`.
>
> Extracted from `CLAUDE.md` on 2026-09-01 to keep the auto-loaded context small.
> Phases 0-7 implemented; Phase 8 (Productization / SaaS) is next.

## Phases 0-7 as shipped

Phase 0 — toolchain, core domain model, Modrinth provider,
  pack state, logging, guarded `InstanceFs`, CLI (specs
  [`0003`](../specs/0003-project-foundation/spec.md)–[`0005`](../specs/0005-pack-state/spec.md)).
  Phase 1 — `discovery` + `discover` CLI turn an idea into validated `ModpackBrief` (spec
  [`0001`](../specs/0001-modpack-discovery/spec.md)). Phase 2 — `orchestration`
  (`src/core/orchestration/`) resolves list + dependencies into pinned `PackState` (spec
  [`0006`](../specs/0006-mod-orchestration/spec.md)); `requirements`
  (`src/core/requirements/`) predicts a `RequirementsReport` from resolved set (spec
  [`0002`](../specs/0002-system-requirements-prediction/spec.md)); both surface via
  `orchestrate [--requirements]`. Phase 3 — `conflicts` (`src/core/conflicts/`) runs read-only
  **pre-flight** over resolved set (duplicate mod ids, declared incompatibilities, Maven
  version-range mismatches, side mismatches, curated known-bad combos, keybinding collisions),
  each finding marked certain/suspected with a proposed fix — applied to nothing — via
  `orchestrate --preflight` (spec [`0007`](../specs/0007-conflict-preflight/spec.md)). Phase 4 —
  `build` (`src/core/build/`) assembles pinned `PackState` into a packwiz tree plus a launch
  profile carrying **predicted numeric Java + `-Xmx`** (spec `0002`), materializes it
  **only** through guarded `InstanceFs` (dry-run default, backup before write, overwrites gated
  behind `--force`); `PackFormat` port gained a pure in-memory `assemble`; surfaced via the
  `build` CLI command (spec [`0008`](../specs/0008-build-instance/spec.md)).
  `npm run check` runs typecheck + lint + build + tests. Phase 4 also opened the **agent/LLM
  boundary**: a provider-agnostic `chat-model` port + a **NVIDIA** adapter
  (`src/integration/nvidia/`, OpenAI-compatible, env-only `NVIDIA_API_KEY`, never logged; no SDK)
  — spec [`0009`](../specs/0009-nvidia-chat-model/spec.md). Phase 4 closes with `crash-diagnosis`
  (`src/core/crash-diagnosis/`): the `diagnose` CLI reads a crash report / `logs/latest.log` through
  the guarded `InstanceFs` (read-only) and categorizes it into the crash taxonomy
  ([§6.2](./DOMAIN-KNOWLEDGE.md#62-crash-categories-taxonomy)) — missing-dependency, mixin-apply,
  out-of-memory, wrong-java, invalid-side, generic — with concrete remediation, ranks the most-likely
  cause first, reconciles spec `0007`'s *suspected* conflicts against the crash, and offers an opt-in
  **mclo.gs** second opinion behind a provider-agnostic `LogAnalysisProvider` port
  (`src/integration/mclogs/`) — advisory, never authoritative; the core does no I/O and applies
  nothing (spec [`0010`](../specs/0010-crash-diagnosis/spec.md)). Live JVM launch/validation stays
  deferred (environment-sensitive → Phase 8). New capabilities continue under SDD. **Phase 5
  (Quests & Scripting Automation) has begun:** `quests` (`src/core/quests/`) turns a structured quest
  definition into **validated FTB Quests SNBT** — a real `snbt/` serializer **+ parser** (the
  parse-back guarantee; no string/regex SNBT, Constitution P3), deterministic ids for byte-identical
  output (P7), and item-namespace/dependency-cycle/duplicate/type validation that **blocks** invalid
  definitions — written **only** through the guarded `InstanceFs` (dry-run default, backup, `--force`)
  via the `quests` CLI command (spec [`0011`](../specs/0011-ftbquests-generation/spec.md)). **KubeJS
  scripting** (`scripts`, `src/core/scripts/`) **closes Phase 5** (spec
  [`0012`](../specs/0012-kubejs-generation/spec.md)): the `kubejs` CLI turns a structured
  `ScriptDefinition` into **validated KubeJS server scripts** — quest-reactive `FTBQuestsEvents`
  handlers + shaped/shapeless recipes — emitted from a typed `emit/` model with **escaped literals**
  (never string-templated, P3) and **parse-checked by a real JS engine** (a `ScriptValidator` port; the
  `node:vm` adapter compiles, never executes) before any guarded write, with handler quest references
  cross-validated against `0011`'s `QuestDefinition` and compiled to the **same** `questId` the SNBT
  carries (P7). **Phase 6 (Updates & Maintenance) is done:** `updates` (`src/core/updates/`, spec
  [`0013`](../specs/0013-update-tracking/spec.md)) turns a pinned `PackState` into a **read-only**
  update report — per-mod newest-compatible lookup over the `ModSourceProvider` version feed, the
  catalog **changelog** + publish date, a human-readable **lockfile diff** (`diffPackState`),
  **hash-lookup** identity for installed jars (unknown hashes surfaced, never guessed, P5), and a
  **regression re-check** (`checkUpdateRegressions`) that re-runs the Phase 3 pre-flight over the
  candidate set so an update never silently adds a conflict; `planUpdate` re-pins accepted updates into
  a new `PackState` but **writes nothing** (applying is the guarded `build`, P4). `migration`
  (`src/core/migration/`, spec [`0014`](../specs/0014-version-migration/spec.md)) **closes Phase 6**:
  `planMigration` re-resolves each mod against a new Minecraft/loader **target**, classifies it
  migratable/blocked/provider-error (blockers **surfaced, never dropped**), reports the **new required
  Java** (reusing `requiredJavaMajor`, §2) and the **loader floor** (reusing `loaderSupportsVersion`,
  §1 — e.g. NeoForge ≥ 1.20.2), re-runs pre-flight at the new version, and pins a migrated `PackState`
  **only when the migration is complete** — never forcing a partial migration (P4/P5). Both are
  read-only behind the provider port and surface via the `updates` / `migrate` CLI commands.
  **Phase 7 (Packaging, Distribution & Misc) has begun:** `export` (`src/core/export/`, spec
  [`0015`](../specs/0015-pack-export/spec.md)) projects a pinned `PackState` into a shareable
  **Modrinth `.mrpack`** (primary) or **CurseForge `manifest.json`** pack (secondary). The document
  assembly is a pure core module — each index/manifest built from a typed model and **validated by
  parse-back** before use (P3), mods a format can't represent surfaced as **unmappable, never
  fabricated** (e.g. a Modrinth mod has no CurseForge numeric id, P5), the projection **byte-stable**
  (P7). The archive is written by the `packaging` adapter (`src/integration/packaging/`) — a
  dependency-free, **timestamp-free store-only ZIP** writer + reader — to a caller-chosen `--out` file
  (never a game instance), **dry-run by default**, no-clobber without `--force` (P4); surfaced via the
  `export` CLI command. `release` (`src/core/release/`, spec
  [`0016`](../specs/0016-changelogs-sharing/spec.md)) **closes Phase 7**: `generateChangelog` projects two
  `PackState`s into a changelog (reusing `diffPackState`, spec `0013`; an absent baseline → an
  initial release with everything added) in structured + **Markdown** form, and `assembleRelease`
  **bundles it with the export** (the archive + a root `CHANGELOG.md`) into one shareable, **byte-stable**
  release — a pure projection (the release date is a supplied input, never clock-read), written through
  the same `0015` packaging adapter (dry-run default, no-clobber without `--force`), surfaced via the
  `release` CLI command (`--from <packwiz dir>` supplies the baseline). **The agent/LLM boundary opened by
  `0009` is now consumed (spec [`0017`](../specs/0017-conversational-assistant/spec.md), done):** the
  `assistant` CLI (`src/core/assistant/`) runs a conversational, guided session that drives
  discovery→orchestration→requirements→pre-flight→build via **native tool-calling** — the `ChatModel` port
  additively extended with `tools`/`toolCalls` (every existing caller untouched). Each model tool-call is
  **validated against a fixed registry before execution** (P3/FR-3), the deterministic capabilities remain
  the sole fact-source (P5), the one write (`apply_build`) is **confirmation-gated** through the guarded
  `InstanceFs` (P4), egress to the LLM is disclosed (FR-9), every routed step is logged with an in-session
  **"why?"**, and a **deterministic keyword fallback** runs when no LLM is configured or one errors (FR-6) —
  closing MVP Blocker A. **Spec [`0018`](../specs/0018-runnable-build/spec.md) (done) closes MVP
  Blocker B — the build is now *runnable*:** the `install` CLI (`src/core/install/`) turns a pinned
  `PackState` into actual jars — for each mod it fetches the pinned `download.url` through an injected
  `JarTransport` port (`fetch`-based adapter in `src/integration/download/`, descriptive `User-Agent`,
  offline contract-tested) and **verifies the bytes against the pinned `hash`/`hashFormat`
  (`node:crypto`) before any write** (P3): a mismatch/HTTP error/transport failure is surfaced as a
  failed entry and **never** becomes a write. Verified jars are written to `mods/<filename>` **only**
  through the guarded `InstanceFs` — additively extended with a binary `write-bytes` change + read-only
  `readBytes` (the text API + every existing caller untouched) — dry-run by default, backup before
  write, `--force` to replace a differing jar (P4); the op is **idempotent** (a jar already present with
  the correct hash is skipped, no fetch, FR-3). In-process, owning the verify/reproducibility guarantees
  end-to-end — no external `packwiz-installer`. **Spec [`0019`](../specs/0019-launch-diagnose-loop/spec.md)
  (done) closes MVP Blocker C — the build is now *launchable*:** the `launch` CLI (`src/core/launch/`)
  reads the build's pinned `mpa-launch.json` (parse-validated, P3), and behind an injectable
  **`GameLauncher`** port (`src/integration/launcher/`, env-sensitive spawn + JDK probe; CI needs no JRE,
  FR-5) the deterministic core **resolves the exact command** — selecting a JDK by **exact major match**
  against the pinned Java + carrying the pinned `-Xmx`/JVM args (spec `0008`/`0002`) — or, when no
  compatible JDK is present, surfaces **actionable install guidance citing DOMAIN §2, never a guessed
  path** (FR-4/P5). Launch is **opt-in + confirmed**: dry-run prints the command and spawns nothing;
  `--apply` spawns, and a **crashed outcome auto-routes the captured log/crash report into the `0010`
  diagnosis** (ranked, with remediation, reconciling `0007` suspicions — FR-2). Launch writes no configs
  (only the game's own output, FR-6); the mechanism choice is [ADR 0007](./decisions/0007-local-launch-adapter.md).
  **Spec [`0020`](../specs/0020-nl-quest-script-authoring/spec.md) (done) adds the natural-language
  front door to Phase 5 authoring:** the `authoring` core (`src/core/authoring/`) lets a user **describe**
  quests/recipes/events in prose — the `0017` `ChatModel` **drafts** the structured
  `QuestDefinition`/`ScriptDefinition` (the `0011`/`0012` input types, never SNBT/JS text, P5), which is
  then validated by the **existing** `0011`/`0012` pipeline — item-namespace/dependency/cycle/type +
  quest cross-ref **and** SNBT/JS **parse-back** — the **source of truth** that **blocks** anything that
  would not load (FR-2/FR-5); a validation failure feeds the exact findings back for a **bounded
  re-draft** (default 2) then surfaces them. The drafted definition funnels through the **identical**
  guarded write path as the hand-written `--def` (dry-run/backup/force, P4), surfaced as
  `quests`/`kubejs --describe` (needs `NVIDIA_API_KEY`; degrades to a clear "use --def" message); the
  expert structured `--def` path is **unchanged** through the same validation (P8).
  **Spec [`0025`](../specs/0025-launchable-handoff/spec.md) (done) makes "launchable" a claim the
  product can keep:** the `launchable` core (`src/core/launchable/`) projects a pinned `PackState` +
  its `0008` launch profile into the artifacts an **already-installed launcher** imports — a Prism
  Launcher instance (`mmc-pack.json` pinning Minecraft + the concrete loader build, `instance.cfg`
  carrying the computed `-Xmx` behind `OverrideMemory=true`) or the `0015` `.mrpack` for the Modrinth
  App — closing the gap [ADR 0007](./decisions/0007-local-launch-adapter.md) deferred: `launch`
  (`0019`) runs a JVM command against an existing game, it never bootstraps a client, and
  [ADR 0009](./decisions/0009-launcher-handoff-for-client-launch.md) settles that the launcher stays
  responsible for the game download, assets and account. Every generated document is **parse-checked
  before it is written** (P3) and every component is **verified against the launcher's own metadata
  feed** through a `LauncherMetaProvider` port: a version the launcher does not publish **refuses**
  the handoff, while an unreachable feed stays **unknown** and warns rather than fabricating a
  verdict (P5). The write is the guarded `InstanceFs` path (dry-run default, backup, `--force`), a
  set `0023` marked `MPA-UNSUPPORTED.txt` is refused without the same `--allow-unsupported` opt-in,
  and the report states plainly what the handoff does **not** do. Whole-instance/world
  backups, uploading/publishing, **hosted/sandboxed launch runners + full client bootstrap
  (assets/auth)**, and **Phase 8 (Productization / SaaS)** are next.

## 2026-12-06 — Spec 0029 amendment (a test that can't run right now refuses the change)

- **Integration (same day, AC-30):** the open problem below is closed — a boot that ends with an error
  but leaves no crash report and no recognised cause is now "unexplained": not kept, not described
  as breaking the pack, with the same retry / keep-without-testing choices.

- **Why:** on the owner's 16 GB laptop free memory is often 0.5–2 GB, so changes were kept "not
  tested" only because memory was low at that moment, which weakened "your pack never breaks".
- **Rule (FR-12/FR-13 amended, AC-26..AC-29; `0030` FR-12/AC-18):** reasons that cannot change by
  waiting (loader, platform, helper build, no Java, no consent) still apply the change, recorded
  "not tested". Reasons that pass with time (low memory, low disk, download failed or unverified,
  test copy not set up, another boot of the same pack running) now refuse it: nothing written, no
  history entry, exit 1, a message with the reason, what to do and both ways forward (run it again,
  or `--no-test-boot`). `--keep-anyway` stays for failed tests only. Low memory is re-checked three
  times, 10 s apart, before refusing. Undo unchanged.
- **Where:** `core/testboot/gate.ts` (`TEMPORARY_NOT_AVAILABLE_REASONS`, `temporary` flag, memory
  re-check), `render.ts`, real ports turn the re-check on; every caller already wrote nothing when
  `apply` was false. Desktop: "Try again" / "Keep without testing" on Build, Install, KubeJS and the
  crash "Fix this" panel, from the structured result.
- **Live:** `install --apply` refused at 1213–1796 MB free (pack needs 2051 MB) after 33 s, files
  unchanged; `--keep-anyway` refused; `--no-test-boot` kept it, recorded "not tested (skipped)". In
  the app the refusal showed both buttons and "Keep without testing" installed after Confirm —
  [`evidencias/live-run-2026-12-06-not-right-now.md`](../specs/0029-test-boot-before-keep/evidencias/live-run-2026-12-06-not-right-now.md).
- **Found (fixed in the integration, AC-30):** in one app run memory recovered on the last re-check and the boot started,
  then the game stopped while creating the world (exit 1, no crash report): a healthy pack was
  refused as "would stop your pack from starting". Such an unexplained stop is no longer called
  broken (see AC-30 above); it is still refused, with retry or keep-without-testing.

## 2026-12-06 — Spec 0031 (language model through a Claude Code or Codex sign-in)

- **What:** two more `ChatModel` providers, `claude-code` and `codex`
  (`src/integration/claude-code/`, `src/integration/codex/`, shared `src/integration/agent-cli/`),
  so `assistant`, `quests`/`kubejs --describe` and the desktop Assistant work with the user's own
  Claude / ChatGPT plan instead of an API key. Each model turn runs the vendor CLI once as a
  tool-less model: whole transcript on stdin, answer forced into `{message, tool_calls}` by the CLI's
  JSON-schema option and validated again, fresh empty temp folder deleted after, no shell (native
  executable, npm `.cmd` shims followed to it), time and size bounds with a process-tree kill, API-key
  variables removed so the sign-in is used ([ADR 0013](./decisions/0013-sign-in-cli-as-language-model.md)).
- **Selection:** `MPA_LLM_PROVIDER` accepts `claude-code` / `codex`; unset, API keys still win
  (NVIDIA → Google), then a signed-in Claude Code (`claude auth status`), then Codex
  (`codex login status`). `resolveLlmProvider` is now async with an injectable sign-in check;
  selectors take `ChatModelDeps`. A missing/expired sign-in says "sign in with that tool", never asks
  for a key; the no-model fallback is unchanged.
- **Disclosure:** CLI notes and the desktop Assistant (`AssistantInfo.access`, `.egress`) name the
  company and route ("to OpenAI through your Codex sign-in (your ChatGPT plan's limits apply)").
- **Live:** through Codex — a guided session with `build_brief`, `resolve_mods`, `run_preflight`
  calls, and `quests`/`kubejs --describe` dry-runs ([evidence](../specs/0031-subscription-cli-models/evidencias/live-codex-2026-12-06.md)).
  Claude Code was signed out here: its plain sign-in message shown live; a live Claude conversation is
  pending the owner's `claude auth login`.

## 2026-12-06 — Spec 0022 T-0022-10 (Discover and Assistant screens)

- **Desktop:** the last two `planned` capabilities now have screens; every capability in
  `src/desktop/shared/capabilities.ts` is `implemented`. Each conversation is one guarded call
  (`mpa:discover`, `mpa:assistant`) that runs the CLI's own loop (`runDiscover`, 0001;
  `runAssistantSession`, 0017) unchanged over `src/desktop/interactive-session.ts`: lines stream as
  `LOG_EVENT`, questions go out as `PROMPT_EVENT (id, prompt, kind)` and come back as `REPLY_EVENT`.
  Services in `src/desktop/interactive-services.ts`; `main/interactive.ts` binds the session to
  `ipcMain` and `guardReply`.
- **Guarantees:** one reply listener per open question, removed on answer, cancel or window close
  (tested with a fake bus); the assistant's build write is answered only by the on-screen Confirm
  (`yes`/`no`), never typed text; before a model session the screen shows the provider the
  `MPA_LLM_PROVIDER` selector picks and what is sent, and needs a tick plus Start; with no key it
  runs the CLI's deterministic mode. Discover writes nothing; "Use this brief" carries version,
  loader, theme and playstyle into Resolve, which can suggest mods that fit the brief.
- **Spec 0022 reconciliation:** T-0022-06 and T-0022-15 closed on CI evidence (run 47470970616,
  `main` passing); T-0022-13/14 partial; spec stays `in-progress` until a recorded GUI run covers
  AC-1/AC-5 and the UI review is done.
- **Run after the merge with 0027/0030:** `desktop:smoke` and `desktop:e2e` pass (real offline
  Discover conversation, Assistant disclosure with nothing sent before Start); screenshots taken.
  Not run: a live model session with a real key.
- **Integration (same day):** `diagnose --fix` caps a memory fix at this PC's budget from `0027`;
  `tune` no longer lists settings files of mods that are not in the pack; an inline checkbox inside a
  form grid now sits on one row with its label (CSS specificity); `diagnose --fix --apply` no longer
  claims to be read-only.

## 2026-12-06 — Spec 0030 (one-click crash fixes)

- **Spec [`0030`](../specs/0030-one-click-crash-fixes/spec.md) (done — live: a fix passed a real test
  boot in 78 s and was undone byte-for-byte; the desktop flow ran end to end):** new core module
  `src/core/crash-fixes/` turns each `0010` finding into a numbered fix, "already fixed" or "can't fix"
  with the reason. Mod builds come from `resolveModpack` (spec 0006, release first) with a brief built
  from the pack; memory from `predictRequirements` (0002) with an optional cap (the `0027` seam); Java
  from DOMAIN-KNOWLEDGE §2. Chosen fixes become one request — packwiz files, `mpa-launch.json` and
  hash-verified jars (`planDownload`, 0018) — gated by `testBootStep` (0029) and applied through the
  guarded `InstanceFs` with a `Fix: …` label, so `mpa undo` reverses it (0028). Removals are never part
  of `all` and carry a sourced world warning (DOMAIN-KNOWLEDGE §6.4). CLI `diagnose --fix [n|n,m|all]
  [--apply]` (+ test-boot flags, `--json`); desktop channel `mpa:diagnose-fix` with guard schema and a
  "Fix this" panel on the Explain-a-crash screen.

## 2026-12-06 — Spec 0027 (machine fit & performance tuning)

- **Decision:** [ADR 0012](./decisions/0012-gpu-preference-write-outside-instance.md) accepted — the
  Windows per-program graphics preference is the one write outside a game instance: own port, the
  previous value recorded before the write, read back after it, exact undo with `mpa tune --undo-gpu`,
  keys restricted to `HKCU\Software\`.
- **Spec [`0027`](../specs/0027-machine-fit-tuning/spec.md) (done — closed after a read-only check of
  a real Prism session: the RTX in the log, the preference already set; see
  [`evidencias/real-session-2026-12-06.md`](../specs/0027-machine-fit-tuning/evidencias/real-session-2026-12-06.md)):** core `src/core/fit/`
  (budget = total − 4096 MB OS − 1024 MB Java overhead; verdict `fits` / `fits-if-apps-closed` /
  `does-not-fit` / `unknown`; heavy features and tuning profiles as data; GPU rules; session-log
  check), ports `src/core/ports/machine.ts`, adapters `src/integration/machine/` (node:os + one hidden
  PowerShell query, tasklist, registry via PowerShell read / `reg.exe` write). CLI `mpa fit`,
  `mpa fit --after-session`, `mpa tune [--gpu] [--apply]`, `mpa tune --undo-gpu`; desktop Machine fit
  screen. `build` caps the `-Xmx` it writes at the machine budget (FR-8). Sources: DOMAIN-KNOWLEDGE §11
  [S30]–[S45]; the Constitution P5 gate is closed.
- **Planning amendments:** GPU fix confirmed by the next game log (no hidden GL probe), "set, not
  confirmed yet" until then; tuning keys changed only when the mod's own file already has them;
  verdict `unknown` when the need is not known; Prism refusal covers every apply into its instance.
- **Live:** read-only `mpa fit` on the development laptop; tune preview (zero bytes) → apply → undo
  (byte-identical) on a throwaway instance; registry round-trip on a throwaway key, deleted —
  [`evidencias/live-fit-2026-12-06.md`](../specs/0027-machine-fit-tuning/evidencias/live-fit-2026-12-06.md).
  Found and fixed during the run: Windows answers `reg.exe` errors in the display language, so reads
  moved to a language-independent JSON query; Prism stores `JavaPath` with `/`, Windows names the
  preference with `\`, so the path is normalised.
- **Gates:** `npm run check` 746 tests / 739 pass / 0 fail / 7 skipped (baseline 711);
  `desktop:typecheck` and `desktop:build` green; gitleaks no leaks.
- **Open:** confirmation on a real game session, and a desktop screenshot/smoke run (the game and GUI
  could not run during this change).

## 2026-12-04 — Spec 0029 (test boot before a change is kept)

- **Decision:** [ADR 0011](./decisions/0011-test-boot-runner-downloads-game-files.md) accepted — for
  test boots only, HeadlessMC (MIT), pinned by sha256, may download game files into the assistant's
  own cache; sign-in and play stay with the launcher. One remembered consent (owns Minecraft, mods run
  automatically, ~1 GB download and where it is stored).
- **Spec [`0029`](../specs/0029-test-boot-before-keep/spec.md) (done, Fabric on Windows):** `build`,
  `install` and `kubejs` run the core gate (`src/core/testboot/`) before their guarded apply: the
  request (a build's description plus the jars `install` will write) is booted in a copy of the game
  folder exactly as it would be after the change; it is applied only on a pass, and the result is
  stored with the `0028` entry. Renderer mods (Sodium, and mods that need it) are left out and the pass
  reads "partly tested". A new `0010` category names a mod built for another Minecraft version.
  Runner: `src/integration/testboot/` (download + sha256 pins, game-file sha1 check, isolated
  environment, time limit, one boot per pack, evidence kept, identical passes reused). CLI
  `testboot`; flags `--no-test-boot`, `--keep-anyway`, `--test-time-limit`; desktop Test boot screen
  and controls on Build/Install/KubeJS.
- **Live run:** pass 69 s, reuse 1 s, Sodium partial 65 s, bad update refused in 21 s with nothing
  written, 20 s limit, hard kill — [`evidencias/live-run-2026-12-04.md`](../specs/0029-test-boot-before-keep/evidencias/live-run-2026-12-04.md).
  Seven defects found and fixed in that run (listed there).
- **Fix:** `build --apply` / `install --apply` no longer print "Dry-run — nothing written" while writing.

## 2026-12-04 — Spec 0028 (change history & undo) + release-channel and doctor fixes

- **Scope decision:** [ADR 0010](./decisions/0010-built-in-scope-pack-safety.md) — only what keeps a
  pack safe is built in; account/game/Java belong to the launcher (ADR 0009); third-party mods are
  fetched on demand from their source; cosmetics/voice/HUD/hosting are out. Licences checked:
  HeadlessMC and packwiz MIT (reusable); Prism and emendator GPL-3.0 and Crash Assistant "all rights
  reserved" (ideas only, never code).
- **Spec [`0028`](../specs/0028-change-history-undo/spec.md) (done):** the guarded seam now records
  `.mpa-backups/<id>/.mpa-change.json` for every confirmed apply (label, per-file before/after SHA-256,
  created folders; exclusive id claim; atomic temp+rename replaces; `applying` → `applied`). The
  `history` core (`src/core/history/`) lists entries and plans an undo as an ordinary guarded plan
  (`copy` from the hash-checked backup, `delete`, `remove-dir`), refusing on drift unless forced and on
  any missing/tampered copy. CLI `history` / `undo`; desktop History & undo screen. Live run (Modrinth,
  Fabric 1.21.1): build (6 files) → install (3 jars) → undo install → undo build refused on an edited
  `pack.toml` → `--force` → instance back to empty; evidence in
  [`specs/0028-change-history-undo/evidencias/`](../specs/0028-change-history-undo/evidencias/).
- **Fix — release channel (spec 0006 FR-11):** resolution, updates and migration pin the newest
  **release**; betas/alphas only as fallback (a user already on a pre-release is still offered newer
  pre-releases). Before: `sodium` for Fabric 1.21.1 resolved to `0.8.14-beta.3` with `0.8.13` released.
- **Fix — doctor Java:** doctor now uses the launcher's own JDK discovery (JAVA_HOME, MPA_JDKS, PATH)
  and lists every Java found; before it probed only PATH and reported Java 8 while `launch` used 21.
- **Fix — CLI usage errors:** a mistyped option prints one plain line and exits 2 (no stack trace);
  unexpected errors print the message only (`MPA_DEBUG=1` for the stack).
