# Tasks 0022 — Friendly Desktop App (Electron)

> **Artifact:** `tasks.md` — ordered breakdown of [`plan.md`](./plan.md). Each task: deliverable,
> maps-to, done-when.

| | |
| --- | --- |
| **Spec ID** | `0022` |
| **Status** | `in-progress` |
| **Plan** | [`plan.md`](./plan.md) |

---

## Conventions

- Tasks numbered `T-0022-XX`, ordered by dependency.
- "Done when" must actually be met (Constitution P3); test-first where sensible.
- `[ ]` not started · `[x]` done · `[~]` partially done — the sub-bullet names exactly which
  screens landed and which are still only available from the CLI. A partial task is never treated
  as done, and the UI never offers the part that has not landed.

## Task list

### SDD & guardrails

- [x] **T-0022-01 — ADR + spec/plan/tasks**
  - **Deliverable:** ADR `0008-desktop-app-electron.md`; `specs/0022-desktop-app/{spec,plan,tasks}.md`.
  - **Maps to:** Constitution P1.
  - **Done when:** all four exist, Constitution Gate filled, ADR index + doc maps updated.

- [x] **T-0022-02 — Extend the architecture guard**
  - **Deliverable:** `src/architecture.test.ts` + `eslint.config.js` forbid `core/** → desktop`.
  - **Maps to:** FR-1, AC-3.
  - **Done when:** the test asserts no `desktop` specifier in `core/**`; lint rule present; green.

### Electron-free backbone (covered by `npm run check`)

- [x] **T-0022-03 — IPC contract types**
  - **Deliverable:** `src/desktop/shared/ipc-contract.ts` — channel names + per-capability
    request/result types (reusing existing domain types), no Electron/React import.
  - **Maps to:** FR-3, AC-8.
  - **Done when:** typechecks; imported by services + (later) preload/renderer.

- [x] **T-0022-04 — Composition root `services.ts`**
  - **Deliverable:** `src/desktop/services.ts` — builds the port set once; one typed method per
    capability delegating to the existing core functions; optional `write` for streaming;
    `apply`/`force` forwarded to the core. Electron-free.
  - **Maps to:** FR-1, FR-2, FR-4, FR-5, AC-8.
  - **Done when:** typechecks/lints; every capability has a method calling the real core entry.

- [x] **T-0022-05 — `services.test.ts`**
  - **Deliverable:** `node:test` over `services.ts` with fake ports (in-memory FS, stub provider).
  - **Maps to:** FR-4, AC-2, AC-8; Constitution P3.
  - **Done when:** asserts delegation + dry-run (no write w/o apply) + force-on-overwrite; passes
    under `npm test`.

### Electron shell (built by electron-vite; out of `npm run check`)

- [x] **T-0022-06 — Toolchain + package wiring**
  - **Deliverable:** add desktop devDeps + `desktop:dev|build|dist|typecheck` scripts to
    `package.json`; `electron.vite.config.ts`; `electron-builder.yml`; `src/desktop/tsconfig.json`;
    exclude `src/desktop/{main,preload,renderer}/**` from root `tsconfig*.json`; add eslint ignores.
  - **Maps to:** FR-8, FR-9, AC-7.
  - **CI hardening (t_3ab2db5f):** synchronize `package-lock.json` with the declared desktop
    dependencies. Require `desktop:typecheck` and `desktop:build` in the existing CI job,
    in addition to the unchanged core/CLI gates. This supersedes the on-demand-only desktop
    checks in plan section 7; GUI execution and installer packaging remain separate.
  - **Done when:** a clean dependency install with `npm ci`, `npm run check`,
    `npm run desktop:typecheck`, and `npm run desktop:build` all pass; the resulting commit's
    remote CI passes too. Commit/push and remote verification require explicit authorization.
  - **Local verification:** Windows, Node 24.19.0 / npm 11.17.0: `npm ci` passed twice without
    changing the lockfile; `npm run check` passed (392 tests, none skipped); desktop typecheck
    and build passed. No GUI runtime or installer claim. The task remains open pending an
    authorized commit and clean-checkout/remote CI verification on the CI Node 22 environment.
  - **Closed (reconciled 2026-12-06):** the remaining condition — a clean `npm ci` and the desktop
    gates passing in remote CI on Node 22 — is met. Evidence: `package.json` carries the
    `desktop:dev|build|dist|typecheck` scripts; `electron.vite.config.ts`, `electron-builder.yml` and
    `src/desktop/tsconfig.json` exist; the root `tsconfig.json` excludes
    `src/desktop/{main,preload,renderer}`; `.github/workflows/ci.yml` runs `npm ci` then the core
    gates plus `desktop:typecheck` and `desktop:build` on Node 22; the CI badge for `main` reads
    *passing* for run 47470970616 (commit `0eaf076`, the current `main`). Locally on that commit:
    `npm run check`, `desktop:typecheck` and `desktop:build` pass.

