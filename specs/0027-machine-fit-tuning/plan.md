# Plan 0027 — Machine Fit & Performance Tuning

| | |
| --- | --- |
| **Spec ID** | `0027` |
| **Status** | mirrors `spec.md` |
| **Implements** | [`spec.md`](./spec.md), [ADR 0012](../../docs/decisions/0012-gpu-preference-write-outside-instance.md) |

---

## 1. Approach overview

Two read-only answers and one guarded change:

```
mpa fit      → MachineProbe + instance/mod list → computeFit (pure)       → verdict + arithmetic
mpa tune     → same reads + mod config files    → planTuning (pure)       → preview
   --apply   → Prism running? refuse │ InstanceFs.apply (history, undo) │ GPU: record → write → read back
mpa fit --after-session → latest.log + stored baseline → afterSession (pure) → before/after + routing state
```

All judgement is pure core (`src/core/fit/`): the budget arithmetic, heavy-feature detection, the
GPU rules, the log reading and the tuning plan. Everything the OS knows sits behind ports
(`src/core/ports/machine.ts`) implemented in `src/integration/machine/`. The CLI (`fit`, `tune`) and
the desktop Machine fit screen are thin adapters over the same runners.

Rejected: a hidden OpenGL probe to prove GPU routing (needs native code or launching Java with
LWJGL outside the game — spec §6 says the core never launches the game; amended FR-4 uses the next
game log instead); writing the graphics preference through `InstanceFs` (not an instance file —
ADR 0012 Option B); tuning profiles as JSON files (JSON imports need build-time copying for `tsc` and
the desktop bundle; a data-only module has the same "edit values, not code" property, as `0029`'s
`untestable-mods.ts` already does).

## 2. Module & placement

- `core/ports/machine.ts` — `MachineProbe`, `MachineReadout`, `GpuInfo`, `ProcessProbe`,
  `GpuPreferenceStore`, `GpuPreferenceValue`, `GpuRoutingJournal`, `GpuRoutingRecord`.
- `core/fit/` — `types.ts`; `heavy-features.ts` and `tuning-profiles.ts` (data); `fit.ts`
  (`heapBudgetMb`, `computeFit`, `detectHeavyFeatures`, `capXmxToBudget`); `gpu.ts` (classify,
  preference text, `routingState`); `session.ts` (`parseSessionLog`, `compareSessions`,
  `afterSession`); `tuning.ts` (`planTuning`, minimal text editors with parse-back); `render.ts`.
