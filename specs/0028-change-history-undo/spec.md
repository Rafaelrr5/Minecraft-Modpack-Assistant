# Spec 0028 — Change History & Undo

> **Artifact:** `spec.md` — **WHAT & WHY**. No implementation detail (see [`plan.md`](./plan.md)).

| | |
| --- | --- |
| **Spec ID** | `0028` |
| **Status** | `done` |
| **Roadmap phase** | Phase 6 — Updates & Maintenance (safety of every change) |
| **Author / date** | Project owner + Claude · 2026-12-04 |
| **Related specs** | Extends `0003` (guarded `InstanceFs`: dry-run, backup before write). Covers every writer: `0008` build, `0011` quests, `0012` kubejs, `0018` install, `0025` launchable. Provides the undo `0027` FR-6 needs. Scope set by [ADR 0010](../../docs/decisions/0010-built-in-scope-pack-safety.md). |

## 1. Summary

Every change the assistant makes to a pack becomes an entry in the pack's history: what changed,
when, and by which action. The user can list that history and undo the latest change (or a chosen
one) in one step. Undo puts every touched file back exactly as it was, byte for byte: overwritten
files come back, files the change created disappear, files it deleted return. If the user has
edited those files since, undo stops and says which ones, instead of throwing their edits away.

## 2. Problem & motivation

Since `0003` every write is preceded by a backup in `.mpa-backups/<timestamp>/`. But a backup is
not an undo: the folder holds only the files that existed before, says nothing about files the
change created, and nothing tells the user which backup belongs to which action. Restoring by hand
means comparing folders, and a mistake deletes the user's work. A live run on 2026-12-04 showed
it: `build --apply` (9 files) then `install --apply` (6 jars) on one instance left two backup
folders, both **empty**, because every file was new. Nothing on disk said what either action had
added, so the "backup" could not take the pack back to any earlier state.

ADR 0010 makes "your pack never ends up broken" the product's promise. That promise needs a
reliable way back from any change, which `0027` (tuning) and future one-click crash fixes also
depend on.

## 3. Users & audience

