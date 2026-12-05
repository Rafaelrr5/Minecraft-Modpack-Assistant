/**
 * Wrong-Minecraft-version detector (DOMAIN-KNOWLEDGE §6.2, §10; spec 0029 FR-16). Fabric names the
 * mod and both versions when a mod was built for another Minecraft version:
 *
 *   Mod 'Fabric API' (fabric-api) 0.92.13+1.20.1 requires any version between 1.20 (inclusive) and
 *   1.20.2- (exclusive) of 'Minecraft' (minecraft), but only the wrong version is present: 1.21.1!
 *
 * Without this, the loader's "Incompatible mods found!" screen read as a missing dependency.
 * The line is definitive → `certain`.
 */
import type { CrashDetector, DiagnosisFinding } from '../types.ts';
import { remediationFor } from '../remediation.ts';

/** One Fabric wrong-Minecraft-version line, parsed. */
export interface WrongGameVersion {
  readonly name: string;
  readonly modId: string;
  readonly modVersion: string;
  /** What the mod accepts, in plain words (e.g. "1.20 up to 1.20.2"). */
  readonly wants: string;
  readonly present: string;
  readonly line: number;
  readonly text: string;
}

const LINE =
  /Mod '([^']+)' \(([\w.-]+)\) (\S+) requires (.+?) of '?Minecraft'? \(minecraft\), but only the wrong version is present: ([\w.+-]+?)!?$/i;

/** Turn Fabric's range wording into plain words. */
export function plainRange(text: string): string {
  const between = /between ([\w.+-]+?)-? \(inclusive\) and ([\w.+-]+?)-? \(exclusive\)/i.exec(text);
  if (between) return `${between[1]} up to (not including) ${between[2]}`;
  return text
    .replace(/^any version of /i, '')
    .replace(/^version /i, '')
    .replace(/ or later/i, ' or later')
    .trim();
}

export function parseWrongGameVersions(lines: readonly string[]): WrongGameVersion[] {
  const out: WrongGameVersion[] = [];
  lines.forEach((raw, i) => {
    const text = raw.trim().replace(/^[-\s]+/, '');
    const m = LINE.exec(text);
    if (!m) return;
    out.push({
      name: m[1]!,
      modId: m[2]!,
      modVersion: m[3]!,
      wants: plainRange(m[4]!),
      present: m[5]!,
      line: i + 1,
      text: raw.trim(),
    });
  });
  return out;
}

export const detectWrongGameVersion: CrashDetector = (log, ctx): readonly DiagnosisFinding[] =>
  parseWrongGameVersions(log.lines).map((w) => ({
    category: 'wrong-game-version',
    certainty: 'certain',
    mods: [w.modId],
    explanation: `${w.name} ${w.modVersion} is built for Minecraft ${w.wants}, but this pack is Minecraft ${w.present}.`,
    evidence: [{ line: w.line, text: w.text }],
    remediation: remediationFor('wrong-game-version', ctx, { mods: [w.name], present: w.present, wants: w.wants }),
  }));
