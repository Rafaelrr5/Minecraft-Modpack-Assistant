/**
 * Pure test-boot rules (spec 0029): what triggers a boot (FR-2), which jars are left out (FR-15),
 * what a pass does not prove (FR-18), the default time limit (FR-9) and how a boot is read (FR-7,
 * FR-13). No I/O.
 */
import type { PackState } from '../domain/index.ts';
import type { FileChange } from '../ports/index.ts';
import type { ExcludedMod } from './types.ts';
import { UNTESTABLE_MODS, type UntestableModEntry } from './untestable-mods.ts';

const norm = (p: string): string => p.replace(/\\/g, '/').replace(/^\.\//, '');
const lower = (p: string): string => norm(p).toLowerCase();

/** Game-folder paths whose change alters what the game loads or how it starts (FR-2). */
const TRIGGER_DIRS = ['config/', 'defaultconfigs/', 'kubejs/', 'resourcepacks/', 'datapacks/'];
const TRIGGER_FILES = ['options.txt', 'mpa-launch.json', 'instance.cfg', 'mmc-pack.json', 'pack.toml'];
/** Quest files change text the game shows, not whether it starts (FR-2 "quest text only"). */
const QUEST_DIR = 'config/ftbquests/';

/** True for a mod jar: `mods/<name>.jar`. */
export function isModJar(relPath: string): boolean {
  return /^mods\/[^/]+\.jar$/i.test(norm(relPath));
}

/** Does this change alter what the game loads or how it starts? (FR-2) */
export function isTriggerPath(relPath: string): boolean {
  const p = lower(relPath);
  if (isModJar(p)) return true;
  if (p.startsWith(QUEST_DIR)) return false;
  if (TRIGGER_FILES.includes(p)) return true;
  return TRIGGER_DIRS.some((d) => p.startsWith(d));
}

/** Does the request need a test boot? A request with no trigger path does not (FR-2, AC-12). */
export function needsTestBoot(changes: readonly FileChange[]): boolean {
  return changes.some((c) => isTriggerPath(c.relPath));
}

/** The jars in the game folder after the request: today's jars, plus written, minus deleted (FR-3). */
export function jarsAfter(currentFiles: readonly string[], changes: readonly FileChange[]): string[] {
  const jars = new Map<string, string>();
  for (const f of currentFiles) if (isModJar(f)) jars.set(lower(f), norm(f));
  for (const c of changes) {
    if (!isModJar(c.relPath)) continue;
    if (c.kind === 'delete') jars.delete(lower(c.relPath));
    else if (c.kind === 'write' || c.kind === 'write-bytes' || c.kind === 'copy') jars.set(lower(c.relPath), norm(c.relPath));
  }
  return [...jars.values()].sort();
}

/** Jars the request adds or replaces. */
export function changedJars(changes: readonly FileChange[]): string[] {
  return changes
    .filter((c) => isModJar(c.relPath) && c.kind !== 'delete' && c.kind !== 'remove-dir')
    .map((c) => norm(c.relPath));
}

function matchEntry(
  jar: string,
  state: PackState | undefined,
  entries: readonly UntestableModEntry[],
): UntestableModEntry | undefined {
  const file = jar.slice(jar.lastIndexOf('/') + 1).toLowerCase();
  const slug = state?.mods.find((m) => m.fileName.toLowerCase() === file)?.slug.toLowerCase();
  return entries.find(
    (e) =>
      (slug !== undefined && e.slugs.includes(slug)) ||
      e.fileNamePrefixes.some((prefix) => file.startsWith(prefix)),
  );
}

/** Display name for a jar: the pack state's mod name, else the file name. */
export function jarName(jar: string, state?: PackState): string {
  const file = jar.slice(jar.lastIndexOf('/') + 1);
  return state?.mods.find((m) => m.fileName.toLowerCase() === file.toLowerCase())?.name ?? file;
}

/** Jars that must be left out because they cannot run without a window (FR-15, data-driven). */
export function findExclusions(
  jars: readonly string[],
  state?: PackState,
  entries: readonly UntestableModEntry[] = UNTESTABLE_MODS,
): ExcludedMod[] {
  const out: ExcludedMod[] = [];
  for (const jar of jars) {
    const entry = matchEntry(jar, state, entries);
    if (entry) out.push({ relPath: jar, name: entry.name, reason: entry.reason, evidence: entry.evidence });
  }
  return out;
}

/** The loader mod ids of the excluded jars, so a boot that names one as missing can be traced. */
export function excludedIds(
  excluded: readonly ExcludedMod[],
  state?: PackState,
  entries: readonly UntestableModEntry[] = UNTESTABLE_MODS,
): Set<string> {
  const ids = new Set<string>();
  for (const e of excluded) {
    const entry = matchEntry(e.relPath, state, entries);
    if (entry) ids.add(entry.id);
    const file = e.relPath.slice(e.relPath.lastIndexOf('/') + 1).toLowerCase();
    const mod = state?.mods.find((m) => m.fileName.toLowerCase() === file);
    if (mod) ids.add(mod.slug.toLowerCase());
  }
  return ids;
}

/** A Fabric "requires … mod 'X' (x), which is missing" line: who requires what. */
export interface MissingRequirement {
  readonly requirerName: string;
  readonly requirerId: string;
  readonly missingId: string;
  readonly line: string;
}

/** Parse every Fabric missing-dependency line in a log. */
export function parseMissingRequirements(log: string): MissingRequirement[] {
  const out: MissingRequirement[] = [];
  const re = /Mod '([^']+)' \(([\w.-]+)\)[^\n]*?requires[^\n]*?mod '[^']*' \(([\w.-]+)\), which is missing/g;
  for (const m of log.matchAll(re)) {
    out.push({ requirerName: m[1]!, requirerId: m[2]!.toLowerCase(), missingId: m[3]!.toLowerCase(), line: m[0].trim() });
  }
  return out;
}

