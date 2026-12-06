/**
 * Read the facts a fix needs out of a `0010` finding (spec 0030): which mod in the pack it names,
 * which side the game folder ran as, which Java a class needed. Pure; exact matches only — removing
 * the wrong mod is worse than saying "can't fix" (Constitution P5).
 */
import type { DiagnosisFinding } from '../crash-diagnosis/types.ts';
import { parseWrongGameVersions } from '../crash-diagnosis/detectors/wrong-game-version.ts';
import { javaFromClassfile } from '../crash-diagnosis/detectors/wrong-java.ts';
import type { PackState, PackStateMod } from '../domain/index.ts';

/** Lower-case, letters and digits only: `Fabric API`, `fabric-api` and `fabric_api` are one key. */
export function normaliseModKey(text: string): string {
  return text.toLowerCase().replace(/[^a-z0-9]/g, '');
}

/** The names a finding gives for its mod: the ids it carries plus, for Fabric's version line, the display name. */
export function findingModNames(finding: DiagnosisFinding): string[] {
  const names = [...finding.mods];
  if (finding.category === 'wrong-game-version') {
    for (const parsed of parseWrongGameVersions(finding.evidence.map((e) => e.text))) {
      names.push(parsed.modId, parsed.name);
    }
  }
  return [...new Set(names.filter((n) => n.trim() !== ''))];
}

/** The pack mod a name refers to: exact (normalised) slug, then exact name; `undefined` otherwise. */
export function findPackMod(state: PackState, names: readonly string[]): PackStateMod | undefined {
  const keys = names.map(normaliseModKey).filter((k) => k !== '');
  return (
    state.mods.find((m) => keys.includes(normaliseModKey(m.slug))) ??
    state.mods.find((m) => keys.includes(normaliseModKey(m.name)))
  );
}

/** For `wrong-game-version`: the version Fabric printed for the mod, when present. */
export function wrongVersionFacts(finding: DiagnosisFinding): { readonly modVersion?: string; readonly wants?: string } {
  const parsed = parseWrongGameVersions(finding.evidence.map((e) => e.text))[0];
  return parsed ? { modVersion: parsed.modVersion, wants: parsed.wants } : {};
}

/**
 * Which side the game folder ran as, from an `invalid-side` finding's evidence: an explicit
 * `environment type SERVER|CLIENT`, or a missing `net/minecraft/client` class (only a server lacks
 * it). `null` when the evidence does not say.
 */
export function ranAsSide(finding: DiagnosisFinding): 'client' | 'server' | null {
  for (const { text } of finding.evidence) {
    const explicit = /environment type (SERVER|CLIENT)/i.exec(text)?.[1];
    if (explicit) return explicit.toUpperCase() === 'SERVER' ? 'server' : 'client';
    if (/NoClassDefFoundError:?\s*net[/.]minecraft[/.]client[/.]/i.test(text)) return 'server';
  }
  return null;
}

/** For `wrong-java`: the Java major the class file needed, when the evidence carries it. */
export function neededJavaFromEvidence(finding: DiagnosisFinding): number | undefined {
  for (const { text } of finding.evidence) {
    const major = /class file version (\d+)\.\d+/.exec(text)?.[1];
    if (major) return javaFromClassfile(Number(major));
  }
  return undefined;
}
