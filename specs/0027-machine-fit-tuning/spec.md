# Spec 0027 — Machine Fit & Performance Tuning

> **Artifact:** `spec.md` — **WHAT & WHY**. No implementation detail (in `plan.md`, authored at pickup).

| | |
| --- | --- |
| **Spec ID** | `0027` |
| **Status** | `draft` |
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
- **FR-3 Heavy-feature detection**: known costly mods (far-terrain renderers, shader loaders,
  physics, audio ray tracing, dense worldgen) are detected from the mod set and each carries its
  cost (RAM, CPU, GPU/VRAM). A shader loader in the pack MUST trigger the GPU note even without the
  user's flag.
- **FR-4 GPU routing**: on a machine with an integrated and a dedicated GPU, the system MUST tell
  which GPU the game **actually used** (from the last log), whether the OS routes the launcher's Java
  to the dedicated GPU, and offer the fix. The fix MUST be verified **by effect** (the Java that
  launches the game reports the dedicated GPU), not by the write succeeding.
- **FR-5 Tuning profiles as data**: per-mod safe adjustments (e.g. far-terrain distance, threads,
  ambient occlusion; optimizer culling toggles back on; render distance) live in versioned data
  files that contributors can update without touching code, each with the reason and the source.
- **FR-6 Safe apply**: every change goes through the guarded `InstanceFs`, **dry-run by default**,
  with a backup and one-step undo that restores files byte-for-byte. The system MUST refuse to write
  a launcher's instance settings while that launcher is running (Prism rewrites `instance.cfg` from
  memory on exit).
- **FR-7 After-session check**: read the next `latest.log` and report GPU used, startup time,
  tick-lag events and out-of-memory, compared with the session before the change.
- **FR-8** Output MUST be machine-readable (the `-Xmx` feeds `0008`/`0025`) and human-readable.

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
- **AC-3** Given a far-terrain mod at 128-chunk radius on 6 threads, the tuning plan proposes the
  profile's values with the reason. In dry-run, zero bytes change on disk.
- **AC-4** Apply creates a backup, and undo restores every touched file byte-for-byte.
- **AC-5** With Prism running, apply refuses and says why.
- **AC-6** A pack with a shader loader and no `shaders` flag still gets the GPU note.

## 9. Out of scope

Driver updates, overclocking, Windows power plans or security features (VBS), closing the user's
apps for them, in-game FPS capture, server-side hosting sizes (already `0002` FR-7).

## 10. Open questions

- Linux/macOS GPU routing (PRIME env vars on Linux, which Prism's own "use discrete GPU" option
  sets). Not tested.
- Calibrating the OS reserve and the heavy-feature costs against real packs. One data point so far:
  the pack authors' own figures (8 GB, 10 GB with far terrain) versus a 16 GB machine.
- Whether tuning profiles should also ship as pack-author overrides (`0024`) or stay user-side only.

## Constitution Gate

| # | Principle | Status | Notes |
| --- | --- | --- | --- |
| 1 | Spec-first | Pass | This spec exists before code. |
| 2 | Module-first, CLI-first, UI-agnostic core | Pass | Verdict and plan are pure core. Probing is behind a port. |
| 3 | Validation discipline | Pass | GPU fix verified by effect. Undo proven byte-for-byte. |
| 4 | User-data safety (backup/consent/dry-run) | Pass | Dry-run default, backup, undo, refuse while the launcher runs. |
| 5 | Sourced & version-pinned domain knowledge | Open | Tuning profiles and heap reserve need sources in `DOMAIN-KNOWLEDGE.md` at plan time. |
| 6 | Provider-agnostic & licensing-aware | Pass | No catalog access. Touches only the user's local copy. |
| 7 | Declarative, reproducible pack state | Pass | Tuning is user-side. The pinned pack state is unchanged. |
| 8 | Dual-audience progressive disclosure | Pass | One-line verdict, expandable evidence. |
| 9 | Simplicity, YAGNI & observability | Pass | Windows first, data-file profiles, before/after log evidence. |
