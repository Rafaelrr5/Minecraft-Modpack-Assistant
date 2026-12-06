# Spec 0027 — Machine Fit & Performance Tuning

> **Artifact:** `spec.md` — **WHAT & WHY**. No implementation detail (in `plan.md`, authored at pickup).

| | |
| --- | --- |
| **Spec ID** | `0027` |
| **Status** | `done` (Windows; GPU routing on Linux/macOS reports "not supported" — see §10 and §11) |
| **Roadmap phase** | Phase 4 — Build, Launch & Crash Diagnosis (sizing at handoff) + Phase 6 — Updates & Maintenance (tuning an existing instance) |
| **Author / date** | Project owner + Claude · 2026-12-04 |
| **Related specs** | Extends `0002` (requirements are predicted from the pack alone; this adds the user's machine). Feeds `0008`/`0025` (the `-Xmx` written into the launch profile and into Prism's `instance.cfg`). Reuses `0010` (log reading) and `0003` (guarded `InstanceFs`, dry-run, backup). |

## 1. Summary

Answer two questions a player actually has: **"will this pack run on my PC?"** before installing,
and **"why is it slow and what can be changed?"** after. The system reads the user's machine
(RAM total and free, every GPU and its VRAM, CPU threads), combines it with the `0002` report and
the pack's known heavy features, and returns a **fit verdict** plus a **tuning plan**: memory to
allocate, which graphics card the game must use, and safe config changes for the heavy mods. Every
change is shown as a dry-run diff, applied only on confirmation, backed up, undoable, and checked
afterwards against the next game log.

## 2. Problem & motivation

`0002` sizes a pack in the abstract. It never asks what the user has, so it can recommend a heap
the machine cannot give, and it only mentions the GPU when the user volunteers a "shaders" flag.
A real session on a 16 GB laptop (Intel integrated GPU + RTX 3050 4 GB) running a 307-mod pack
showed how far that is from the player's problem. "Heavy even on minimum settings" had four
causes, none of them the in-game sliders:

1. **The game ran on the integrated GPU.** The log said `OpenGL Renderer: Intel Iris Xe` while an
   RTX sat idle. Fix: the OS per-program graphics preference for the launcher's `java/javaw`.
2. **The heap did not fit the machine.** 10 GB allocated on 16 GB with ~3.5 GB free. The launcher
   refused to start ("not enough RAM"), and a bigger heap only means more paging.
3. **A far-terrain mod (Distant Horizons) was generating 128 chunks out on 6 threads** through the
   internal server. The world fell up to 28 s behind ("Can't keep up").
4. **"Everything on minimum" had also switched off the optimizer's own culling toggles**
   (Embeddium entity, fog and face culling), which cost performance instead of saving it.

A throwaway prototype (a log + mod-list checker and a hidden OpenGL probe) found all four in
minutes and proved the GPU fix by effect. This is the project's "one step ahead" promise applied
to the player's own hardware, and no launcher combines it with dry-run and undo.

## 3. Users & audience

