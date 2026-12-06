# Evidence — spec 0030, 2026-12-06

## Live dry-run against the real Modrinth catalog (AC-1, AC-9 live)

Setup (throwaway folder outside the repo; `MPA_SETTINGS_FILE` and `MPA_TESTBOOT_CACHE` pointed into
it, so no real settings or cache were read): a Fabric 1.21.1 pack (loader 0.16.14) pinning
**Fabric API `0.92.2+1.20.1`** (Modrinth version `P7uGFii0`), its jar downloaded and sha512-verified
into `mods/`, a launch profile (Java 21, 4096 MB), and the `0029` spike's crash log with the version
string adjusted to the pinned build, as `logs/latest.log`.

`mpa diagnose --instance <pack> --fix` (excerpt):

```
Fixes
  1. Replace Fabric API 0.92.2+1.20.1 with 0.116.19+1.21.1, its build for Minecraft 1.21.1.
     fabric-api: fabric-api-0.92.2+1.20.1.jar → fabric-api-0.116.19+1.21.1.jar (version P7uGFii0 → xAFIszFy, sha512 pinned). Chosen like `orchestrate`: the newest build for Minecraft 1.21.1 (fabric), releases first (spec 0006).

Nothing has been changed. To preview fix 1: mpa diagnose --instance <pack> --fix 1
```

`mpa diagnose --instance <pack> --fix 1` (excerpt — the new jar was downloaded and verified in
memory; nothing written):

```
Fix to apply: replace fabric-api with its 1.21.1 build
Files:
  + write  mods/fabric-api.pw.toml
  + write  index.toml
  + write  pack.toml
  - remove mods/fabric-api-0.92.2+1.20.1.jar
  + write  mods/fabric-api-0.116.19+1.21.1.jar
Dry-run — nothing written. Add --apply to apply this fix.
exit 0
```

`--fix 1 --json` parsed; `plan.proposals[0].label` = `Fix: replace fabric-api with its 1.21.1
build`, `request.ok` = true, the five file effects above.

sha256 of every file in the pack folder before and after the three runs: **identical**. No settings
file and no test-boot cache were created.

## Automated (fake catalog / fake runner, real files for the CLI)

| AC | Test |
| --- | --- |
| AC-1..8, AC-14 | `src/core/crash-fixes/crash-fixes.test.ts` (10 tests) |
| AC-9..13, AC-15, FR-11, FR-16 | `src/cli/commands/diagnose-fix.test.ts` (9 tests, `GuardedInstanceFs` + `PackwizFormat` on temp folders) |
| AC-15 (desktop) | `src/desktop/services.test.ts` (service list/preview/apply), `src/desktop/ipc-guard.test.ts` (schema) |

Gates on this change: `npm run check` — 732 tests, 725 pass, 0 fail, 7 skipped (baseline 711);
`desktop:typecheck` and `desktop:build` clean; gitleaks: no leaks; semgrep `p/default` + `p/secrets`
over the changed TypeScript: 0 findings.

## Not exercised (why the spec stays `in-progress`)

- **AC-16** — applying a fix with a **real** test boot (HeadlessMC + Java). Not run: the machine was
  in use for a game and real boots were not allowed. To run: in a throwaway Fabric 1.21.1 pack like
  the one above, with test-boot consent, `mpa diagnose --instance <pack> --fix 1 --apply`, expect
  "Tested: your pack started a world" and a `Fix: replace fabric-api …` history entry; then
  `mpa undo --instance <pack> --apply`.
- **AC-17** — the desktop flow on screen (Fix this → preview → confirm → result). The service,
  IPC guard, preload and handler are covered by tests and the renderer typechecks and builds, but no
  window was opened (`desktop:e2e` / screenshots deferred for the same reason).
