# Spec 0029 — Test Boot Before a Change Is Kept

> **Artifact:** `spec.md` — the **WHAT & WHY**. No implementation detail (in `plan.md`, authored
> once this spec and [ADR 0011](../../docs/decisions/0011-test-boot-runner-downloads-game-files.md)
> are approved).

| | |
| --- | --- |
| **Spec ID** | `0029` |
| **Status** | `done` (Fabric on Windows; see `evidencias/live-run-2026-12-04.md` for what was not exercised live; the 2026-12-06 amendment to FR-12/FR-13 in `evidencias/live-run-2026-12-06-not-right-now.md`) |
| **Roadmap phase** | Phase 4 — Build, Launch & Crash Diagnosis + Phase 6 — Updates & Maintenance |
| **Author / date** | Project owner + Claude · 2026-12-04 |
| **Related specs** | Scoped by [ADR 0010](../../docs/decisions/0010-built-in-scope-pack-safety.md); needs [ADR 0011](../../docs/decisions/0011-test-boot-runner-downloads-game-files.md) (accepted 2026-12-04), which narrows [ADR 0009](../../docs/decisions/0009-launcher-handoff-for-client-launch.md) for test boots only. **Amends** `0028` (history entries carry the test result, FR-14) and `0019` FR-3 (a one-time consent covers automatic test boots, FR-8). **Extends** `0010` (wrong-Minecraft-version failures name the mod, FR-16). Uses `0018` (hash-verified jars), `0007` (suspected conflicts), `0022` (parity), `0025` (Prism layout), `0027` (memory, once it exists). |

## 1. Summary

Before a change to a pack is kept, **start the game with that change, without a window and without
an account, and see whether it reaches a world**. If it does, the change is kept. If it does not,
the pack (its description and its game files) is left exactly as it was, and the user gets the
`0010` explanation of what broke and how to fix it. This turns "this pack should work" into "this
pack started a world on your computer a minute ago", which is the core of the product's promise
that a pack never ends up broken.

## 2. Problem & motivation

Today every check the system runs is a prediction. Pre-flight (`0007`) can only call a mixin or
registry clash *suspected*; resolution (`0006`) trusts the version metadata authors publish; the
first real proof is the player's own launch, after the change is already in their pack. When that
launch fails, they are left with a broken pack and a crash log. `0028` made every change undoable,
but the user still has to notice the breakage, find the right entry and undo it.

A feasibility spike on 2026-12-04 ([evidence](./evidencias/spike-2026-12-04.md)) proved the missing
step on the project owner's PC (Windows 11, JDK 21), with a 2-mod pack (Fabric API + Lithium) plus a
helper mod:

- The pack started with **no window and no Microsoft account**, entered a single-player world and
  **exited by itself with code 0**: 60.6, 65.1 and 65.7 s warm; 130.5 s on first use, including
  about 0.9 GB of game files.
- A deliberately broken pack (Fabric API built for 1.20.1) **failed in 9.7 s** with
  `Incompatible mods found!` and exit code 1.
- **Sodium could not run** without a window: a version check stopped it, and with the check
  bypassed it crashed (`Failed to create fence object`). Mods that replace the renderer cannot be
  proven this way.
- Without Fabric's "no GUI" switch, the broken pack **hung until the 5-minute kill** (most likely
  Fabric's error window; the log does not capture it). Without the helper mod, a healthy pack
  **never exits**. One Sodium run logged `A mod crashed on startup!` and still hung to the limit.

So the test boot is feasible, about one minute per change for a small pack, with known limits that
this spec must state to the user rather than hide.

## 3. Users & audience

- **Beginner:** never hears "headless" or "mixin". They add a mod and see "Testing your pack…
  started a world in 62 s — change kept", or "This change would stop your pack from starting:
  *Fabric API 0.92.13 is for Minecraft 1.20.x, your pack is 1.21.1*. Nothing was changed." with the
  fix offered.
- **Expert / pack author:** runs a test boot on demand, skips it for one change, keeps a change
  despite a failed test, sets the time limit, and sees the command, the log, which mods were left
  out and why, and the timing.

## 4. User stories

- As a **player**, I want a change that would break my pack to be refused before it reaches my
  pack, so that I never open the launcher to a crash.
- As a **player**, I want my way back (undo) to work even when a test cannot run, so that safety
  never traps me.
