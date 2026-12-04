# Plan 0028 — Change History & Undo

| | |
| --- | --- |
| **Spec ID** | `0028` |
| **Status** | mirrors `spec.md` |
| **Implements** | [`spec.md`](./spec.md) |

---

## 1. Approach overview

Every write already passes through one seam, `GuardedInstanceFs.apply` (callers: build, install,
launchable, quests, kubejs). That seam already copies each existing target into
`.mpa-backups/<id>/` before writing. We extend it to also write a small JSON **change entry** into
the same folder, recording each touched file's before/after state as SHA-256 hashes. Undo is then
pure core logic: read the entry, verify the before-copies, compare the current files with the
recorded after-state, and build an ordinary `ChangePlan` that the same guarded seam applies (so
the undo is backed up and recorded like any other change).

Rejected: a separate history database (a second source of truth that can disagree with the backup
folders); git inside the instance (heavy, surprises users, conflicts with packs that are already git
repos); diff/patch storage (jars are binary; whole-file copies are what the backups already hold).

## 2. Module & placement

- `core/ports/instance-fs.ts` — `ApplyOptions.label?`, `ApplyResult.changeId?`, and the entry types
  (`ChangeEntry`, `ChangeFileRecord`, `FileState`) because the adapter writes them and the core
  reads them.
- `core/history/` (new) — `entry.ts` (parse + validate an entry), `history.ts` (`listHistory`),
  `undo.ts` (`planUndo`, `applyUndo`), `render.ts` (beginner/expert text). UI-agnostic; reads only
  through `InstanceFs.listFiles/readText/readBytes`.
- `integration/instance-fs/guarded-instance-fs.ts` — unique entry id, hashes, entry write, reserved
  paths.
- `cli/commands/history.ts` — `mpa history`, `mpa undo`.
- Desktop — `services.ts` (`history`, `undo`), IPC contract + guard, preload, `HistoryScreen.tsx`,
  capability registry entry.
- Writers pass a `label` (`build`, `install`, `launchable`, `quests`, `kubejs`, `undo <id>`).

## 3. Data contracts

```ts
type FileState = { readonly present: false } | { readonly present: true; readonly sha256: string };

interface ChangeFileRecord {
  readonly relPath: string;      // forward slashes, relative to the instance
  readonly before: FileState;    // before.present ⇒ a byte copy exists at <backup>/<relPath>
  readonly after: FileState;
}

interface ChangeEntry {
  readonly schema: 'mpa-change/1';
  readonly id: string;           // = the backup folder name
  readonly createdAt: string;    // ISO 8601
  readonly label: string;
  readonly status: 'applying' | 'applied';
  readonly files: readonly ChangeFileRecord[];
  readonly createdDirs: readonly string[]; // folders that did not exist before, deepest first
}

// Two new FileChange kinds, executed only by the guarded adapter:
| { kind: 'copy'; relPath: string; fromRelPath: string; sha256: string } // streamed; source hash re-checked at apply
| { kind: 'remove-dir'; relPath: string }                                   // only if empty; otherwise left in place
```

The port gains an optional streaming `hashFile(instanceDir, relPath)`; history and undo refuse with
a clear message when an `InstanceFs` implementation lacks `listFiles`, `readText` or `hashFile`.

Stored at `.mpa-backups/<id>/.mpa-change.json`, always written to a temp file and renamed into
place (never truncated). A change whose path is under `.mpa-backups/` or is `.mpa-change.json`
(compared case-insensitively) is refused by `apply`, as is a plan naming one file twice in
different case. Exception: a `copy` change may *read* from `.mpa-backups/` (that is how undo
restores).

## 4. Algorithms & logic (all deterministic)

**apply (adapter):** validate every path (existing escape rules + reserved paths + case
duplicates) and, for `copy` changes, re-hash the source and refuse on mismatch → claim a unique id
with an exclusive `mkdir` (timestamp; on `EEXIST` retry `-2`, `-3` …), so concurrent applies never
share a folder → pass 1: back up existing targets (streamed copy) and hash them (before) → compute
after-hashes from the exact bytes that will be written (the UTF-8 buffer for text, the bytes for
`write-bytes`, the source hash for `copy`, absent for deletes) and record the folders that do not
exist yet → write the entry with `status: 'applying'` → pass 2: every write, `write-bytes` **and** `copy` goes to a temp file beside
the target named `<file>.<id>.mpa-tmp`, created exclusively (`wx`, never overwrites anything), then
renamed over the target (atomic replace on the same volume); a failed step unlinks its temp file →
rewrite the entry with `status: 'applied'`. If pass 2 throws, the entry stays `applying` and the error tells the user the
change id and the undo command.

**listHistory:** list files under `.mpa-backups/`, group by first folder; a folder with a valid entry
is an undoable item (structural check: entry parses, every `before.present` copy exists); a folder
without one is `legacy`; a malformed entry is `unreadable`. Newest first. No hashing of the user's
files here (cheap listing); the full check happens in `planUndo`.

**planUndo(id, {force}):** read + validate the entry → for each record: if `before.present`, hash
the backup copy through the guarded seam (same escape checks as any read) and require it to equal
`before.sha256` (else refuse: FR-7) → hash the current file and classify: matches `after` (or, for
`applying`, matches `before` or `after`, since replaces are atomic) ⇒ clean; else drift → actions:
`before.present` ⇒ `copy` from the backup (`restore`, or `unchanged` when the current hash already
equals it); `!before.present` ⇒ `delete` when present (`remove`), else `unchanged`; then
`remove-dir` for each created folder, deepest first; for an `applying` entry, also `delete` any
leftover `<file>.<id>.mpa-tmp` (names are known from the records) → refusal when drift and not `force`, or when
nothing is left to change.

**applyUndo:** refuses without confirm or with a refusal; otherwise `instanceFs.apply(changePlan,
{ confirm: true, label: 'undo <id>' })`.

**Case rule:** a record is matched by its stored `relPath` through the filesystem. On a
case-insensitive filesystem (Windows, default macOS) a case-only rename by the user is the same
file; on a case-sensitive one it reads as absent and therefore as drift.

**Retention:** nothing prunes `.mpa-backups/` (pruning is out of scope). If a user deletes a backup
folder by hand, FR-7 applies: the undo refuses before writing and names the missing copy.

## 5. Validation & safety

All restores are hash-checked before any write; the undo's own apply backs up the current state
(drifted edits included) and is itself undoable. Entries are validated field by field on read.

## 6. Testing strategy

Contract tests on a temp dir with the real `GuardedInstanceFs`, one per AC: build-then-undo,
install-then-undo, overwrite+delete exact bytes, drift refusal + force, dry-run writes nothing,
redo, tampered/missing before-copy, legacy folder, malformed entry, reserved paths, id collision,
`applying` entry recovery. CLI tests for exit codes and output. Desktop service tests for the two
new calls and the IPC guard.

## 7. Risks

- Hashing large jars adds time to install apply (one streamed read per written file).
- Atomic rename needs the temp file on the same volume: it is written in the target's own folder.
- Fault injection: interrupted applies (AC-10/AC-16) are tested by writing an `applying` entry and a
  partial file set directly, and by a target that cannot be written (a folder in the file's place),
  not by a test hook in production code.
- History grows without bound (out of scope; pruning is a later explicit action).
