# Live run — spec 0029 amendment: "cannot be tested right now" (2026-12-06)

Windows 11, the owner's 16 GB laptop with its usual programs open, Fabric 1.21.1 / loader 0.20.1,
HeadlessMC 3.0.0-RC9 (pinned), the assistant's own commands (`node src/cli/main.ts …`) and the built
desktop app. Throwaway test-boot cache and settings file (`MPA_TESTBOOT_CACHE`, `MPA_SETTINGS_FILE`,
consent already given there); throwaway packs built with `--no-test-boot`. Paths shortened to
`<work>`. Pack: Fabric API + Lithium, `-Xmx2051m` (the assistant's own figure).

## 1. CLI — `install --apply` refuses at low memory (AC-26, AC-28)

Free memory before: 1293 MB.

```
$ mpa install --instance pack --apply
  Not enough free memory for a test boot yet (1213 MB free, the pack uses 2051 MB). Checking again in 10 s (1 of 3); closing programs you are not using helps…
  Not enough free memory for a test boot yet (1726 MB free, the pack uses 2051 MB). Checking again in 10 s (2 of 3); closing programs you are not using helps…
  Not enough free memory for a test boot yet (1567 MB free, the pack uses 2051 MB). Checking again in 10 s (3 of 3); closing programs you are not using helps…

○ Test boot: Not kept yet, because the test boot can't run right now: there is not enough free memory for this pack (1796 MB free, the pack uses 2051 MB). Nothing was changed. Close some programs you are not using (a browser with many tabs, another game), then try again.
  Two ways forward: run the same command again, or keep it without a test by adding --no-test-boot
  (it is then recorded as not tested).
exit=1
```

33 s in total. sha256 over every file in the pack folder before and after: identical
(`734d1859…64f1` both times); no new history entry.

## 2. CLI — keep-anyway does not keep it; `--no-test-boot` does (AC-27)

```
$ mpa install --instance pack --apply --keep-anyway
○ Test boot: Not kept yet, because the test boot can't run right now: there is not enough free memory for this pack (741 MB free, the pack uses 2051 MB). Nothing was changed. …
exit=1
$ mpa install --instance pack --apply --no-test-boot
○ Test boot: Not tested (skipped).
Applied — wrote 2 jar(s) to mods/.
exit=0
$ mpa history --instance pack
  …  install  …  2 file(s), not tested (skipped), can be undone
  …  build    …  5 file(s), not tested (skipped), can be undone
```

## 3. Desktop — Install screen (AC-29)

First attempt: memory recovered on the third re-check (724 → 1170 → 1970 MB, then enough), so the
boot ran (AC-28, recovery path). The game then stopped while creating the world, after 159 s, with
exit code 1 and no crash report (last log line: `Preparing spawn area: 18%`). The screen showed
"This change would stop your pack from starting: An unclassified exception was thrown during load."
and nothing was written. The same two mods passed on 2026-12-04 with memory to spare, so this is
almost certainly the machine running out of memory *during* the boot. **Open issue:** a boot
squeezed for memory mid-run is not yet told apart from a broken pack (not part of this amendment).

Second attempt, with the pack's `-Xmx` raised to 14000 MB in its launch settings so the low-memory
path is certain: after the three re-checks the screen showed

> Test boot: Not kept yet, because the test boot can't run right now: there is not enough free
> memory for this pack (2780 MB free, the pack uses 14000 MB). Nothing was changed. Close some
> programs you are not using (a browser with many tabs, another game), then try again.
>
> You can try again, or keep the change without a test (it is then recorded as not tested).
>
> [Try again] [Keep without testing…]

"Keep without testing…" ticked "Skip the test boot for this change" and opened the usual
"Download and install these jars?" confirmation; "Confirm and write" installed 2 jars; the result
read "Test boot: Not tested (skipped). Installed 2 jar(s)." History: one `install` entry, "not tested
(skipped)"; none for the refused attempt.

Not exercised live: the Build and KubeJS screens and the crash "Fix this" panel (same component,
same structured flag; covered by typecheck and the service/command tests), low disk, download and
setup failures (fake runner only).
