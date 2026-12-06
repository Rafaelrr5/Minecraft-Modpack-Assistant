# ADR 0012 — The graphics-card preference is the one write outside the game instance

| | |
| --- | --- |
| **Status** | `accepted` |
| **Date** | 2026-12-05 |
| **Deciders** | Project owner + Claude |
| **Related** | Narrows the "every write goes through the guarded `InstanceFs`" rule of spec [`0027`](../../specs/0027-machine-fit-tuning/spec.md) FR-6, [ADR 0009](./0009-launcher-handoff-for-client-launch.md) ("the write itself goes through the one guarded `InstanceFs` seam") and the "change history + undo of every write" row of [ADR 0010](./0010-built-in-scope-pack-safety.md), for this one write only; spec [`0028`](../../specs/0028-change-history-undo/spec.md); [DOMAIN-KNOWLEDGE §11.3](../DOMAIN-KNOWLEDGE.md#113-per-program-graphics-preference-windows); Constitution P4 |

Accepted by the project owner's instruction to build spec 0027 as written (2026-12-05).

---

## Context

Until now every write the assistant makes lands inside a folder the user named — a game instance,
a launcher instance, an export target — and goes through the guarded `InstanceFs`: dry-run by
default, backup first, recorded in the pack's history so `mpa undo` restores it byte-for-byte (spec
`0028`). ADR 0009 states it for the launcher handoff and ADR 0010 lists "change history + one-step
undo of every write" as a built-in.

Spec `0027` FR-4 needs one more write. On laptops with a built-in and a separate graphics card,
Windows often starts the launcher's Java on the built-in card; the spec's own problem session showed
`OpenGL Renderer: Intel Iris Xe` with an RTX idle. The fix is Windows' per-program graphics
preference, a text value under `HKCU\Software\Microsoft\DirectX\UserGpuPreferences` named by the
Java program's full path ([DOMAIN-KNOWLEDGE §11.3](../DOMAIN-KNOWLEDGE.md#113-per-program-graphics-preference-windows)).
It is per user and per program, not part of any instance: `InstanceFs` cannot express it, and its
history folder lives inside one instance while the preference affects every pack that Java runs.

## Decision

**We will allow exactly one write outside a game instance: the per-user, per-program graphics
preference for the Java program the launcher uses. It goes through its own port
(`GpuPreferenceStore`), keeps the same safety contract as `InstanceFs` — preview by default, applied
only with explicit confirmation, the exact previous value recorded before the write in the
assistant's own change record (`gpu-routing.json` beside its settings file), read back after the
write, and undone exactly with `mpa tune --undo-gpu` (refusing when the value changed since, unless
forced) — and is never reported as working until a game log shows the separate card was used.**
Everything else spec `0027` changes (memory settings, mod config files) still goes through the
guarded `InstanceFs` and `mpa undo`.

Bounds of the exception: only keys under `HKCU\Software\` (the adapter refuses anything else), only
the value named by one Java program path, only `REG_SZ` text, and only the `GpuPreference` pair inside
it — any other pairs Windows stores in that value are kept as they were.

## Options considered

- **Option A — A separate port with its own record and undo (chosen).** Fixes the real cause the
  spec found, with the same preview/confirm/undo the user knows. Cost: a second change record outside
  the pack history; `mpa history` does not list it (`mpa tune --undo-gpu` does).
- **Option B — Route it through `InstanceFs` by storing a copy in the instance history.** One history
  list. Rejected: the preference is not an instance file; undoing a pack change would silently change
  a setting shared by every other pack using that Java, and a second pack's undo could fight the first.
- **Option C — Only tell the user where the Windows setting is.** No write outside the instance.
  Rejected as the whole answer because beginners do not find the page or the right `javaw.exe`, which
  is the problem the spec exists to solve; the instructions remain in the report for those who prefer
  to do it themselves.

## Consequences

- **Positive:** the most common laptop slowdown the spec found is fixed by one confirmed action and
  undone by one; the rest of the product keeps its single write path.
- **Negative / trade-offs:** two change records (pack history and graphics-preference record); the
  format of the value is not documented by Microsoft as an API, so it is checked against the value
  Windows itself writes and read back after every write. Windows only.
- **Follow-ups:** revisit if Microsoft documents or changes the format, if Linux/macOS routing is added
  (spec `0027` Q1), or if a future spec needs another write outside an instance — that needs its own
  ADR, this one does not stretch.

## Relationship to the constitution / vision

Serves [`VISION.md`](../VISION.md)'s "one step ahead" promise on the player's own hardware. P4: preview
by default, explicit confirmation, previous value recorded before writing, exact undo, refusal on
drift. P5: the format is cited and confirmed against the live value; success is judged by the game log,
not by the write.