- As a **player**, I want to know when part of my pack could not be tested, so that "tested" never
  means more than it does.
- As a **pack author**, I want to boot-test my pack on demand and see the log, so that I can check a
  release without opening the game.
- As a **pack author**, I want to skip the test, or keep a change despite a result I know is wrong,
  so that the tool never blocks me.

## 5. Functional requirements

Paths below are relative to the pack's **game folder** (the instance root for a plain build, the
`minecraft/` folder of a Prism instance per `0025`). Mod counts are mods as the user sees them in
their pack (jar files), not the sub-mods a loader reports.

### What is tested

- **FR-1 — The unit is the user's request.** A test covers one request as the user made it (add,
  update or remove mods, apply a fix, change memory or Java settings, change the loader or Minecraft
  version, add scripts or configs): the pack description (`pack.toml`, `index.toml`, `*.pw.toml`)
  and the game files together. When a request spans several steps (today `build` then `install`),
  the boot runs before *any* of its writes, and a failed or refused test leaves **both** the pack
  description and the game files unchanged.
- **FR-2 — What triggers a test.** A request is tested when it changes what the game loads or how
  it starts: mod jars, `config/`, `defaultconfigs/`, `kubejs/`, `resourcepacks/`, data packs,
  `options.txt`, the pack's loader or Minecraft version, its Java version or memory
  (`mpa-launch.json`, Prism `instance.cfg` and `mmc-pack.json`). Other writes (for example quest
  text only) are not. *(Amended at planning, 2026-12-04:)* `launchable` writes a copy of a pack
  that was already tested at `build`/`install` into a launcher's own folder, so it is not
  re-tested; its result says so.
- **FR-3 — Test the real result.** The boot MUST run on a copy of what the game folder will
  contain after the request, including files the assistant did not create (the user's own mods and
  configs) and files the request leaves behind. It MUST NOT be built from the pack description
  alone.
- **FR-4 — Same settings as play.** The boot MUST use the pack's pinned Java version and memory
  (`-Xmx`), as `0019` FR-1 does for launches. If it cannot, the outcome is `not-available` with the
  reason.
- **FR-5 — Undo is never blocked.** Undo and redo from `0028` MUST NOT wait for or depend on a test
  boot. A test may run after an undo for information only.

### Running a boot

- **FR-6 — Isolated test area.** The boot runs in a separate test area owned by the assistant.
  Nothing the game writes there (configs, logs, worlds, caches) may change a byte of the user's
  instance, the user's `.minecraft`, or any launcher's folders. The test area does not link to or
  share writable files with the instance.
- **FR-7 — Pass means a world.** A boot passes only when the game **entered a world and exited
  cleanly by itself** within the time limit. Reaching the title screen is not a pass. The signal
  comes from a small helper mod added **to the test area only**; it never enters the user's pack,
  its description or its exports.
- **FR-8 — Consent.** Before the first test boot the system MUST explain, in one screen, that a
  test boot (a) runs the pack's mods on this computer automatically before each change, as playing
  would, (b) downloads the Minecraft game files from Mojang and runs them without signing in, which
  is for people who own Minecraft Java Edition, and (c) needs the stated download size and disk
  space (FR-11). Continuing requires the user to confirm all three. The answer is remembered, can be
  withdrawn at any time, and replaces `0019` FR-3's per-launch confirmation for test boots only. The
  system MUST NOT use, read or ask for any account or launcher credentials.
- **FR-9 — Time limit.** Every boot ends within a time limit. The default scales with the pack's
  size (about five times the measured warm boot for a small pack, at least 5 minutes); the user can
  change it. First-use downloads do not count against it. As soon as the log shows a fatal error
  (for example `Incompatible mods found!` or `A mod crashed on startup!`), the boot is stopped and
  reported as failed without waiting for the limit. A window or dialog waiting for a click MUST NOT
  be able to hold the boot open.
- **FR-10 — Nothing left running.** When a boot ends for any reason (pass, fail, timeout, the user
  cancels, the assistant is closed), no game process it started may remain. A test area left by an
  interrupted boot is removed on the next run. Only one test boot runs per instance at a time; a
  second request is told one is running.

### Cost, downloads and availability

