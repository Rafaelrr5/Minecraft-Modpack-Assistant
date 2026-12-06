# Plan 0030 — One-Click Crash Fixes

| | |
| --- | --- |
| **Spec ID** | `0030` |
| **Status** | mirrors `spec.md` |
| **Implements** | [`spec.md`](./spec.md) |

---

## 1. Approach overview

```
diagnose (0010) ─► planCrashFixes ─► CrashFixPlan (per finding: fix | already-fixed | not-fixable)
                        │  provider (0006 resolveModpack, isFileCompatible), 0002 predictRequirements
                        ▼
   selectFixes(plan, 'all' | [n…]) ─► buildFixRequest ─► CrashFixRequest (next PackState, profile, FileChange[])
                                         │ packFormat.assemble, planDownload (0018 hash check)
                                         ▼
                       --apply: testBootStep (0029)  ─►  instanceFs.apply({label, testBoot})  (0028)
```

Everything up to `CrashFixRequest` is core and performs no write. The CLI runner
(`cli/commands/diagnose-fix.ts`) reads the pack, calls the core, prints, and on `--apply` runs the
shared test-boot step and the guarded apply, the same way `install` does. The desktop service calls
the same runner with an `onDetail` observer.

Rejected: re-running `build` + `install` after editing the include list (loses pins of every other
mod and needs the original brief); writing jars and description in two requests (0029 FR-1 tests
one request).

## 2. Module & placement

- `core/crash-fixes/` — `types.ts`, `match.ts` (finding → pack mod, side and Java facts from the
  evidence), `plan.ts` (`planCrashFixes`), `request.ts` (`selectFixes`, `buildFixRequest`),
  `render.ts`, `index.ts`, `crash-fixes.test.ts`.
- `core/crash-diagnosis/detectors/wrong-java.ts` — export `javaFromClassfile` (reused, not copied).
- `cli/commands/diagnose-fix.ts` — `runDiagnoseFix` + `parseFixSelection`; `diagnose.ts` routes to it
  when `fix` is set; `main.ts` accepts a bare `--fix` (list) or `--fix <n|n,m|all>`, `--apply` and the
  test-boot flags; `help.ts`.
- Desktop — `services.diagnoseFix`, IPC channel `mpa:diagnose-fix` + guard schema, preload, main
  handler, `DiagnoseScreen` fix panel; `ConfirmWrite` gains optional wording props for the removal
  tick.

## 3. Decisions

- **Matching a finding to a pack mod** is exact after normalising case and punctuation, against the
  pack mod's slug and name (and, for `wrong-game-version`, the mod id and name Fabric prints). No
  prefix or fuzzy match: removing the wrong mod is worse than "can't fix".
- **Replacement and dependency resolution reuse `resolveModpack`** with a brief built from the pack
  (same Minecraft version, the pack's concrete loader pin) and `include: [projectId]`. Its result is
  the newest compatible build plus required dependencies; entries already in the pack (by project id
  or slug) are left untouched. Any blocking issue (`unresolved`, `unsatisfied-dependency`,
  `incompatible`) or `provider-error` for a needed mod makes the fix "can't fix" with the issue text.
- **"Already fixed" for `wrong-game-version`** = the pinned version id is among the catalog's builds
  for the pack's Minecraft version + loader.
- **Side** comes from the evidence: `environment type SERVER` or a missing `net/minecraft/client` class
  ⇒ the folder ran as a server ⇒ the mod is client-only; `environment type CLIENT` ⇒ server-only.
- **Java**: needed major = DOMAIN-KNOWLEDGE §2 for the pack's Minecraft. A class-file major above it
  is reported, not applied. Only majors the launch profile accepts (8/16/17/21) are written.
  `discoverJdks` (optional) names a matching Java on this computer.
- **Memory**: `predictRequirements` over the pack's mods, with categories from `provider.getMod`
  (unknown → the `0002` neutral weight, lower confidence, as `0002` already does). `maxXmxMb` is the
  `0027` seam.
- **Files**: description = `packFormat.assemble(next)` compared to what is on disk (write only what
  differs) + delete metafiles of removed mods; profile = `renderLaunchProfileJson`, re-parsed before
  use; jars = delete `mods/<old>` when present, write new jars from `planDownload` (verified) only
  when the pack's jars are installed in this folder (any pinned jar present).
- **Selection**: `all` = every fix that removes nothing; removals only by number. Two chosen fixes
  touching one slug → refused.
- **CLI UX**: `main.ts` rewrites a bare `--fix` (last argument, or followed by another `--option`) to
  `--fix=list`, so `node:util` `parseArgs` can keep `fix` a string option.
- **Exit codes**: list/preview 0 (1 when a chosen fix cannot be built); apply 0 when kept, 1 when
  refused by the test or the guard; usage errors 2.

## 4. Data contracts

```ts
type FindingFix =
  | { status: 'fixable'; findingIndex; category; mods; proposal: CrashFixProposal }
  | { status: 'already-fixed'; findingIndex; category; mods; message: string }
  | { status: 'not-fixable'; findingIndex; category; mods; reason: string };

interface CrashFixProposal {
  number: number;                 // 1-based, stable for one plan
  kind: 'update-mod' | 'remove-mod' | 'add-dependency' | 'set-side' | 'set-java' | 'set-memory';
  summary: string; label: string; details?: string;
  modChanges: ModChange[];        // add / remove / replace / set-side with before/after PackStateMod
  launchChange?: { field: 'java' | 'memory'; from: number; to: number };
  removesMod: boolean; suspected: boolean; warnings: string[];
}

interface CrashFixRequest {
  proposals; label; next: PackState; profile: LaunchProfile | null;
  changes: FileChange[]; files: { relPath; action: 'write' | 'delete' }[];
  jarsInstalled: boolean; failures: { fileName; reason }[]; ok: boolean; reason?: string;
}
```

## 5. Test strategy

- Core (`core/crash-fixes/crash-fixes.test.ts`): a fake catalog per AC (AC-1..8, AC-14), an in-memory
  instance for `buildFixRequest` (AC-12 hash mismatch).
- CLI (`cli/commands/diagnose-fix.test.ts`): real `GuardedInstanceFs` + `PackwizFormat` on temp
  folders, fake catalog, transport and test-boot runner: AC-9 (byte-identical after list/preview),
  AC-10 (apply + undo), AC-11 (failed test: nothing written; keep anyway), AC-13 (re-diagnosis), AC-15
  (JSON).
- Desktop: `services.test.ts` (structured result through the service), `ipc-guard.test.ts` (schema).
- Live: a dry-run against the real Modrinth catalog for AC-1 in `evidencias/`; AC-16/17 deferred.
