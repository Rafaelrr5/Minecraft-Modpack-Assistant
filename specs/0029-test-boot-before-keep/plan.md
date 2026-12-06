# Plan 0029 — Test Boot Before a Change Is Kept

| | |
| --- | --- |
| **Spec ID** | `0029` |
| **Status** | mirrors `spec.md` |
| **Implements** | [`spec.md`](./spec.md), [ADR 0011](../../docs/decisions/0011-test-boot-runner-downloads-game-files.md) |

---

## 1. Approach overview

One core gate, called by every command that writes something the game loads, **before** the
command's guarded apply:

```
command (--apply)  →  plan (as today)  →  testBootStep  →  gate.apply ? instanceFs.apply(..., { testBoot: record })
                                                     └→ not applied: print result, exit 1, nothing written
```

The gate (`core/testboot/gate.ts`) is pure decision logic: trigger (FR-2), consent and availability
(FR-8, FR-12), Java selection through the existing `GameLauncher.discoverJdks` (FR-4), exclusions
(FR-15), interpretation (FR-7, FR-13), diagnosis through `runDiagnosis` (FR-16). Everything
environment-sensitive (download, verify, copy the game folder, boot, kill, evidence) sits behind a
new `TestBootRunner` port, implemented with HeadlessMC in `integration/testboot/`.

Rejected: testing after the write and undoing on failure through `0028` (the instance would hold an
untested state for a minute, and a crash of the assistant mid-boot would leave it there); building
the test area from the pack description only (misses user files and leftover jars, FR-3).

## 2. Module & placement

- `core/ports/test-boot-runner.ts` — `TestBootRunner`, `TestBootRequest`, `TestBootRun`,
  `RunnerAvailability`, `NotAvailableReason`, `TestBootSettingsStore`.
- `core/ports/instance-fs.ts` — `ChangeTestResult`; `ApplyOptions.testBoot?`;
  `ChangeEntry.testBoot?` (optional field in `mpa-change/1`: old entries stay valid, AC-24).
- `core/testboot/` — `types.ts`, `untestable-mods.ts` (data, FR-15), `rules.ts` (pure rules),
  `gate.ts` (`runTestBootGate`, `testBootRecordOf`, `instanceKeyFor`), `render.ts`.
- `core/crash-diagnosis/detectors/wrong-game-version.ts` — new category `wrong-game-version`
  (FR-16); `missing-dependency` no longer fires on that screen alone.
- `core/history/` — `entry.ts` parses `testBoot` (unreadable → dropped), `render.ts` shows it.
- `integration/testboot/` — HeadlessMC runner, pins, test area, settings store.
- `cli/commands/testboot-gate.ts` (shared step), `testboot-ports.ts` (real wiring), `testboot.ts`
  (`mpa testboot`); flags `--no-test-boot`, `--keep-anyway`, `--test-time-limit` on `build`,
  `install`, `kubejs`.
- Desktop — services, IPC + guard, preload, capability, `TestBootScreen.tsx`, controls and results
  on the Build, Install and KubeJS screens.

## 3. Decisions

- **The build request includes its jars.** `build --apply` fetches (verifies) the jars `install`
  would write, and tests description + jars together; only the description is written. `install`
  then writes the same jars and the runner returns the earlier identical pass (`reuseIdenticalPass`,
  fingerprint of the test area) instead of booting twice.
- **Dependents of left-out mods are learned from the boot.** Only renderer replacements are listed
  as data. When a boot fails with Fabric's `… requires … mod 'Sodium' (sodium), which is missing`
  and the missing mod was left out, the requirer is left out too and the boot repeats (at most 3
  times; Fabric fails such packs in about 10 s).
- **Untestable without booting.** A request whose only changes are jars that are all left out is
  `untestable` without a boot.
- **Fatal lines end a boot early**: `Incompatible mods found!`, `A mod crashed on startup!`, a crash
  report header (DOMAIN-KNOWLEDGE §10).
