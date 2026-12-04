# Tasks 0028 — Change History & Undo

| | |
| --- | --- |
| **Spec ID** | `0028` |
| **Status** | mirrors `spec.md` |
| **Plan** | [`plan.md`](./plan.md) |

---

## Task list

- [x] **T-0028-01 — Entry contract in the port.** `label`, `changeId`, `ChangeEntry` types.
  **Maps to:** FR-1. **Done when:** typecheck passes.
- [x] **T-0028-02 — Seam records entries.** Unique id, before/after hashes, `applying` → `applied`,
  reserved paths refused. **Maps to:** FR-1, FR-6. **Done when:** adapter tests prove the entry
  matches the bytes on disk.
- [x] **T-0028-03 — Writers label their changes.** build, install, launchable, quests, kubejs.
  **Maps to:** FR-1. **Done when:** each writer's entry carries its label.
- [x] **T-0028-04 — Core history + undo.** `parseChangeEntry`, `listHistory`, `planUndo`,
  `applyUndo`, render. **Maps to:** FR-2…FR-8, AC-1…AC-9. **Done when:** one passing test per AC.
- [x] **T-0028-05 — CLI.** `mpa history`, `mpa undo [--id] [--apply] [--force] [--json]`, help text.
  **Maps to:** FR-9. **Done when:** CLI tests pass and a live build → install → undo → undo run is
  recorded in the implementation log.
- [x] **T-0028-06 — Desktop.** Service calls, IPC contract + guard, preload, History screen,
  capability registry. **Maps to:** FR-9. **Done when:** service/guard tests pass, desktop build is
  green and a screenshot of the screen is captured.
- [x] **T-0028-07 — Docs sync.** Spec index, roadmap, README command list, CLAUDE map,
  implementation log. **Done when:** links resolve.

## Definition of done

- [x] All acceptance criteria met and demonstrated.
- [x] Constitution gates pass.
- [x] `npm run check` + desktop typecheck/build green.
- [x] Docs and status updated; spec marked `done`.
