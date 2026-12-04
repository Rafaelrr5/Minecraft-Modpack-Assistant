# Validation before build — 2026-12-04

1. **Seam check (code):** every write reaches the instance through `GuardedInstanceFs.apply`
   (callers: `core/build`, `core/install`, `core/launchable`, `cli/commands/quests`,
   `cli/commands/kubejs`). Undo can therefore be recorded in one place.
2. **Problem measured:** `build --apply` (9 files) then `install --apply` (6 jars) on one instance
   left `.mpa-backups/2026-12-04T18-50-38-728Z/` and `.mpa-backups/2026-12-04T18-51-02-282Z/`, both
   empty. No record of what was added.
3. **Links:** every relative link and anchor in ADR 0010 and spec/plan/tasks 0028 resolves.
4. **Constitution gate:** see the table in `spec.md` (P5/P6 N/A, the rest Pass).
5. **Independent design review, round 1 — REVISE, 13 problems.** All folded in: atomic entry write,
   exclusive id claim, atomic file replace, after-hash from written bytes, created folders removed,
   port requirements explicit, case-insensitive reserved paths + case duplicates refused, backup
   reads through the guarded seam, streamed `copy` change, FR-1 derivation rule, fault tests on
   disk, interrupted-apply message.
6. **Round 2 — REVISE, 6 items.** Two were about the review text itself (no verdict line); the four
   design items were folded in: temp-then-rename for `copy` too, exclusive temp names
   `<file>.<id>.mpa-tmp` cleaned by undo, retention rule (nothing prunes; missing copy refuses),
   explicit case rule.
7. **Verdict:** no blocking item left → build.

# Build evidence — 2026-12-04

- **Tests bite:** `src/integration/instance-fs/history.test.ts` against the pre-0028 seam
  (`git show HEAD:src/integration/instance-fs/guarded-instance-fs.ts`): **0 pass / 17 fail**; with
  the new seam: **17 / 17 pass**.
- **Full gate:** `npm run check` green (typecheck, lint, build, tests); `desktop:typecheck`,
  `desktop:build`, `desktop:smoke`, `desktop:e2e` green.
- **Live run** against Modrinth (Fabric 1.21.1): [`live-run-2026-12-04.txt`](./live-run-2026-12-04.txt)
  — build (6 files) → install (3 jars) → history → undo preview → undo install (jars gone, build
  intact) → undo build refused because `pack.toml` was edited → `--force` → instance empty except
  the history.
- **Desktop:** an undo made from the History & undo screen on a real instance removed the 5 jars,
  kept the build's files, listed the undo as "undo of “install”" and the install as "undone"
  (screenshot kept outside the repo: it shows a local user path).
