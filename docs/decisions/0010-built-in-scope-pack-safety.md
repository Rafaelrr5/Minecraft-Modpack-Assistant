# ADR 0010 — Built-in scope: what ships inside, what is fetched on demand, what stays out

| | |
| --- | --- |
| **Status** | `accepted` |
| **Date** | 2026-12-04 |
| **Deciders** | Project owner + Claude |
| **Related** | [ADR 0009](./0009-launcher-handoff-for-client-launch.md) (launcher handoff); specs [`0007`](../../specs/0007-conflict-preflight/spec.md), [`0010`](../../specs/0010-crash-diagnosis/spec.md), [`0023`](../../specs/0023-distribution-gate/spec.md), [`0025`](../../specs/0025-launchable-handoff/spec.md), [`0027`](../../specs/0027-machine-fit-tuning/spec.md), [`0028`](../../specs/0028-change-history-undo/spec.md); Constitution P4/P6/P9 |

---

## Context

The project owner wants players to get, in one app, things they currently assemble from several
tools. A survey of what already exists (2026-12-04) shows that no single feature is new:

| Need | Existing tool | Licence / terms |
| --- | --- | --- |
| Describe a world → AI builds a checked pack | Player Games "Loom" | closed, paid credits |
| Crash explained + one-click fix | Cubiq Launcher crash helper; Crash Assistant mod; MCDoctor.ai | Crash Assistant: author's own licence, "All Rights Reserved unless otherwise" |
| Pre-launch conflict check with test boots + bisection | emendator | GPL-3.0 |
| Headless game boot for automated tests | HeadlessMC / mc-runtime-test | MIT |
| Pack format + git workflow | packwiz (already our format) | MIT |
| Full client launcher | Prism Launcher | GPL-3.0 |

So the product's difference cannot be a feature list. It is a promise the existing pieces already
point at: **the user's pack never ends up broken** — every change is previewed, checked, applied
with a backup, and can be undone. Bundling everything else would turn the app into the bloated
all-in-one it competes with, and each built-in feature is maintenance forever (Minecraft and the
loaders change every few months).

Two outside constraints shape what "built in" may mean:

- **Licences.** This project is MIT. Copying GPL-3.0 code (Prism, emendator) would relicense the
  whole project; Crash Assistant's licence reserves all rights. Ideas are free to re-implement;
  their code is not free to copy.
- **Content distribution.** Mod jars are the authors' property. CurseForge lets authors switch off
  third-party distribution, and announced that its CDN requires an API key from 2026-07-16
  (blog.curseforge.com, "Introducing API Key Authentication for CurseForge File Downloads").
  Modrinth serves files through its public API.

## Decision

**We will build in only what serves the pack-safety promise, re-implemented in our own MIT code or
taken from MIT-compatible code; anything else a player needs is either delegated to the launcher
(ADR 0009) or downloaded on demand from its original source at the user's request — never bundled
inside our installer.**

| Tier | Item | Owner |
| --- | --- | --- |
| **Built in** | Conflict pre-flight + distribution gate | `0007`, `0023` (done) |
| | Crash diagnosis with remediation, optional mclo.gs second opinion | `0010` (done) |
| | Change history + one-step undo of every write | `0028` |
| | Automatic test boot before a change is kept | next spec, after the feasibility spike |
| | Machine fit, memory sizing, tuning | `0027` (draft) |
| | Export / launcher handoff (`.mrpack`, CurseForge, Prism) | `0015`, `0025` (done) |
| **Delegated to the launcher** | Account sign-in, game download, Java download | Prism / Modrinth App (ADR 0009) |
| **On demand, from source** | Mods, including helper mods such as Crash Assistant | Modrinth / CurseForge APIs, honouring the author's distribution switch |
| **Out** | Skins/cosmetics, voice chat, HUD/zoom/replay client mods, server hosting | client launchers (Lunar, Arctic, …) |

A built-in feature ships only when it is at least as good as the standalone tool it replaces;
otherwise we install or point to that tool instead.

## Options considered

- **Option A — Safety-scoped built-ins (chosen).** One clear promise; each item reuses the guarded
  `InstanceFs`, the diagnosis taxonomy and the pinned `PackState` we already have. Cost: features
  players ask for (cosmetics, voice) are refused by design.
- **Option B — Bundle everything players use.** Maximum convenience on paper. Cost: licence
  conflicts (GPL, reserved rights), redistributing authors' jars, and a maintenance surface the
  project cannot carry; it also erases the one thing that sets the app apart.
- **Option C — No built-ins, link out to other tools.** Least code. Cost: the user still juggles
  several tools, which is the problem we were asked to solve.

## Consequences

- **Positive:** a scope rule any contributor can apply ("does this keep the pack safe?"); no
  licence contamination; no redistribution of third-party jars.
- **Negative / trade-offs:** popular requests outside the promise are declined; the test boot
  depends on running the game headless, which needs a feasibility spike before its spec.
- **Follow-ups:** spec the test boot once the spike reports; spec one-click application of
  `0010` remediations on top of `0028`'s undo. Revisit this ADR if a GPL-compatible relicensing
  is ever chosen, or if CurseForge distribution terms change.

## Relationship to the constitution / vision

Serves [`VISION.md`](../VISION.md)'s "one step ahead" promise and makes Constitution
[P4](../../memory/constitution.md#principle-4--user-data-safety-backup-consent-dry-run-by-default)
(backup, consent, dry-run) the product's headline instead of a guardrail.
[P6](../../memory/constitution.md#principle-6--provider-agnostic--licensing-aware) (licensing-aware)
decides what may be built in; [P9](../../memory/constitution.md#principle-9--simplicity-yagni--observability)
(YAGNI) decides what stays out.
