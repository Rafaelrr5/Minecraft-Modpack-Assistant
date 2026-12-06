# Spec 0030 — One-Click Crash Fixes

> **Artifact:** `spec.md` — the **WHAT & WHY**. Implementation detail lives in [`plan.md`](./plan.md).
> (Constitution [P1](../../memory/constitution.md#principle-1--spec-first-no-capability-without-a-spec).)

| | |
| --- | --- |
| **Spec ID** | `0030` |
| **Status** | `done` (AC-16 and AC-17 demonstrated live — [`evidencias/live-run-2026-12-06.md`](./evidencias/live-run-2026-12-06.md)) |
| **Roadmap phase** | Phase 4 — Build, Launch & Crash Diagnosis + Phase 6 — Updates & Maintenance |
| **Author / date** | Project owner + Claude · 2026-12-06 |
| **Related specs** | Follows [ADR 0010](../../docs/decisions/0010-built-in-scope-pack-safety.md)'s follow-up ("one-click application of 0010 remediations on top of 0028's undo"). **Uses** `0010` (findings), `0006` (resolution), `0018` (hash-verified jars), `0002` (memory figure), `0008` (launch profile), `0028` (history + undo), `0029` (test boot before a change is kept), `0022` (desktop parity). **Leaves a seam for** `0027` (a machine memory cap). |

---

## 1. Summary

When the game crashes, `diagnose` already says what broke and what to do. This spec lets the user
**apply that fix to the pack with one choice**: see exactly what would change, confirm, have the
pack test-started with the fix (`0029`), and keep it only if the pack still starts. Every fix is an
ordinary change to the pack, recorded in history, so `undo` takes it back.

## 2. Problem & motivation

A diagnosis like "Fabric API 0.92.13 is built for Minecraft 1.20.x, your pack is 1.21.1" is correct
but leaves the work to the user: find the right build, download it, check its hash, edit the pack
files, put the jar in `mods/`, and hope nothing else breaks. Beginners stop there. ADR 0010 keeps
pack safety in scope and names this as its follow-up: apply `0010`'s remediations on top of `0028`'s
undo. With `0029`, a fix can also be proven to start before it is kept, so "fixing" can never make
the pack worse than the crash it came from ([VISION](../../docs/VISION.md): one step ahead).

## 3. Users & audience

- **Beginner:** sees "Fix this: replace Fabric API with its build for Minecraft 1.21.1", the files
  that change, then "Testing your pack… started a world — fix kept. You can undo it from History."
  Removing a mod always comes with a plain warning about worlds and needs its own choice.
- **Expert:** lists every proposal with its number, the exact versions, files and hashes involved;
  applies one, several or all; skips the test boot or keeps a fix despite a failed test; gets every
  result as JSON.

## 4. User stories

- As a **player**, I want the fix the diagnosis suggests applied for me, so that I don't have to
  find builds and edit files by hand.
- As a **player**, I want to see what a fix will change before anything is changed, so that I stay
  in control.
- As a **player**, I want a fix that would still not start to be refused, so that fixing never makes
  my pack worse.
- As a **player**, I want to be warned before a mod is removed, so that I don't lose things from my
  worlds by accident.
- As a **pack author**, I want to apply several fixes at once, or none, and read the result as data,
  so that I can script it.

## 5. Functional requirements

### Proposals

- **FR-1 — A proposal per finding.** For each `0010` finding the system says one of: a **fix** it can
  apply (with a number), **already fixed** (the pack already has what the fix would do), or **can't
  fix automatically** with the reason in plain words. It never invents a fix it cannot back with
  catalog data, the pack's own description or `DOMAIN-KNOWLEDGE` (P5).
- **FR-2 — Mod built for another Minecraft version** (`wrong-game-version`). Replace the named mod
  with the newest build for the pack's Minecraft version and loader, chosen by the same rules as
  `0006` resolution (release preferred over beta and alpha). If no such build exists, propose
  removing it instead (FR-6).
- **FR-3 — Missing dependency** (`missing-dependency`). Find the named mod in the catalog and add the
  newest build for the pack's Minecraft version and loader, together with the mods **it** requires
  that the pack does not already have. If the name is not a catalog mod, or it has no build for the
  pack, say so.
- **FR-4 — Mod on the wrong side** (`invalid-side`). Record in the pack description that the mod runs
  on the other side only (the side field packwiz uses), and remove its jar from this game folder,
  which the log shows ran on the wrong side. If the log does not say which side ran, say so.
- **FR-5 — Mod error** (`mixin-apply`, `generic-mod-exception`) naming a mod in the pack. Propose
  updating it to its newest build for the pack's Minecraft version and loader if that is a different
  build from the one in the pack; otherwise propose removing it (FR-6). When the finding is only
  *suspected* (the mod name was guessed from the error), the proposal says so.
- **FR-6 — Removal is an explicit choice.** A proposal that removes a mod is never applied as part of
  "all fixes"; the user must choose it by itself. It always carries the warning that a world already
  played with that mod loses its blocks and items when opened without it, and that `undo` brings the
  mod back but not what a world already dropped
  ([DOMAIN-KNOWLEDGE §6.4](../../docs/DOMAIN-KNOWLEDGE.md#64-applying-a-fix-to-the-pack)).
- **FR-7 — Wrong Java** (`wrong-java`). When the pack's launch settings ask for a different Java than
  the pack's Minecraft version needs (DOMAIN-KNOWLEDGE §2), set them to the needed Java. When they
  already ask for it, the pack is not the problem: say which Java the launcher should use, and where
  a matching Java was found on this computer, if one was. A mod that needs a newer Java than the
  Minecraft version does is reported, not "fixed" by changing the pack's Java.
- **FR-8 — Out of memory** (`out-of-memory`). Raise the pack's memory (`-Xmx`) to the `0002`
  requirements figure for the pack as it is now. If the pack already has that much, say so instead
  of guessing a bigger number. The figure can be capped by an optional machine limit (for `0027`);
  this spec does not read the machine.
- **FR-9 — Honest limits.** A fix is not offered when: the finding names no mod, the mod is not in
  the pack description, the catalog cannot be reached, the catalog does not say which side a needed
  build runs on, or a needed jar cannot be downloaded and verified. The reason is shown.

### Applying

- **FR-10 — Preview first.** Listing and choosing fixes changes nothing. The preview shows, per fix,
  what happens to each mod (version before → after) and launch setting, and the files that would be
  written or removed.
- **FR-11 — One request.** The chosen fixes become **one** change: the pack description
  (`pack.toml`, `index.toml`, `*.pw.toml`), the launch settings (`mpa-launch.json`) and the jars in
  `mods/` change together, exactly as `build` + `install` would leave them. Jars are downloaded and
  checked against their pinned hashes before anything is written; one failed download refuses the
  whole request. When the pack's jars are not in this folder yet, only the description changes and
  the result says to run `install`.
- **FR-12 — Test boot.** Before it is kept, the request goes through the `0029` gate with the same
  choices as `install` (skip the test, keep despite a failed test, time limit). A failed or timed-out
  test leaves every file as it was. *(Amended 2026-12-06, with `0029` FR-12/FR-13:)* a fix is kept
  untested only when the test cannot run on this PC at all (for example test boots are off) or when
  the user skips it; when the test cannot run *right now* (low memory, low disk, a download problem),
  the fix is not kept, nothing is written, and the user tries again or keeps it without a test
  (`--no-test-boot`; on the desktop, "Keep without testing").
- **FR-13 — History and undo.** A kept fix is one `0028` history entry, labelled in plain words (for
  example "Fix: replace fabric-api with its 1.21.1 build"), with its test result, and `undo` reverses
  it.
- **FR-14 — Re-diagnosis.** After a fix is kept, diagnosing the same crash again reports that finding
  as **already fixed** where the pack now shows it (FR-2, FR-3, FR-4, FR-7, FR-8). Mixin and mod-error
  findings carry no version, so they cannot be checked this way; that is stated.
- **FR-15 — Conflicting choices.** Two chosen fixes that change the same mod are refused together
  with a message naming them.

### Surfaces

- **FR-16 — CLI.** `mpa diagnose --instance <dir> --fix` lists the numbered proposals;
  `--fix <n|n,m|all>` previews the chosen ones; `--apply` applies them. `--json` returns the
  diagnosis, proposals, preview and result as one object.
- **FR-17 — Desktop.** The Explain-a-crash screen offers "Fix this" per fixable finding: preview →
  explicit confirm (plus a separate tick for a removal) → result with the test-boot outcome. The
  screen receives structured results, never parsed text.

## 6. Non-functional requirements

- **Safety (P4).** Dry-run by default; writes only through the guarded `InstanceFs` (backup, history,
  undo); test boot before keep (`0029`).
- **Grounded (P5).** Builds come from the catalog behind `ModSourceProvider`; memory from `0002`;
  Java from DOMAIN-KNOWLEDGE §2. No build, figure or path is made up.
- **UI-agnostic (P2).** Planning and the change set live in the core; CLI and desktop are thin.
- **Observable (P9).** Every proposal states its reason; expert output shows versions and files.

## 7. Inputs & outputs (contract sketch)

- **Inputs:** the game folder (its pack description, launch settings, `mods/`, crash report or log),
  the user's choice of fixes, the test-boot choices, an optional memory cap.
- **Outputs:** the diagnosis; per finding a proposal, "already fixed" or "can't fix" with the reason;
  for chosen fixes, the change preview; on apply, the test-boot result, whether it was kept, and the
  history entry.

## 8. Acceptance criteria

*(fake)* = automated test with fake catalog/runner; *(live)* = recorded run in `evidencias/`.

- **AC-1** — Given the spike's wrong-Minecraft-version log and a Fabric 1.21.1 pack pinning Fabric API
  for 1.20.1, then fix 1 is "replace fabric-api with its 1.21.1 build" naming both versions. *(fake +
  live dry-run)*
- **AC-2** — Given no build of that mod for the pack's version, then the proposal is removal, it is
  marked as needing its own choice, and it carries the world warning. *(fake)*
- **AC-3** — Given a missing dependency whose newest build requires another mod not in the pack, then
  the proposal adds both; given a name the catalog does not know, then "can't fix" with the reason.
  *(fake)*
- **AC-4** — Given an invalid-side crash on a server, then the proposal sets the mod's side to client
  and removes its jar from this folder. *(fake)*
- **AC-5** — Given a mixin failure in a mod with a newer build, then "update"; with none, removal.
  *(fake)*
- **AC-6** — Given a wrong-Java crash and launch settings asking for another Java than the pack's
  Minecraft needs, then the fix sets the needed Java; when they already match, "already fixed" names
  the Java to choose in the launcher and the Java found on this computer. *(fake)*
- **AC-7** — Given an out-of-memory crash, then the fix raises `-Xmx` to the `0002` figure; with a
  cap below it, the cap is used and said; when the pack already has the figure, "already fixed".
  *(fake)*
- **AC-8** — Given the catalog throws, then "can't fix" says the catalog could not be reached, and no
  proposal is made. *(fake)*
- **AC-9** — Listing and previewing fixes leaves every file in the game folder byte-identical. *(fake,
  real files)*
- **AC-10** — Applying a replacement writes the new `*.pw.toml`, `index.toml`, `pack.toml` and the
  verified new jar, removes the old jar, and records one history entry with the fix label and test
  result; `undo` restores every file byte-for-byte. *(fake, real files)*
- **AC-11** — Given a failed test boot, then nothing is written and no history entry exists; with
  "keep anyway", the fix is applied and recorded as kept despite a failed test. *(fake, real files)*
- **AC-12** — Given a download whose hash does not match, then the request is refused and nothing is
  written. *(fake, real files)*
- **AC-13** — After a fix is kept, re-diagnosing the original log reports the finding as already
  fixed. *(fake, real files)*
- **AC-14** — "all" skips removals and says how to choose them; two fixes changing the same mod are
  refused together. *(fake)*
- **AC-15** — `--json` output parses and carries the proposals and the result; the desktop service
  returns the same structure, and the IPC guard refuses unknown keys on the new channel. *(fake)*
- **AC-16** — A kept fix on a real Fabric pack passes a real test boot. *(live, 2026-12-06: passed in 78 s, then undone byte-for-byte)*
- **AC-17** — The desktop flow (Fix this → preview → confirm → result) shows the same wording as the
  CLI. *(live in the desktop app, 2026-12-06: preview, confirm and result shown; see evidence)*
- **AC-18** *(added 2026-12-06)* — Given a fix whose test boot cannot run right now, then nothing is
  written, no history entry exists and the exit code is 1; keep anyway still writes nothing; with
  `--no-test-boot` the fix is applied and recorded "not tested (skipped)". Given a test that cannot
  run on this PC (no Java 21), the fix is applied and recorded "not tested". *(fake, real files)*

## 9. Out of scope

- Prism / Modrinth App instances made by `launchable` (`0025`): fixes apply to the pack folder made by
  `build`; re-run `launchable` after a fix.
- Reading the machine's memory (`0027`), and finding which mod breaks a pack by repeated boots
  (bisection).
- Hand-added jars that are not in the pack description, and mods from catalogs other than the one
  that pinned them.
- `install` still writes every jar regardless of side (`0018`); after an `invalid-side` fix on a
  server, re-running `install` there would put the jar back. Tracked as Q2.

## 10. Open questions

- **Q1 — Mixin / mod-error re-diagnosis.** The log does not carry the crashing build's version, so
  FR-14 cannot tell whether an update already happened. *Default:* say so; revisit if the loader's
  mod list in the log is parsed later.
- **Q2 — Side-aware install.** *Default:* out of scope here; a follow-up to `0018` should skip jars
  whose side excludes the folder's side.
- **Q3 — Removing a mod others need.** The catalog dependencies of every other mod are not fetched;
  the test boot catches a pack that no longer starts. *Default:* rely on the test boot, and warn.

---

## Constitution Gate

| # | Principle | Status | Notes |
| --- | --- | --- | --- |
| 1 | Spec-first | Pass | This spec, plan and tasks exist before the code. |
| 2 | Module-first, CLI-first, UI-agnostic core | Pass | Planning and change sets in `core/crash-fixes/`; CLI and desktop are thin adapters over one runner. |
| 3 | Validation discipline | Pass | Packwiz files are assembled by the validating format; jars hash-verified before write; launch settings re-parsed; fake catalog and runner cover every AC that needs no game. |
| 4 | User-data safety (backup/consent/dry-run) | Pass | Dry-run by default, explicit apply, separate choice for removals, test boot before keep, backup + history + undo through the guarded seam. |
| 5 | Sourced & version-pinned domain knowledge | Pass | Builds from the catalog, memory from `0002`, Java from §2, world-loss warning from §6.4 (new, sourced); "can't fix" instead of guesses. |
| 6 | Provider-agnostic & licensing-aware | Pass | Catalog access only through `ModSourceProvider`. No GPL code. |
| 7 | Declarative, reproducible pack state | Pass | A fix is a new pinned `PackState` written as packwiz files; jars follow it. |
| 8 | Dual-audience progressive disclosure | Pass | One-line proposals and warnings for beginners; numbers, versions, files, JSON and test-boot choices for experts. |
| 9 | Simplicity, YAGNI & observability | Pass | Reuses resolution, install, build, gate and history; no new port. Each proposal states its reason. |