- **FR-11 — Downloads and disk.** The system states the first-use download size and location before
  downloading (measured: about 1 GB per Minecraft version, about 100 MB for the runner) and reuses
  them later. The runner and the helper mod are verified against checksums pinned by this project;
  game, library and loader files are verified against the hashes their publishers provide. A file
  that fails verification is deleted and never run. Each boot keeps its evidence (log, command,
  outcome, timing) for the last 10 boots per instance; older test areas and evidence are removed.
  The user can remove the whole download cache.
- **FR-12 — Where it is available.** The outcome is `not-available`, with the reason, when: the
  pack's loader has no proven test boot (only Fabric is proven; see §10), the platform has no proven
  runner, the helper mod has no pinned build for the pack's Minecraft version, the required Java is
  not found, free memory is below the pack's `-Xmx`, free disk is below what the boot needs, a
  download failed verification, or the user has not given FR-8 consent.

  *(Amended 2026-12-06:)* These reasons are of two kinds, and they are treated differently
  (FR-13):

  - **Cannot be tested here** — the loader, the platform, the helper build for this Minecraft
    version, the required Java not being installed, and the user not having turned test boots on
    (or having turned them off). Waiting does not change any of them. *No Java* belongs here: the
    user can fix it by installing the Java version the result names, but not by trying again, and
    refusing every change until then would block all edits on a PC whose launcher brings its own
    Java.
  - **Cannot be tested right now** — free memory below the pack's `-Xmx`, free disk below what the
    boot needs, a download that failed or did not match its checksum, a test copy that could not be
    set up, and another test boot of the same pack still running (FR-10). These pass with time or a
    retry. The owner's 16 GB laptop measured 0.5–2 GB free on ordinary days (1293 MB at the
    amendment's live run), so a change was kept untested only because of that moment.

  Before refusing for low memory, the system checks free memory again three times, ten seconds
  apart (about 30 s), and says so while it waits. It never closes the user's programs.

### Results

- **FR-13 — Outcomes and what happens to the change.** One list of outcomes is used everywhere:

  | Outcome | Meaning | The request is… | Recorded as |
  | --- | --- | --- | --- |
  | `passed` | entered a world and exited cleanly; nothing left out | applied | passed |
  | `partial` | passed with some mods left out (FR-15) | applied, with the exclusions named | partial |
  | `untestable` | every mod the request adds or updates was left out | applied, labelled "this change could not be tested" | not tested |
  | `failed` | error, crash or fatal log line | **not applied** | — (nothing written) |
  | `timed-out` | no result within the limit | **not applied** | — |
  | `not-available` | FR-12, cannot be tested **here** | applied as today (confirm → write → history) | not tested |
  | `not-available` | FR-12, cannot be tested **right now** *(amended 2026-12-06)* | **not applied** | — (nothing written) |
  | `skipped` | the user chose to skip (FR-17) | applied | not tested (skipped) |

  After `failed` or `timed-out`, an expert can keep the request anyway; it is applied and recorded as
  "kept despite a failed test".

  *(Amended 2026-12-06:)* When the test cannot run right now, the result says why, what to do
  (close programs, free disk space, check the connection, or simply try again) and the two ways
  forward: run the same request again, or keep it without a test by skipping the test for this
  request (FR-17), which is recorded "not tested (skipped)". Keep-anyway is for a test that ran and
  failed; it does not turn a test that could not run into a kept change. Exit code 1, as for a
  failed test. Undo is never affected (FR-5).
  *(Amended 2026-12-06, second:)* A boot that ends with an error but leaves no crash report and
  nothing the `0010` diagnosis recognises is **unexplained**, not "broken": the request is not kept,
  the result says the game stopped without saying why (it may have run short of memory), and it gets
  the same two ways forward as a test that could not run right now. Keep-anyway still applies it, as
  for any failed test. Seen live: a pack that had passed before stopped this way while generating
  the spawn area on a laptop with about 1.5 GB free.
