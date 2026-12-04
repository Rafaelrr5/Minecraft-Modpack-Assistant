/**
 * The `history` capability (spec 0028) — every change the assistant makes to an instance is a
 * recorded entry that can be listed and undone exactly. UI-agnostic core: it reads the history the
 * guarded `InstanceFs` writes and plans undo as an ordinary `ChangePlan` applied through the same
 * seam (Constitution P2/P4).
 */
export * from './types.ts';
export * from './entry.ts';
export * from './history.ts';
export * from './undo.ts';
export * from './render.ts';