- [x] **T-0022-07 — Main process + preload**
  - **Deliverable:** `main/index.ts` (BrowserWindow w/ contextIsolation, no nodeIntegration,
    sandbox), `main/ipc.ts` (handlers → services, streaming write), `main/interactive.ts`
    (IPC-backed `DiscoverIo`/`AssistantIo`), `preload/index.ts` (typed `window.mpa`).
  - **Maps to:** FR-3, FR-6, AC-3.
  - **Done when:** app boots; renderer reaches a capability through the preload only.
  - **Preload runtime fix (t_683f3196):** the bridge never executed. Two independent causes, both
    invisible to `desktop:build`: (a) `main/index.ts` loaded `../preload/index.js` while the build
    emitted `index.mjs`; (b) a **sandboxed** preload cannot be an ES module, so even the correct
    `.mjs` path would not have run. Fixed by building the preload as CommonJS (`index.cjs`) and
    deriving the filename in both the build config and the main process from the new Electron-free
    `src/desktop/shared/preload-path.ts`. A `preload-error` listener now logs instead of failing
    silently.
  - **Verification:** `src/desktop/preload-path.test.ts` (5 tests, in `npm run check`) guards the
    drift and the hardened posture; `npm run desktop:smoke` (`scripts/desktop-smoke.mjs`) launches
    the built app and asserts `window.mpa`, a read-only `doctor` round-trip through the preload into
    the core, and the absence of `require`/`process`/`ipcRenderer` in the renderer. Negative control:
    renaming the built preload back to `index.mjs` makes the smoke run exit 1. `interactive.ts` and
    the remaining screens stay covered by T-0022-10.
  - **IPC boundary hardening (t_d602e714):** the handlers forwarded renderer payloads straight into
    the core, and the contract's TypeScript types are erased at build time — nothing checked the
    values at runtime, and nothing checked *who* was calling. Added the Electron-free
    `src/desktop/shared/ipc-guard.ts` (per-channel payload schema that rebuilds the payload from
    known keys only, so unknown keys such as `defPath` are refused rather than forwarded; size
    bounds; the trusted-renderer rule — own top-level frame only; navigation / window-open /
    webview / permission policy) plus the thin `main/guard.ts` adapter. `main/ipc.ts` now registers
    every channel through ONE guarded helper, `main/interactive.ts` guards the reply event, and
    `main/index.ts` installs the window and session policies (`webviewTag: false`).
  - **Verification:** `src/desktop/ipc-guard.test.ts` (21 tests in `npm run check`) covers malformed
    payloads, unknown keys, prototype keys, bounds, sub-frame/foreign senders, navigation and
    permissions, plus drift guards asserting the Electron-only wiring actually calls the guard. The
    smoke harness additionally proves it live: two refusals from the real main process and a denied
    `window.open`; stubbing `validateInvocation` to pass everything makes those checks FAIL.

- [x] **T-0022-08 — Renderer shell + Build slice (vertical)**
  - **Deliverable:** React root + nav; shared components (`PlanView`, `ConfirmDialog`,
    `LogStream`, beginner/expert `Toggle`); **Build** screen end-to-end (plan → Confirm → apply
    via guarded FS → streamed log).
  - **Maps to:** FR-2, FR-4, AC-1, AC-2.
  - **Done when:** a build dry-run shows the plan and writes nothing; Confirm applies with backup.
  - **Closed by t_20789b41.** The shell now derives navigation from
    `src/desktop/shared/capabilities.ts`, the single registry of what the GUI implements, and the
    placeholder screen is gone: `App.tsx`'s `SCREENS` map is the only route, `goTo` refuses an id
    with no screen, and unimplemented capabilities are listed as plain text with their CLI command.
    `src/desktop/capabilities.test.ts` fails the build if `SCREENS` and the registry ever disagree
    (negative controls confirmed: flipping a capability to `implemented`, or adding a screen for a
    planned one, each turn the suite red). Cross-screen state moved into `renderer/workflow.ts`, so
    the instance folder and mod list carry forward instead of being retyped per step.

### Remaining screens

