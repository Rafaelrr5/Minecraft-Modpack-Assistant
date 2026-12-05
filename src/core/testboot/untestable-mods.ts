/**
 * Mods that cannot be test-booted without a window (spec 0029 FR-15) — **data, not code**: adding or
 * removing an entry changes which mods are left out, with no other change (AC-6). Every entry cites
 * its evidence in DOMAIN-KNOWLEDGE §10.
 *
 * Mods that *require* one of these are not listed: the gate learns them from the boot itself (the
 * loader names the missing dependency) and leaves them out too, citing that log line.
 */
export interface UntestableModEntry {
  /** Stable id for the entry (the loader mod id). */
  readonly id: string;
  /** Display name for messages. */
  readonly name: string;
  /** Modrinth slugs that are this mod (matches the pack state). */
  readonly slugs: readonly string[];
  /** Lower-case jar file-name prefixes that are this mod (matches jars the user added by hand). */
  readonly fileNamePrefixes: readonly string[];
  /** Plain-language reason shown to the user. */
  readonly reason: string;
  /** Where the fact is recorded. */
  readonly evidence: string;
}

export const UNTESTABLE_MODS: readonly UntestableModEntry[] = [
  {
    id: 'sodium',
    name: 'Sodium',
    slugs: ['sodium'],
    fileNamePrefixes: ['sodium-fabric-', 'sodium-'],
    reason: "can't run without a window (it replaces the game's renderer)",
    evidence: 'DOMAIN-KNOWLEDGE §10 (Sodium 0.8.13 on Fabric 1.21.1, spike 2026-12-04)',
  },
];