- `integration/machine/` — `NodeMachineProbe` (node:os + one hidden PowerShell query on Windows),
  `OsProcessProbe` (tasklist / ps), `RegistryGpuPreferenceStore` (read: PowerShell with inputs in
  environment variables; write: `reg.exe` argument arrays; key injectable, restricted to
  `HKCU\Software\`; `MPA_GPU_PREFERENCE_KEY` for live checks), `FileGpuRoutingJournal`
  (`gpu-routing.json` beside the settings file), `createMachinePorts`.
- `cli/commands/fit.ts` — `runFit`, `runAfterSession`, `runTune`, `runUndoGpu` (+ `*Cli` wiring);
  `cli/main.ts` parses `fit` and `tune`; `help.ts` documents them.
- `cli/commands/build.ts` — optional `machine` port caps the written `-Xmx` (FR-8).
- Desktop — `services.ts` (`fit`, `fitAfterSession`, `tune`, `tuneUndoGpu`), IPC contract + guard
  schemas, preload, main handlers, capability `fit` (Maintain), `screens/FitScreen.tsx`.

## 3. Data contracts

```ts
type FitVerdict = 'fits' | 'fits-if-apps-closed' | 'does-not-fit' | 'unknown';
interface FitReport { verdict; headline; machine: MachineReadout; arithmetic: FitArithmetic;
  steps: string[]; heavy: HeavyFeatureHit[]; gpuNotes: string[]; warnings: string[]; routing? }
interface FitArithmetic { totalMb; osReserveMb; jvmOverheadMb; budgetMb; freeMb;
  recommendedMb?; minMb?; suggestedXmxMb?; chosenXmxMb?; neededNowMb? }
interface TuningPlan { changes: TuningChange[]; skipped: TuningSkip[]; fileChanges: FileChange[];
  gpu?: { appPath; location; before: string | null; after; reason }; gpuSkip? }
interface TuningChange { file; setting; label; before; after; reason; source }
interface AfterSessionReport { status: 'compared' | 'no-baseline' | 'no-new-session' | 'no-log';
  before?; after?; rows: { what; before; after; trend }[]; rendererUse?; routing?; message }
// stored with the tuning change: .mpa-fit/session-before.json
interface SessionBaseline { schema: 'mpa-fit-baseline/1'; appliedAt; logSha256?; before? }
// %APPDATA%/mpa/gpu-routing.json (beside settings.json)
{ schema: 'mpa-gpu-routing/1', records: { id, at, location, appPath, before, after, undoneAt? }[] }
```

## 4. Algorithms & logic (all deterministic)

1. **Budget:** `total − 4096 − 1024`. Recommendation = the pack's need (0002 report, the instance's
   own `-Xmx`, or `--xmx`), raised to a heavy feature's documented floor (Distant Horizons 6144 MB).
   Suggestion = `min(recommendation, budget)`. Verdict: `does-not-fit` if the minimum exceeds the
   budget; `fits` if free ≥ suggestion + 1024; else `fits-if-apps-closed`. Warnings: current setting
   above budget; free below the chosen `-Xmx` (Prism's "Not enough RAM"); suggestion below the
   recommendation.
2. **Heavy features:** slug or jar-file-name prefix match against the data table; a shader loader adds
   the GPU note regardless of the `shaders` flag (AC-6).
3. **GPU:** vendor from the PCI id, kind from vendor + name rules, VRAM from the 64-bit driver value
   (32-bit `AdapterRAM` only below its ceiling). Renderer string matched to an adapter by normalised
   name. Preference text parsed into pairs; the fix keeps every other pair and sets
   `GpuPreference=2;`; a malformed value is rewritten from its well-formed pairs.
4. **Tuning:** for each profile file present, check each key's current type; rule `set-boolean`,
   `at-most`, `at-most-cpu-share` (never raises). Edits are single-line text replacements (TOML within
   its table; JSON only when the key name occurs once), then the file is parsed back and must equal
   the original with exactly those values changed, or the file is skipped. Memory: Prism
   `MaxMemAlloc` (only under `OverrideMemory=true`; `MinMemAlloc` lowered if above) or
   `mpa-launch.json`, lowered only when above the budget.
5. **Session log:** first timestamp → `Sound engine started`; Sodium/FML renderer line; `Can't keep up`
   count and worst delay; `OutOfMemoryError`. Compared against the stored baseline; same log SHA-256
   = no new session.

## 5. External integrations

None over the network for `fit`/`tune` on an instance. Sizing a mod list before install reuses the
`0002`/`0006` path (catalog). OS facts and formats: DOMAIN-KNOWLEDGE §11 [S30]–[S45].

## 6. Safety & side effects

- `fit`, `fit --after-session`: read-only (instance files through `InstanceFs.readText/hashFile`).
- `tune`: preview by default. `--apply`: refuse if Prism runs or the check fails; instance files
  through `InstanceFs.apply` (backup, history entry labelled `tune`, undo with `mpa undo`); the
  baseline file rides in the same change.
- `--gpu --apply`: previous value recorded first, then written, then read back; undo with
  `mpa tune --undo-gpu --apply`, refused on drift unless `--force` (ADR 0012). The adapter refuses any
  key outside `HKCU\Software\`.

## 7. Validation & testing strategy

- `core/fit/fit.test.ts` — AC-1, AC-3 (plan values), AC-6, FR-1/2/4/5/7/8 rules, parse-back of edits.
- `cli/commands/fit.test.ts` — real guarded FS on temp folders, fake ports: AC-2, AC-3 (zero bytes),
  AC-4 (undo byte-for-byte), AC-5, after-session, build cap.
- `integration/machine/machine.test.ts` — query parsing (live JSON shape), probe, tasklist, registry
  store argument arrays and environment inputs, journal round-trip.
- Desktop — `services.test.ts`, `ipc-guard.test.ts`, capabilities registry test.
- Live (evidencias): read-only `mpa fit` on the development laptop; tune preview/apply/undo on a
  throwaway Prism-style instance; registry round-trip on a throwaway key, deleted afterwards.

## 8. Observability

Every number that decided the verdict is in `arithmetic` and `steps`; every change carries its
reason and source; every skipped setting says why; the routing state says "set, not confirmed yet"
until a log proves it.

## 9. Risks & mitigations

- Undocumented preference format → checked against the live value, other pairs preserved, read back.
- Mod config keys move between versions → key-presence gating, versions recorded per profile.
- Constants are v1 → named, sourced, one place (`fit.ts`), recalibrate later (spec Q2).
- GPU kind by name rules → unknown when unrecognised; never guessed.

## 10. Rollout

Core + ports → adapters → CLI → build cap → desktop → docs; all in one change.

---

## Constitution Re-check

P1 spec/plan/tasks exist. P2 core pure, OS behind ports, CLI/desktop thin. P3 every edited file parsed
back; registry value read back; GPU success only by log. P4 preview default, confirm, backup + history,
Prism refusal, exact undo for the one outside write (ADR 0012). P5 **now Pass** — DOMAIN-KNOWLEDGE §11.
P6 no catalog access for instance checks. P7 pinned pack state untouched (user-side tuning only).
P8 one-line verdict, expandable arithmetic and per-file diff. P9 Windows first, data-file profiles.