/** Find the jar for a loader mod id: pack-state slug match, then a file-name prefix match. */
export function jarForModId(modId: string, jars: readonly string[], state?: PackState): string | undefined {
  const id = modId.toLowerCase();
  const bySlug = state?.mods.find((m) => m.slug.toLowerCase() === id);
  if (bySlug) {
    const hit = jars.find((j) => j.toLowerCase().endsWith(`/${bySlug.fileName.toLowerCase()}`));
    if (hit) return hit;
  }
  return jars.find((j) => {
    const file = j.slice(j.lastIndexOf('/') + 1).toLowerCase();
    return file.startsWith(`${id}-`) || file.startsWith(`${id}_`) || file === `${id}.jar`;
  });
}

/** What a pass cannot vouch for, given what the request touched (FR-18). */
export function notCheckedFor(changes: readonly FileChange[]): string[] {
  const notes: string[] = [];
  if (changes.some((c) => lower(c.relPath).startsWith('kubejs/'))) {
    notes.push('Script errors (KubeJS) were not checked: scripts can fail without stopping the world from loading.');
  }
  if (changes.some((c) => lower(c.relPath).startsWith(QUEST_DIR))) {
    notes.push('Quest errors were not checked: quests can fail without stopping the world from loading.');
  }
  return notes;
}

/**
 * Default boot time limit (FR-9): at least 5 minutes, about five times a warm boot.
 * shortcut: linear in jar count from a single 2-mod measurement (60–66 s); re-fit once a 100+ mod
 * pack is measured (spec 0029 Q7).
 */
export function defaultTimeLimitSec(jarCount: number): number {
  return Math.max(300, Math.round(5 * (60 + 1.5 * jarCount)));
}

/** Log lines that end a boot early as failed (FR-9); DOMAIN-KNOWLEDGE §10. */
export const FATAL_PATTERNS: readonly string[] = [
  'Incompatible mods? found!',
  'A mod crashed on startup!',
  '---- Minecraft Crash Report ----',
];

/** Does a log show crash signs worth diagnosing (FR-16)? */
export function hasCrashSigns(log: string, crashReport?: string): boolean {
  if (crashReport && crashReport.trim() !== '') return true;
  return /Exception|Error:|crashed|Incompatible mods|which is missing|wrong version is present/i.test(log);
}