- [x] **T-0022-09 — Read-only screens:** doctor, orchestrate (+requirements/preflight), diagnose,
  updates, migrate. **Maps to:** FR-2, AC-6. **Done when:** each renders the structured report in
  beginner + expert views.
  - **Started by t_20789b41:** doctor, orchestrate (Resolve — dependencies, requirements and
    pre-flight in one pass) and diagnose.
  - **Closed by t_ab9cdfdf:** `updates` and `migrate` now have real screens. Updates leads with the
    regression verdict rather than a version count — "3 updates available" is not useful if two of
    them break the pack — and offers no write control at all; taking an accepted update is the
    guarded Build path (spec 0013 FR-7). Migrate states the single all-or-nothing verdict (spec 0014
    FR-6), names every mod with nothing to move to, and likewise never writes. The e2e harness
    asserts both screens expose zero write controls.
- [x] **T-0022-10 — Interactive screens:** discover, assistant (via `interactive.ts`). **Maps to:**
  FR-6, FR-7, AC-5. **Done when:** Q/A turns + streaming work; egress disclosed; no-key degrades.
  - **Shipped:** both are `implemented` in `src/desktop/shared/capabilities.ts`; no capability is
    `planned` any more (the sidebar's "Not in the app yet" block renders only when one is).
    Each conversation is one guarded `invoke` (`mpa:discover`, `mpa:assistant`) that runs the CLI's
    own loop unchanged — `runDiscover` (0001) and `runAssistantSession` (0017) — over the
    Electron-free session in `src/desktop/interactive-session.ts`: `write` streams a `LOG_EVENT`,
    `question` sends `PROMPT_EVENT (id, prompt, kind)` and resolves on the matching `REPLY_EVENT`.
    `main/interactive.ts` binds it to `ipcMain` + `guardReply`; `src/desktop/interactive-services.ts`
    holds the two service methods.
  - **Turns + streaming:** the renderer (`components/Conversation.tsx`) keys every event by a
    session id it picks (validated as 1-64 plain characters; a live id cannot be reused), shows the
    transcript, and offers an answer box. Discover ends with the brief rendered for confirmation and
    a "Use this brief" step that carries version, loader, theme and playstyle into Resolve, where a
    new option asks the resolve to suggest mods that fit it. Discover writes nothing.
  - **Egress (FR-7):** the Assistant screen first reads `mpa:assistant-info` — the
    `MPA_LLM_PROVIDER` decision from key *presence* only, nothing constructed or contacted — and
    shows which provider would be used and what would be sent; a model session needs a ticked
    acknowledgement and an explicit Start. **No key:** the screen says so and starts the same
    deterministic mode as `mpa assistant`, with the CLI's own note in the transcript.
  - **Writes:** the assistant's only write (`apply_build`) keeps the core's in-dialogue gate; its
    prompt is tagged `confirm-write`, the screen shows the shared `ConfirmWrite` card (overwrite
    needs the extra tick), and the main process accepts only `yes`/`no` for that question, so typed
    text cannot stand in for Confirm.
  - **Cleanup:** cancel (End conversation, leaving the screen, or the window closing) rejects the
    pending question with `SessionCancelledError`, removes its reply listener, and the call resolves
    with exit code 130; every finished conversation is cancelled and forgotten in a `finally`.
  - **Verification (`npm run check`):** `src/desktop/interactive-session.test.ts` (9 — listener
    count 1 while asking and 0 after answer/cancel/closed window, foreign or mismatched replies
    ignored, write confirmation ignores typed text, duplicate id refused, a drift guard that reads
    the core prompts, the real Discover loop end-to-end over a fake bus, and a mid-conversation
    close); `src/desktop/interactive-services.test.ts` (6 — no-key info and degrade, provider
    selection without construction, `noLlm`, and a scripted model proving "no" writes nothing and
    Confirm applies once through the guarded writer); `src/desktop/ipc-guard.test.ts` (+2 — the new
    schemas refuse unknown keys such as `apiKey`/`provider`, bad ids, and the wiring drift guards).
    Negative controls: removing the confirm-write filter fails 2 tests; removing the listener
    removal fails 7. `desktop:typecheck` and `desktop:build` pass.
  - **Not yet run:** the GUI itself. `desktop:smoke` (now also expects the Discover and Assistant
    nav items) and `desktop:e2e` (now holds a real Discover conversation, carries the brief into
    Resolve, and checks the Assistant discloses and sends nothing before Start) were extended but
    not executed in this change; screenshots and a live model session are also outstanding.
  - **Run 2026-12-06 (after the merge with 0027/0030):** `desktop:smoke` and `desktop:e2e` pass,
    including the real offline Discover conversation (2 questions, follow-up, brief confirmed, version
    and loader carried to Resolve) and the Assistant's disclosure with nothing sent before Start;
    `desktop:screenshot` captured both screens (no-key notice and "Start without a language model"
    shown). Still outstanding: a live model session with a real key.
- [x] **T-0022-11 — Remaining write screens:** install, launch, quests, kubejs (+ `describe`),
  export, release — each Confirm-gated. **Maps to:** FR-4, FR-5, AC-2, AC-4. **Done when:** each
  writes only after Confirm; NL `describe` validated by the `0011`/`0012` pipeline before write.
  - **Started by t_20789b41:** install and launch, both Confirm-gated (install additionally requires
    a second, explicit acknowledgement before overwriting existing jars; launch shows the exact
    resolved command before it will spawn anything).
  - **Closed by t_ab9cdfdf:** quests, kubejs (both with the `describe` path), export and release.
    Each follows the same model — preview first, `ConfirmWrite` second, overwrite a third separate
    decision — and the authoring screens offer no write control at all until generation produced a
    plan, so an invalid definition is structurally unwritable rather than merely discouraged. Export
    and release honour the distribution gate (spec 0023) with no override control in the UI, and
    release renders the changelog before the archive is cut. The e2e harness asserts all four refuse
    to offer their write control before a preview, and that assertion was proven to fail when the
    guard was removed.
  - **Enabling change:** `runQuests`, `runKubeJs`, `runExport` and `runRelease` gained an optional
    `onDetail` observer so the GUI receives the structured report/plan/artifact/changelog instead of
    parsing rendered prose. The CLI path is unchanged; `src/desktop/services.test.ts` covers the new
    payloads.
  - **Pasted-JSON shape guard:** the authoring screens validate the *shape* of a pasted definition
    before handing it over. The core validates content and reports findings, but assumes the shape —
    an arbitrary object throws from inside the serializer and would reach the user as a stack trace.

### Packaging, polish, docs

- [x] **T-0022-15 — Desktop CI gate**
  - **Deliverable:** required `desktop:typecheck` and `desktop:build` steps in the existing
    CI job; lockfile synchronized with the already-declared desktop dependencies. Plus a required
    runtime `desktop:smoke` step (t_683f3196): a green build does not prove the packaged GUI has a
    working preload bridge, so CI runs the built app headlessly and asserts `window.mpa`. And a
    required `desktop:e2e` step (t_20789b41): a working bridge does not prove the *flow* works, so
    CI drives Resolve → Build → Install → Launch → Diagnose through the real UI against a throwaway
    instance and independently asserts that folder was not modified.
  - **Maps to:** FR-9, AC-9, AC-3, AC-1.
  - **Done when:** `npm ci`, `npm run check`, `npm run desktop:typecheck`,
    `npm run desktop:build`, `node scripts/desktop-smoke.mjs` and `node scripts/desktop-e2e.mjs`
    pass; the workflow retains the core/CLI gate without an installer step.
  - **Closed (reconciled 2026-12-06):** `.github/workflows/ci.yml`'s `build · lint · test` job runs
    exactly that list, in order, on Node 22 (`npm ci` → typecheck → lint → build → test →
    `desktop:typecheck` → `desktop:build` → `node scripts/desktop-smoke.mjs` →
    `node scripts/desktop-e2e.mjs`), with no installer step; the installer lives in the separate
    `windows-installer` job. The `main` badge reads *passing* for run 47470970616 (commit `0eaf076`),
    and that run published the `windows-installer` artifact. The smoke/e2e additions made by
    T-0022-10 have not run in CI yet — they run on the next push.

- [x] **T-0022-12 — Packaging:** `desktop:dist` → Windows installer. **Maps to:** FR-8, AC-7.
  **Done when:** an installer is produced on the host OS.
  - **Shipped:** `npm run desktop:dist` builds `release/MinecraftModpackAssistant-Setup-<version>-x64.exe`
    (NSIS) and then writes `release/SHA256SUMS.txt`. The app icon is generated from code by
    `scripts/generate-icon.mjs` into `build-resources/icon.ico` (not `build/`, which this repo
    git-ignores as a compiler output dir, so an icon there would be missing from a clean checkout);
    `package.json` gained `author`, and `electron-builder.yml` a `copyright`, a space-free
    `artifactName`, and the icon. Signing is stated explicitly as absent for the alpha via
    `signExecutable: false` — **not** `signAndEditExecutable: false`, which would also skip the
    resource-edit pass that stamps the icon and metadata while still exiting 0.
  - **Verified on Windows 11 build 26200, x64:** `desktop:dist` exit 0 with no "default Electron
    icon" and no "author is missed" warning; the installed `.exe` reports ProductName / CompanyName
    / LegalCopyright / FileVersion and carries the generated icon (extracted and inspected, not the
    Electron atom); `certutil -hashfile` independently reproduced the published SHA-256; silent
    install → the **installed** app launched with `MPA_SMOKE=1` and all 7 preload-bridge checks
    passed (the packaged-app counterpart of T-0022-11, which only covered the unpackaged bundle) →
    silent uninstall removed the program directory, both shortcuts and the HKCU uninstall entry
    while a sentinel file under `%APPDATA%` survived (`deleteAppDataOnUninstall: false`,
    Constitution P4).
  - **Superseded premise:** the card's original evidence (a `winCodeSign` symlink-permission failure)
    was observed on electron-builder 25. On 26 the unsigned Windows build no longer extracts that
    bundle and the NSIS stage completes on a normal, non-elevated user session. Documented in
    `docs/RELEASE.md` as an environment requirement should signing reintroduce it, not as a config
    bug to patch.
  - **Guards added inside `npm run check`:** `src/desktop/icon.test.ts` (committed icon is
    byte-identical to its generator, is a valid multi-size ICO, and is not git-ignored) and
    `src/desktop/packaging.test.ts` (product metadata, explicit signing posture, checksum step still
    chained, packaging globs still cover the CommonJS preload). Both proven to fail when their
    subject breaks.
  - **CI:** a `windows-installer` job builds the real installer on `windows-latest`, re-checks the
    icon and the checksums, and uploads the `.exe` + `SHA256SUMS.txt` as artifacts. Not yet exercised
    on GitHub — nothing was pushed from this run.
- [~] **T-0022-13 — Polish:** apply `frontend-design`; cohesive, distinctive UI; dual-audience.
  **Maps to:** NFRs (friendly + P8). **Done when:** UI review passes; expert toggle everywhere.
  - **Met:** "expert toggle everywhere" — the one "Show technical detail" switch in the top bar
    reaches all 16 screens (each takes the `expert` prop and uses it), and the e2e harness asserts
    it reveals more on a produced report. One shared stylesheet; every screen ends in the shared
    `Outcome` banner and every write goes through `ConfirmWrite`.
  - **Missing:** no recorded UI review against `frontend-design`, and `styles.css` still says full
    polish "lands with T-0022-13". Needs a screenshot pass of all 16 screens (`desktop:screenshot`)
    and a written review.
- [~] **T-0022-14 — Docs & sync:** keep spec/plan/roadmap status + doc maps current; note any new
  facts. **Maps to:** doc-map discipline. **Done when:** docs match shipped behavior; spec `done`.
  - **Met (2026-12-06):** README, `specs/README.md`, `roadmap/README.md` and
    `docs/IMPLEMENTATION-LOG.md` describe every capability as having a screen; the stale
    "(status: planned)" labels for 0001/0002 in the phase-1/phase-2 roadmap files now read done.
  - **Missing:** the spec cannot be marked `done` yet — see "What remains" below.

---

## What remains before spec 0022 is `done`

- **AC-1** — run in the real app on 2026-12-06 (scripted through the window, throwaway folder):
  Discover (brief confirmed) → Resolve (12 mods with the brief's suggestions) → Build preview →
  Confirm → Install check → Confirm → Launch preview. Nothing was written before each Confirm; the
  folder then held the pack description, the launch profile and 12 verified jars. Found and fixed:
  the Build confirmation always demanded the overwrite tick, even for a fresh folder. Runnable: a
  copy of that folder with its memory set to 1600 MB (the laptop had ~2.6 GB free) reached a world in
  a real test boot, 12 of 12 mods, 284 s. Play itself goes through the launcher handoff (ADR 0009 /
  spec 0025), so "runnable" is shown by the test boot, not by Launch.
- **AC-5** — the no-key screen, disclosure and Start were seen in the running app (2026-12-06
  e2e + screenshots); with spec 0031 the app found the Codex sign-in and showed its disclosure. A full
  model conversation inside the desktop window has not been run (the same session ran live in the
  CLI through Codex).
- **T-0022-10 runtime** — smoke and e2e passed 2026-12-06; one live model session with a real key
  remains.
- **T-0022-13** — the UI review.

## Definition of Done (feature)

- [ ] All acceptance criteria in [`spec.md`](./spec.md) met and demonstrated.
- [ ] All Constitution gates pass (deviations justified in the spec/plan).
- [ ] `npm run check` green (backbone covered, shell excluded); desktop build + installer produced.
- [ ] Docs and roadmap status updated; spec marked `done`.