- **Default time limit** `max(300 s, 5 × (60 s + 1.5 s × jars))` — a shortcut from one 2-mod
  measurement (spec Q7).
- **Free memory** must cover the pack's `-Xmx`; **free disk** must cover the remaining download plus
  2 GB.
- **Consent** is one remembered record in the user's settings file; the CLI shows the text with
  `mpa testboot --consent` and records it with `--yes`; the desktop requires one checkbox.
- **`launchable` is not re-tested** (spec FR-2, amended): it copies a pack already tested at
  build/install into a launcher's folder.
- **Cancel, busy and instance-changed** are not FR-13 outcomes of a test; all leave the request
  unapplied. `instance-changed`: a file the request touches has a different sha256 after the boot
  than before it (AC-19); other files never block.
- **The gate passes the chosen JDK to `prepare`** (the Fabric installer runs on it during download).
- **A runner that is ready but cannot set up a boot** (test area, process start) reports
  `setup-failed`, not a download problem.
- **Paths are resolved** before the gate, so one pack has one lock key however its path is typed.
- *(Amended 2026-12-06, spec FR-12/FR-13.)* **Temporary reasons refuse.** `gate.ts` lists
  `TEMPORARY_NOT_AVAILABLE_REASONS` (`low-memory`, `low-disk`, `download-failed`,
  `verification-failed`, `setup-failed`); for those the result is `not-available` with
  `apply: false` and `temporary: true`, so `testBootRecordOf` returns nothing and every caller's
  existing `if (!gate.apply) return 1` writes nothing. `busy` gets `temporary: true` too.
  `keepAnyway` is only read by `interpret` for `failed`/`timed-out`, so it never reaches these.
  `render.ts` prints the retry / `--no-test-boot` line; the desktop `TestBootOutcome` shows "Try
  again" / "Keep without testing" from the `temporary` flag. No new outcome, no new history field.
- *(Amended 2026-12-06.)* **Low-memory re-check** lives in the gate behind
  `TestBootGateDeps.memoryWait` + an injectable `sleep`; only the real ports
  (`testboot-ports.ts`) turn it on (3 checks × 10 s), so tests and embedders never wait.

## 4. Data contracts

```ts
interface ChangeTestResult {            // stored in the 0028 change entry
  outcome: 'passed' | 'partial' | 'untestable' | 'not-available' | 'skipped' | 'failed' | 'timed-out';
  keptDespiteFailure?: boolean;
  durationMs?: number;
  excluded?: string[];                   // mod names
}
```

Runner cache (default `%LOCALAPPDATA%/mpa/testboot`, `MPA_TESTBOOT_CACHE`): runner binary, helper
jars, shared game files, per-instance `areas/<key>/<bootId>/{boot.log, command.txt, result.json}`
(last 10 kept). Settings (default `%APPDATA%/mpa/settings.json`, `MPA_SETTINGS_FILE`):
`{ consent?: { givenAt }, timeLimitSec? }`.

## 5. Test strategy

- Core: `core/testboot/testboot.test.ts` — fake runner, one test per AC that does not need a game
  (AC-26..AC-28 added 2026-12-06; red on the pre-amendment code).
- `0010`: the spike's real log as fixture (`wrong-game-version.log`); red on the old code
  (classified `missing-dependency`).
- History: `integration/instance-fs/history.test.ts` — result stored, old entries undo.
- Commands: `cli/commands/testboot.test.ts`, `build.test.ts` — real guarded seam on temp dirs: a
  failed boot leaves every file byte-identical.
- Adapter: `integration/testboot/testboot.test.ts` — area copy/overlay/exclude, isolation of the
  source folder, fingerprint, reuse, lock, retention; no download, no Java.
- Live (`evidencias/`): AC-1, AC-2, AC-5 (Sodium), AC-8/9 (limit, no process left), AC-10 (busy),
  AC-17 (reuse), AC-18 (nothing outside the test area), with the HeadlessMC runner on Windows.