- **Beginner:** "Undo last change" with a plain preview ("puts back 3 files, removes 6 new
  files") and one confirmation.
- **Expert:** the full history with ids and labels, undo of a specific entry, per-file before/after
  hashes, and an explicit override when files were edited since.

## 4. User stories

- As a **player**, I want to undo the update I just applied so that my pack works again.
- As a **pack author**, I want to see what each action changed so that I can trust the assistant
  with my files.
- As a **player who edited a config after a change**, I want undo to refuse rather than silently
  overwrite my edit.

## 5. Functional requirements

- **FR-1 Record:** every confirmed apply through the guarded `InstanceFs` MUST record a change
  entry with an id, time, a label naming the action, and for each touched file its state before
  and after (absent, or present with a SHA-256 of the bytes actually written), plus the folders
  the change created. The before-copy of a file lives at the same relative path inside the entry's
  backup folder.
- **FR-2 History:** the system MUST list a pack's entries newest first, read-only, saying for each
  whether its record is complete enough to undo. The full check of the user's current files
  happens in the undo preview (FR-3), so listing stays fast on large packs.
- **FR-3 Undo preview:** undo of the latest entry (default) or a chosen id MUST be **dry-run by
  default**, listing each file it will restore, remove or bring back.
- **FR-4 Exact restore:** a confirmed undo MUST leave every touched file byte-identical to its
  state before the change: overwritten → restored, created → removed, deleted → restored.
- **FR-5 Drift refusal:** if any touched file no longer matches its recorded after-state (edited,
  or changed by a later action), undo MUST refuse and name those files. An explicit expert override
  MAY proceed; the current state is still backed up first.
- **FR-6 Undo is a change:** an undo MUST go through the same guarded seam (backup first) and
  record its own entry, so it can itself be undone.
- **FR-7 All or nothing:** if any before-copy needed for the restore is missing or does not match
  its recorded hash, undo MUST refuse before writing anything.
- **FR-8 Legacy backups:** backup folders without an entry (made before this spec) MUST be listed
  as not undoable, with their path, never guessed at. Empty legacy folders hold nothing and are
  skipped.
- **FR-10 Interrupted changes:** a change interrupted half-way (crash, power loss) MUST still be
  undoable back to its before-state.
- **FR-11 History is write-protected:** no feature may write into the history folder except the
  guarded seam itself. Path checks are case-insensitive, and a single change may not name the same
  file twice in different letter case (packs must work on Windows and macOS too).
- **FR-12 No torn files:** each file is replaced in one step (written beside it, then swapped in),
  so an interrupted change leaves every file either fully before or fully after.
- **FR-13 Large packs:** hashing and restoring stream file contents; undoing a change that touched
  hundreds of jars must not load them all into memory.
- **FR-9 Both surfaces:** CLI (`history`, `undo`) and the desktop app MUST offer the same
  preview → confirm flow.

## 6. Non-functional requirements

- Offline, no network. Touches only the instance through the guarded seam (Constitution P4).
- The entry file is validated by parse-back when read; a malformed entry makes that entry
  not undoable, never crashes the listing.
- History lives in `.mpa-backups/`, which `0024` already keeps out of every export.

## 7. Inputs & outputs (contract sketch)

- **Inputs:** an instance path; optionally an entry id; the expert override.
- **Outputs:** `ChangeHistory` (entries with undo status) and an `UndoPlan` (per-file action, the
  drift list, refusal reason). After apply: the new entry id.

## 8. Acceptance criteria

- **AC-1** Given a build applied to an empty folder, when it is undone, then every file the build
  created is gone and the folder holds only the history.
- **AC-2** Given an install that added jars after a build, when the install is undone, then the
  jars are gone and the build's files are byte-identical to before the install.
- **AC-3** Given a change that overwrote and deleted files, when undone, then each file's bytes
  equal the originals (hash check).
- **AC-4** Given a touched file edited after the change, undo refuses and names it, and zero bytes
  change on disk. With the override, it proceeds and the edited version is in the new backup.
- **AC-5** Undo without confirmation writes nothing.
- **AC-6** Undoing the undo restores the state after the original change (redo).
- **AC-7** A missing or tampered before-copy makes undo refuse before any write.
- **AC-8** An old backup folder without an entry is listed as not undoable.
- **AC-9** The history listing survives a malformed entry file.
- **AC-10** Given an entry left in the `applying` state with only some files written, undo returns
  every file to its before-state.
- **AC-11** A planned change targeting the history folder is refused before anything is written.
- **AC-12** Two applies started at the same instant (same timestamp, run concurrently) get two
  separate entries and two separate backup folders.
- **AC-13** Undo of a build removes the folders the build created once they are empty, and never
  removes a folder that existed before or still holds other files.
- **AC-14** A change naming `mods/A.jar` and `mods/a.jar` is refused before anything is written.
- **AC-15** If a backup copy is changed between the undo preview and the confirmed undo, the
  undo refuses before writing anything.
- **AC-16** When a write fails half-way through a change, the user is told the change was
  interrupted and how to undo it, and undo returns every file to its before-state.

## 9. Out of scope

Undo of changes made outside the assistant; undo across instances; pruning old history (a later
retention setting); world saves (never touched by the assistant).

## 10. Open questions

None blocking. Default retention: keep everything; pruning is a later, explicit action.

---

## Constitution Gate

| # | Principle | Status | Notes |
| --- | --- | --- | --- |
| 1 | Spec-first | Pass | This spec precedes the code. |
| 2 | Module-first, CLI-first, UI-agnostic core | Pass | Undo planning is pure core logic over a port; CLI and desktop are thin adapters. |
| 3 | Validation discipline | Pass | Entries parse-back validated; every restore hash-checked; tests per AC. |
| 4 | User-data safety (backup/consent/dry-run) | Pass | Dry-run default; backup before the undo's own write; drift refusal protects later edits. |
| 5 | Sourced & version-pinned domain knowledge | N/A | No Minecraft domain facts involved. |
| 6 | Provider-agnostic & licensing-aware | N/A | No catalog access. |
| 7 | Declarative, reproducible pack state | Pass | Restores the exact prior files, including the packwiz state. |
| 8 | Dual-audience progressive disclosure | Pass | One-line preview for beginners; ids, hashes and override for experts. |
| 9 | Simplicity, YAGNI & observability | Pass | Reuses the existing backup folders; one JSON entry per change; no daemon, no database. |