- **FR-14 — In history.** The outcome is stored with the request's `0028` history entry, so history
  shows which changes were proven to start. History entries written before this spec still list and
  undo, shown as "not tested". *(Amends `0028`'s entry format.)*
- **FR-15 — Honest partial tests.** Mods that cannot run without a window (renderer replacements,
  starting with Sodium) are left out of the boot together with every mod that requires them, and
  the result names them: "Tested 41 of 43 mods. Sodium and Iris can't be tested without a window."
  The list of such mods is data, not code, and each entry cites its evidence in
  [DOMAIN-KNOWLEDGE §10](../../docs/DOMAIN-KNOWLEDGE.md#10-headless-test-boots).
- **FR-16 — Failure is explained.** A `failed` or `timed-out` boot whose log shows crash signs is
  routed to the `0010` diagnosis, and the result shows the diagnosis, the mods involved where known,
  and the remediation. A mod built for another Minecraft version MUST be named with both versions
  (*extends `0010`*; the spike's log is the test fixture). For `0007` suspected conflicts, a failure
  that matches one **confirms** it; a pass with both suspects loaded reports it **not reproduced**
  (never "cleared"), and says nothing when a suspect was left out.
- **FR-17 — On demand, skip, and settings.** The user can run a test boot of the current pack
  without changing it, skip the test for one request, and change the time limit.
- **FR-18 — What a pass does not prove.** A pass proves the pack starts and enters a world. Scripts
  (`kubejs/`) and quests often log errors without stopping the world; the result says when the
  request touched them that their errors were not checked.
- **FR-19 — Same capability everywhere.** CLI and desktop offer the same outcomes, wording and
  choices (spec `0022` parity).

## 6. Non-functional requirements

- **Safety (P4).** The user's instance and pack description are untouched until the request is
  applied (FR-1, FR-6). Before applying, the files the request touches are re-checked; if any changed
  since the test started, the request is not applied over them and the user is told. Writes still
  go through the `0028` seam (backup, record, undo).
- **Third-party code.** A test boot runs the pack's mods as playing would, but automatically, after
  FR-8 consent. Only the pack's own files plus the pinned helper mod are loaded. No account token
  exists in the boot, so a mod cannot reach one.
- **Cost.** About one minute and 1.3 GB of RAM (game process only) per boot for a 2-mod pack
  (measured); large packs are not measured yet (§10 Q7).
- **Licensing (P6).** The runner (HeadlessMC) and the helper mod (mc-runtime-test) are MIT. Game
  files come from Mojang under the Minecraft EULA to a user who confirmed ownership (FR-8). No
  GPL-3.0 code (emendator, Prism). Downloading game files at all needs ADR 0011.
- **Determinism (P3).** Deciding what to test, what to leave out, how to read the log and what to do
  with the request lives in the core behind a runner port, tested with a fake runner. CI never boots
  the game.
- **Observability (P9).** Every boot keeps its evidence (FR-11).

## 7. Inputs & outputs (contract sketch)

- **Inputs:** the instance, the request about to be applied (or none, for an on-demand test), the
  pack state, the excluded-mods data, user settings (consent, time limit, skip, keep anyway).
- **Outputs:** a test-boot result: one FR-13 outcome, duration, mods left out with reasons, what was
  not checked (FR-18), evidence location, the `0010` diagnosis when there is one, and whether the
  request was applied.

## 8. Acceptance criteria

*(fake)* = core tests with a fake runner; *(live)* = recorded run in `evidencias/`.

- **AC-1** — Given a Fabric 1.21.1 pack and a request to add a compatible mod, when confirmed, then
  the boot passes, the description and jar are written, and history shows "passed". *(live)*
- **AC-2** — Given the same pack and a request to add Fabric API built for 1.20.1, when confirmed,
  then the outcome is `failed`, the hashes of every file in the game folder **and** the pack
  description are identical before and after, no history entry is created, and the diagnosis names
  Fabric API with versions 1.20.x and 1.21.1. *(live + fake, spike log as fixture)*
- **AC-3** — Given an update whose old jar would stay in `mods/` next to the new one, then the boot
  runs with both jars, as the game folder would have them. *(fake)*
- **AC-4** — Given a pack with user-added jars and configs the assistant did not create, then they
  are in the test area. *(fake)*
- **AC-5** — Given a pack containing Sodium and a mod that requires it, when a boot passes, then both
  are named as left out and the outcome is `partial`. Given a request that only adds Sodium, then the
  outcome is `untestable`. *(fake + live)*
- **AC-6** — Given the excluded-mods data, then every entry cites a DOMAIN-KNOWLEDGE §10 source, and
  removing an entry changes the outcome with no code change. *(fake)*
- **AC-7** — Given a game that reaches the title screen but never enters a world, then the outcome is
  not `passed`. *(fake)*
- **AC-8** — Given a runner that never exits, then at the limit the run is stopped, the outcome is
  `timed-out`, the request is not applied and no game process remains. Given a log with
  `A mod crashed on startup!` and no exit, then the boot ends as `failed` before the limit and is
  diagnosed. *(fake; live process check)*
- **AC-9** — Given a boot that would wait on an error window, then it still ends by FR-9. *(live,
  spike case without the no-GUI switch)*
- **AC-10** — Given the user cancels or the assistant is closed mid-boot, then no game process
  remains and the next run removes the leftover test area. Given a second test boot of the same
  instance while one runs, then it is refused with a message. *(fake + live)*
- **AC-11** — Given a failed test, when the user chooses keep anyway, then the request is applied and
  recorded "kept despite a failed test". *(fake)*
- **AC-12** — Given a request that changes only quest text, then no boot runs. Given a request that
  changes only memory (`-Xmx`) or the loader version, then a boot runs. *(fake)*
- **AC-13** — Given a test boot, then it uses the pack's Java major and `-Xmx`; given they are not
  available, then the outcome is `not-available`. *(fake)*
- **AC-14** — Given an undo while test boot is on and the runner is unavailable, then the undo
  completes without a boot. *(fake)*
- **AC-15** — Given no FR-8 consent, then nothing is downloaded or run and the request follows the
  normal path as `not-available` / "not tested". Given consent, then the consent screen stated the
  download size and location first, the answer is remembered, and withdrawing it stops further
  boots. No account or launcher file is read (file-access check). *(fake + desktop e2e)*
- **AC-16** — For each FR-12 reason (loader, platform, no helper build, no Java, low memory, low disk,
  failed verification, no consent), the outcome is `not-available` with that reason and the request
  is applied as today. *(fake)* *(Amended 2026-12-06:)* This now holds for the reasons that cannot
  be tested here (loader, platform, no helper build, no Java, no consent); the others are AC-26.
  *(fake; CLI per command: `install`, `build`, `kubejs`, `diagnose --fix`)*
- **AC-17** — Given a runner or helper whose checksum does not match the pin, then it is deleted and
  not run. A second boot of the same Minecraft version downloads nothing. *(fake; live cache reuse)*
- **AC-18** — During a test boot, the test boot itself writes nothing outside its test area: the
  instance, `.minecraft` and launcher folders keep their hashes, including a config file the game
  rewrites on start. *(live)*
- **AC-19** — Given files the request touches were edited while the boot ran, then the request is not
  applied and the user is told; unrelated files changing (logs, saves) do not block it. *(fake)*
- **AC-20** — After the 11th boot of an instance, only the last 10 evidence sets remain; removing the
  cache frees it. *(fake)*
- **AC-21** — The helper mod is never in the pack description, the game folder or an export. *(fake)*
- **AC-22** — A failure matching a `0007` suspected conflict says "confirmed"; a pass with both
  suspects loaded says "not reproduced"; a pass with a suspect left out says nothing about it.
  *(fake)*
- **AC-23** — Given a request touching `kubejs/`, a pass says script errors were not checked. *(fake)*
- **AC-24** — History entries written before this spec list and undo, shown "not tested". *(fake)*
- **AC-25** — CLI and desktop show the same outcome, wording and choices for AC-1, AC-2, AC-5 and
  AC-11. *(desktop e2e)*
- **AC-26** *(added 2026-12-06)* — Given the test cannot run right now (low memory, low disk, a
  failed or unverified download, a test copy that could not be set up, or another boot of the same
  pack running), then the request is not applied, every file in the game folder keeps its hash, no
  history entry is written, the exit code is 1, and the result names the reason, what to do and both
  ways forward. *(fake, per command: `install`, `build`, `kubejs`, `diagnose --fix`; live:
  `install --apply` on the owner's laptop refused at 1213–1796 MB free for a 2051 MB pack)*
- **AC-27** *(added 2026-12-06)* — Given the same, keep-anyway still applies nothing; skipping the
  test for that request applies it and records "not tested (skipped)". *(fake + live)*
- **AC-28** *(added 2026-12-06)* — Given free memory below the pack's `-Xmx`, then free memory is
  checked again three times, ten seconds apart, with a message each time; if it recovers, the boot
  runs; if not, the request is refused as AC-26. *(fake; live: refused after 33 s, and in a second
  run memory recovered on the last check and the boot ran)*
- **AC-29** *(added 2026-12-06)* — On the desktop (Build, Install, KubeJS and the crash "Fix this"
  panel), a test that cannot run right now shows the reason and two buttons, "Try again" and "Keep
  without testing"; the second asks for the usual confirmation and sends the same request with the
  skip choice. The screen reads the structured result, never printed text. *(fake: desktop service
  test; live in the desktop app on the Install screen, 2026-12-06)*
- **AC-30** *(added 2026-12-06)* — A boot that exits with an error and no crash report or recognised
  cause is not kept and is not described as breaking the pack; retry and keep-without-testing are
  offered; keep-anyway still applies it. A recognised cause is still reported as breaking the pack.
  *(fake: `src/core/testboot/testboot.test.ts`, red on the previous gate; the log shape is the live
  one from 2026-12-06)*

## 9. Out of scope

- Finding *which* mod breaks a pack by repeated boots (bisection). Next spec; emendator's GPL code
  is not usable, the idea is.
- Servers, multiplayer, shaders, frame rate or visuals. A pass proves start-up and world entry only.
- Forge, NeoForge and Quilt until each is proven by a spike run.
- A hosted test runner (Phase 8). Signing in or playing (ADR 0009).

## 10. Open questions

- **Q1 — Approve ADR 0011.** Test boots require the assistant (through the runner) to download
  game files, which ADR 0009 and ADR 0010 give to the launcher. *Default:* accept ADR 0011's
  narrow exception; without it, this spec cannot ship.
- **Q2 — Loaders.** HeadlessMC supports Forge and NeoForge; only Fabric is proven. *Default:* Fabric
  first, each other loader after a good/broken spike run.
- **Q3 — Platforms.** Native runners with published sha256 exist for Windows x64, Linux x64/arm64
  and macOS x64/arm64 (release 3.0.0-RC9). Only Windows is proven, and the runner's `.jar` needs
  Java 25. *Default:* Windows first; Linux after one run.
- **Q4 — Pre-release runner.** Every HeadlessMC 3.x release so far is a release candidate (RC2 →
  RC9, 2026-10-05 → 2026-11-16). *Default:* pin RC9 by checksum; move only after re-running the
  spike packs.
- **Q5 — Helper mod pinning.** It is published under moving `<version>-latest` tags. *Default:* pin
  the file by checksum per Minecraft version; a changed file is refused until re-pinned.
- **Q6 — Ownership.** A confirmation is the honest minimum; a stronger check would read launcher
  folders, which FR-6/FR-8 forbid. *Default:* confirmation only.
- **Q7 — Large packs.** Boot time, RAM and the cost of copying a large game folder for each request
  are unmeasured. *Default:* measure a 100+ mod pack before choosing the time-limit scale and before
  enabling test boot by default for packs of that size.
- **Q8 — Default on.** *Default:* on once FR-8 consent is given; experts skip or keep anyway.

---

## Constitution Gate

| # | Principle | Status | Notes |
| --- | --- | --- | --- |
| 1 | Spec-first | Pass | This spec exists before code; plan waits for approval of this spec and ADR 0011. |
| 2 | Module-first, CLI-first, UI-agnostic core | Pass | Decisions in core behind a runner port (as `0019`'s `GameLauncher`); HeadlessMC is an adapter; CLI and desktop thin. |
| 3 | Validation discipline | Pass | Fake runner covers every outcome; live ACs in `evidencias/`; downloads verified before use (FR-11, AC-17). |
| 4 | User-data safety (backup/consent/dry-run) | Justified deviation | Instance and description untouched until applied (FR-1, FR-6); writes still through `0028`. Deviation: after one remembered consent (FR-8), boots run without a per-launch confirmation, amending `0019` FR-3 for test boots only. |
| 5 | Sourced & version-pinned domain knowledge | Pass | Headless facts in DOMAIN-KNOWLEDGE §10 with the spike as source; excluded-mods data cites it (FR-15); runner and helper pinned by checksum. |
| 6 | Provider-agnostic & licensing-aware | Justified deviation | MIT runner and helper fetched on demand; no GPL code. Deviation: game files downloaded for test boots, which needs ADR 0011 (narrows ADR 0009). |
| 7 | Declarative, reproducible pack state | Pass | The request is tested as description + game files together (FR-1, FR-3); nothing is added to the pack. |
| 8 | Dual-audience progressive disclosure | Pass | Plain outcome for beginners; command, log, exclusions, limit and keep-anyway for experts. |
| 9 | Simplicity, YAGNI & observability | Pass | One loader and one platform first; bisection deferred; bounded evidence per boot. |