- **Beginner**: one line ("Fits if you close the browser. Using the RTX now, memory set to
  8 GB") and one button to apply.
- **Expert**: the machine readout, the budget arithmetic, the exact diff per file, and the log
  evidence before/after.

## 4. User stories

- As a **player choosing a pack**, I want to know if it runs on my PC before a 3-minute download
  and a 3-minute boot.
- As a **player with a slow pack**, I want the real causes ranked, with the fix applied safely and
  reversible in one click.
- As a **laptop owner with two GPUs**, I want to be sure the game runs on the dedicated one.
- As a **pack author**, I want my pack's tuning to stay mine. The assistant changes the user's
  copy, never my published configs.

## 5. Functional requirements

- **FR-1 Machine readout (read-only)**: total and currently free RAM, each GPU with
  integrated/dedicated and VRAM, CPU threads, OS. Anything not readable is reported **unknown**,
  never guessed.
- **FR-2 Fit verdict**: for a pack (from its `0002` report + heavy features) the system MUST return
  one of `fits` / `fits-if-apps-closed` / `does-not-fit`, with the numbers that decided it. The heap
  budget is total RAM minus a documented OS/launcher reserve. The system MUST NOT suggest an
  `-Xmx` above that budget, and MUST warn when free RAM is below the chosen `-Xmx` (launchers refuse
  to start).
  *(Amended at planning, 2026-12-05:)* budget = total − 4096 MB OS reserve − 1024 MB Java overhead
  outside the heap (DOMAIN-KNOWLEDGE §11.1); suggested `-Xmx` = min(recommendation, budget);
  `fits` needs free memory ≥ suggested `-Xmx` + the overhead now. When the pack's memory need is not
  known (no `-Xmx` set, no `--xmx`, no mod list) the verdict is a fourth, explicit `unknown` with the
  budget shown, never a guess. Prism Launcher does not refuse outright: it stops with "Not enough
  RAM" unless the player chooses to continue (§11.1 [S33]); the warning says exactly that.
- **FR-3 Heavy-feature detection**: known costly mods (far-terrain renderers, shader loaders,
  physics, audio ray tracing, dense worldgen) are detected from the mod set and each carries its
  cost (RAM, CPU, GPU/VRAM). A shader loader in the pack MUST trigger the GPU note even without the
  user's flag.
  *(Amended at planning, 2026-12-05:)* costs are recorded only where a source quantifies them
  (Distant Horizons' own 6–8 GB advice); other entries name what they load (processor/graphics card)
  without a number (DOMAIN-KNOWLEDGE §11.6).
- **FR-4 GPU routing**: on a machine with an integrated and a dedicated GPU, the system MUST tell
  which GPU the game **actually used** (from the last log), whether the OS routes the launcher's Java
  to the dedicated GPU, and offer the fix. The fix MUST be verified **by effect** (the Java that
  launches the game reports the dedicated GPU), not by the write succeeding.
  *(Amended at planning, 2026-12-05:)* a hidden OpenGL probe would mean shipping native code or
  starting Java with LWJGL outside the game, against "the core never launches the game" (§6). The
  effect is therefore confirmed from the **next game session's log** (the renderer line, FR-7): until
  a session shows the dedicated card the state reads **"set, not confirmed yet"**, never "verified".
  The renderer is only known when the pack logs it (Sodium, or Forge/NeoForge's loading screen,
  §11.4); otherwise it is reported unknown. The preference lives outside the instance, so it is
  written through its own port with its own record and exact undo (`mpa tune --undo-gpu`) —
  [ADR 0012](../../docs/decisions/0012-gpu-preference-write-outside-instance.md).
- **FR-5 Tuning profiles as data**: per-mod safe adjustments (e.g. far-terrain distance, threads,
  ambient occlusion; optimizer culling toggles back on; render distance) live in versioned data
  files that contributors can update without touching code, each with the reason and the source.
  *(Amended at planning, 2026-12-05:)* the data files are data-only modules
  (`src/core/fit/tuning-profiles.ts`, `heavy-features.ts`, as `0029`'s `untestable-mods.ts`), each key
  verified in the mod's source at named versions (DOMAIN-KNOWLEDGE §11.5). A setting is changed only
  when the mod's own file already holds that exact key with a value of the expected type; a missing
  key is "not applicable" and never added. First profiles: Distant Horizons (far-terrain distance,
  worker threads), Sodium and Embeddium (the three culling switches back on). Ambient occlusion and
  vanilla render distance have no profile yet (no case needs them; add as data later).
- **FR-6 Safe apply**: every change goes through the guarded `InstanceFs`, **dry-run by default**,
  with a backup and one-step undo that restores files byte-for-byte. The system MUST refuse to write
  a launcher's instance settings while that launcher is running (Prism rewrites `instance.cfg` from
  memory on exit).
  *(Amended at planning, 2026-12-05:)* the one exception to "through the guarded `InstanceFs`" is the
  Windows graphics preference (ADR 0012). The refusal covers any apply into a Prism instance (memory
  and mod config files alike), and a running-program check that cannot run counts as "running".
- **FR-7 After-session check**: read the next `latest.log` and report GPU used, startup time,
  tick-lag events and out-of-memory, compared with the session before the change.
  *(Amended at planning, 2026-12-05:)* the "session before" is stored with the tuning change
  (`.mpa-fit/session-before.json`, with the log's SHA-256), so it is undone with it and a log that has
  not changed since reads "no new game session yet".
- **FR-8** Output MUST be machine-readable (the `-Xmx` feeds `0008`/`0025`) and human-readable.
  *(Amended at planning, 2026-12-05:)* `build` caps the `-Xmx` it writes into `mpa-launch.json` at the
  budget of the machine it runs on; `launchable` copies that profile into Prism's `instance.cfg`
  unchanged; an existing instance above the budget is lowered by `tune`.

## 6. Non-functional requirements

- No network needed. Read-only unless the user confirms.
- OS-specific probing and GPU routing sit behind a port. Windows first; on other OSes the GPU-routing
  part reports *not supported* rather than pretending.
- The core never launches the game to measure. FPS stays the user's to read in-game.

## 7. Inputs & outputs (contract sketch)

- **Inputs:** `RequirementsReport` (`0002`), the resolved mod set, optionally an existing instance
  path (Prism first), and the machine readout.
- **Outputs:** `FitReport` (verdict, budget arithmetic, heavy features, GPU routing state) and a
  `TuningPlan` (ordered changes with file, before/after, reason, source). After apply: a backup id
  for undo.

## 8. Acceptance criteria

- **AC-1** Given 16 GB total, 3.5 GB free and a pack set to 10 GB, the verdict warns that the
  launcher will refuse, and the suggested `-Xmx` is within the budget.
- **AC-2** Given a log whose renderer is an integrated GPU on a machine with a dedicated one, the
  report flags it and offers the routing fix. With a malformed or missing OS preference the fix
  rewrites it, and the post-fix probe reports the dedicated GPU.
  *(Amended at planning, 2026-12-05:)* "the post-fix probe" is the next game session's log (FR-4);
  until it shows the dedicated card the state is "set, not confirmed yet".
- **AC-3** Given a far-terrain mod at 128-chunk radius on 6 threads, the tuning plan proposes the
  profile's values with the reason. In dry-run, zero bytes change on disk.
- **AC-4** Apply creates a backup, and undo restores every touched file byte-for-byte.
- **AC-5** With Prism running, apply refuses and says why.
- **AC-6** A pack with a shader loader and no `shaders` flag still gets the GPU note.

## 9. Out of scope

Driver updates, overclocking, Windows power plans or security features (VBS), closing the user's
apps for them, in-game FPS capture, server-side hosting sizes (already `0002` FR-7).

## 10. Open questions — resolved at planning (2026-12-05)

- **Linux/macOS GPU routing** — not built. Graphics cards read as unknown there and routing says
  "not supported on this system yet" (§6). Revisit with a tester on Linux (PRIME variables).
- **Calibration** — the OS reserve (4096 MB, Windows 11's own minimum) and the Java overhead
  (1024 MB, a conservative v1 figure) are documented constants in `src/core/fit/fit.ts` and
  DOMAIN-KNOWLEDGE §11.1; heavy-feature costs carry numbers only where the mod's own docs give one.
  Still one real data point; recalibrate when more sessions are recorded.
- **Pack-author overrides** — user-side only. `tune` changes the user's copy; a pack author's
  shipped configs (`0024` overrides) are never edited, which keeps user story 4.

## 11. Verification (2026-12-06)

| AC | Evidence |
| --- | --- |
| AC-1 | `src/core/fit/fit.test.ts` (16 GB / 3.5 GB free / 10 GB) and the live read-only run in [`evidencias/live-fit-2026-12-06.md`](./evidencias/live-fit-2026-12-06.md) (16 GB, 2.8 GB free at the time) |
| AC-2 | core + command tests (malformed value rewritten, "set, not confirmed yet", confirmed by the next log, exact undo); live round-trip on a throwaway registry key, deleted afterwards (evidencias) |
| AC-3 | `src/cli/commands/fit.test.ts` (128 → 64 chunks, 6 → 2 threads, every file's SHA-256 unchanged) and the live preview (evidencias) |
| AC-4 | command test and live run: apply, then `mpa undo`, every file byte-identical (evidencias) |
| AC-5 | command and desktop-service tests (Prism running, and "could not check", both refuse with nothing written) |
| AC-6 | core and command tests (Iris in the pack, no `shaders` flag → GPU note) and the live run |

Closed 2026-12-06: the effect on a **real** game session (the owner's Prism instance: the Java with
the dedicated-card preference, and a session log whose renderer is the RTX —
[`evidencias/real-session-2026-12-06.md`](./evidencias/real-session-2026-12-06.md); that preference was
set by hand before this feature, the assistant's own write path is the throwaway-key round-trip), and
the desktop Machine fit screen (smoke, e2e and a live check after the merge with `0030`/`0022`).

## Constitution Gate

| # | Principle | Status | Notes |
| --- | --- | --- | --- |
| 1 | Spec-first | Pass | This spec exists before code. |
| 2 | Module-first, CLI-first, UI-agnostic core | Pass | Verdict and plan are pure core. Probing is behind a port. |
| 3 | Validation discipline | Pass | GPU fix verified by effect. Undo proven byte-for-byte. |
| 4 | User-data safety (backup/consent/dry-run) | Pass | Dry-run default, backup, undo, refuse while the launcher runs. |
| 5 | Sourced & version-pinned domain knowledge | Pass | Closed at planning: heap reserve, launcher memory check, GPU memory readout, graphics preference format, log lines, heavy-feature costs and every tuning key (with mod versions) are sourced in DOMAIN-KNOWLEDGE §11 [S30]–[S45]. |
| 6 | Provider-agnostic & licensing-aware | Pass | No catalog access. Touches only the user's local copy. |
| 7 | Declarative, reproducible pack state | Pass | Tuning is user-side. The pinned pack state is unchanged. |
| 8 | Dual-audience progressive disclosure | Pass | One-line verdict, expandable evidence. |
| 9 | Simplicity, YAGNI & observability | Pass | Windows first, data-file profiles, before/after log evidence. |
