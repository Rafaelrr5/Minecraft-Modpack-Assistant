/**
 * The `crash-fixes` capability module (spec 0030): a `0010` diagnosis turned into numbered,
 * previewable fixes to the pack, and the chosen ones into one request (pack description, launch
 * settings and verified jars together). UI-agnostic; writes nothing — callers apply through the
 * `0029` gate and the guarded `InstanceFs`, so every fix is recorded and undoable (spec 0028).
 */
export * from './types.ts';
export * from './match.ts';
export * from './plan.ts';
export * from './request.ts';
export * from './render.ts';
