/**
 * The tuning plan (spec 0027 FR-5, FR-6) — pure: file contents in, a reviewable plan and the exact
 * guarded writes out. Nothing here touches the disk; the caller applies `fileChanges` through the
 * guarded `InstanceFs` (dry-run by default, backup + history + undo), and the graphics preference
 * through its own port (ADR 0012).
 *
 * Every edit is the smallest text change that sets one value (comments, order and line endings stay
 * as the mod wrote them), and every edited file is parsed back and compared with the expected
 * result before it can be written (Constitution P3).
 */
import { parse as parseToml } from 'smol-toml';
import type { FileChange } from '../ports/instance-fs.ts';
import { parseLaunchProfile, renderLaunchProfileJson } from '../build/launch-profile.ts';
import { LAUNCH_PROFILE_FILE } from '../build/types.ts';
import { parseInstanceCfg } from '../launchable/prism.ts';
import { PRISM_CONFIG_FILE } from '../launchable/types.ts';
import { TUNING_PROFILES, type TuningProfile, type TuningSetting } from './tuning-profiles.ts';
import { withHighPerformance, parseGpuPreference } from './gpu.ts';
import { modMatches } from './fit.ts';
import type {
  GpuRoutingChange,
  ModRef,
  SessionBaseline,
  TuningChange,
  TuningPlan,
  TuningSkip,
} from './types.ts';
import { SESSION_BASELINE_FILE } from './types.ts';

/** Where the game files live inside the folder the user named (spec 0027 FR-6). */
export interface InstanceLayout {
  /** `prism`: a Prism Launcher instance (`instance.cfg` + `minecraft/`); else a plain game folder. */
  readonly kind: 'prism' | 'game-folder';
  /** Prefix of the game folder relative to the named folder: `''`, `minecraft/` or `.minecraft/`. */
  readonly gameRoot: string;
}

/** Every file the planner may read, relative to the named folder. */
export function tuningFilesToRead(layout: InstanceLayout, profiles: readonly TuningProfile[] = TUNING_PROFILES): string[] {
  const files = profiles.map((p) => `${layout.gameRoot}${p.file}`);
  files.push(layout.kind === 'prism' ? PRISM_CONFIG_FILE : `${layout.gameRoot}${LAUNCH_PROFILE_FILE}`);
  return files;
}

export interface MemoryTarget {
  readonly suggestedXmxMb: number;
  readonly budgetMb: number;
}

export interface GpuTarget {
  readonly appPath: string;
  readonly location: string;
  /** Current stored text; `null` when absent. */
  readonly current: string | null;
}

export interface TuningInput {
  readonly layout: InstanceLayout;
  /** Contents of the files from {@link tuningFilesToRead}; `null` = file absent. */
  readonly files: Readonly<Record<string, string | null>>;
  readonly cpuThreads: number;
  readonly memory?: MemoryTarget;
  /** The graphics-preference part, or why it cannot be planned. */
  readonly gpu?: GpuTarget | { readonly skip: string };
  /** The baseline to store with the change so the next session can be compared (FR-7). */
  readonly baseline?: SessionBaseline;
  readonly profiles?: readonly TuningProfile[];
  /** The pack's mods, when known: a profile whose mod is not in the pack and wrote no settings file is not mentioned. */
  readonly mods?: readonly ModRef[];
}

// --- value access -----------------------------------------------------------------------------

function valueAt(root: unknown, key: readonly string[]): unknown {
  let node: unknown = root;
  for (const part of key) {
    // Keys come from the profile data, never from a file or the user; own properties only.
    if (typeof node !== 'object' || node === null || Array.isArray(node) || !Object.hasOwn(node, part)) return undefined;
    node = (node as Record<string, unknown>)[part];
  }
  return node;
}

function withValue(root: unknown, key: readonly string[], value: unknown): unknown {
  if (key.some((part) => part === '__proto__' || part === 'constructor' || part === 'prototype')) return root;
  const clone = structuredClone(root) as Record<string, unknown>;
  let node = clone;
  for (const part of key.slice(0, -1)) node = node[part] as Record<string, unknown>;
  const last = key[key.length - 1];
  if (last !== undefined) node[last] = value;
  return clone;
}

function sameJson(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/** What the rule asks for, or `undefined` when the current value is already fine. */
function target(setting: TuningSetting, current: unknown, cpuThreads: number): boolean | number | undefined {
  const rule = setting.rule;
  if (rule.kind === 'set-boolean') return current === rule.value ? undefined : rule.value;
  const max = rule.kind === 'at-most' ? rule.max : Math.max(rule.min, Math.ceil(cpuThreads * rule.share));
  return typeof current === 'number' && current > max ? max : undefined;
}

function expectedType(setting: TuningSetting): 'boolean' | 'number' {
  return setting.rule.kind === 'set-boolean' ? 'boolean' : 'number';
}

// --- text editors ---------------------------------------------------------------------------

const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Replace one JSON scalar by its key name, only when that key name occurs exactly once. */
function editJson(text: string, key: readonly string[], value: boolean | number): string | undefined {
  const name = key[key.length - 1] ?? '';
  const re = new RegExp(`("${escapeRe(name)}"\\s*:\\s*)(true|false|-?\\d+(?:\\.\\d+)?)`, 'g');
  const found = [...text.matchAll(re)];
  if (found.length !== 1) return undefined;
  return text.replace(re, (_m, head: string) => `${head}${String(value)}`);
}

/** Replace one integer inside its TOML table (`[a.b.c]`), keeping comments and indentation. */
function editToml(text: string, key: readonly string[], value: number): string | undefined {
  const table = key.slice(0, -1).join('.');
  const name = key[key.length - 1] ?? '';
  const lines = text.split('\n');
  const header = new RegExp(`^\\s*\\[${escapeRe(table)}\\]\\s*\\r?$`);
  const start = lines.findIndex((l) => header.test(l));
  if (start < 0) return undefined;
  const assign = new RegExp(`^(\\s*${escapeRe(name)}\\s*=\\s*)(-?\\d+)(\\s*(?:#.*)?\\r?)$`);
  for (let i = start + 1; i < lines.length; i += 1) {
    const line = lines[i] ?? '';
    if (/^\s*\[/.test(line)) break;
    const m = assign.exec(line);
    if (m !== null) {
      lines[i] = `${m[1] ?? ''}${value}${m[3] ?? ''}`;
      return lines.join('\n');
    }
  }
  return undefined;
}

function parseFile(format: 'json' | 'toml', text: string): unknown {
  return format === 'json' ? JSON.parse(text) : parseToml(text);
}

/** Replace `key=value` lines in an INI file; `undefined` when a key is not there exactly once. */
function editIni(text: string, updates: Readonly<Record<string, string>>): string | undefined {
  const lines = text.split('\n');
  for (const [key, value] of Object.entries(updates)) {
    const re = new RegExp(`^(${escapeRe(key)}=)([^\\r]*)(\\r?)$`);
    const hits = lines.map((l, i) => (re.test(l) ? i : -1)).filter((i) => i >= 0);
    if (hits.length !== 1) return undefined;
    const i = hits[0] ?? 0;
    lines[i] = (lines[i] ?? '').replace(re, `$1${value}$3`);
  }
  return lines.join('\n');
}

// --- planner --------------------------------------------------------------------------------

function planProfile(
  profile: TuningProfile,
  relPath: string,
  text: string | null,
  cpuThreads: number,
  changes: TuningChange[],
  skipped: TuningSkip[],
): FileChange | undefined {
  if (text === null) {
    skipped.push({ file: relPath, why: `${profile.mod} has not written this file (the mod is not installed, or the game has not been started with it yet).` });
    return undefined;
  }
  let parsed: unknown;
  try {
    parsed = parseFile(profile.format, text);
  } catch {
    skipped.push({ file: relPath, why: `${profile.mod}'s file could not be read, so it is left as it is.` });
    return undefined;
  }
  let edited = text;
  let expected = parsed;
  let touched = false;
  for (const setting of profile.settings) {
    const name = setting.key.join('.');
    const current = valueAt(parsed, setting.key);
    if (typeof current !== expectedType(setting)) {
      skipped.push({
        file: relPath,
        setting: name,
        why: `Not applicable: this ${profile.mod} version does not have this setting (checked on ${profile.verifiedIn}).`,
      });
      continue;
    }
    const want = target(setting, current, cpuThreads);
    if (want === undefined) {
      skipped.push({ file: relPath, setting: name, why: `Already fine (${String(current)}).` });
      continue;
    }
    const next =
      profile.format === 'json'
        ? editJson(edited, setting.key, want)
        : typeof want === 'number'
          ? editToml(edited, setting.key, want)
          : undefined;
    if (next === undefined) {
      skipped.push({ file: relPath, setting: name, why: 'The setting could not be changed without touching other lines, so it is left as it is.' });
      continue;
    }
    edited = next;
    expected = withValue(expected, setting.key, want);
    touched = true;
    changes.push({
      file: relPath,
      setting: name,
      label: setting.label,
      before: String(current),
      after: String(want),
      reason: setting.reason,
      source: setting.source,
    });
  }
  if (!touched) return undefined;
  // P3: the edited file must parse and equal the original with exactly these values changed.
  let reparsed: unknown;
  try {
    reparsed = parseFile(profile.format, edited);
  } catch {
    reparsed = undefined;
  }
  if (reparsed === undefined || !sameJson(reparsed, expected)) {
    for (let i = changes.length - 1; i >= 0; i -= 1) if (changes[i]?.file === relPath) changes.splice(i, 1);
    skipped.push({ file: relPath, why: 'The edited file did not read back as expected, so nothing in it will be changed.' });
    return undefined;
  }
  return { kind: 'write', relPath, contents: edited };
}

const MEMORY_REASON =
  'Java memory above what this PC can give pushes the rest of the computer onto the disk, which is slower than having less memory.';
const MEMORY_SOURCE = 'DOMAIN-KNOWLEDGE §9, §11.1';

function planMemory(input: TuningInput, changes: TuningChange[], skipped: TuningSkip[]): FileChange | undefined {
  const memory = input.memory;
  if (memory === undefined) return undefined;
  if (input.layout.kind === 'prism') {
    const text = input.files[PRISM_CONFIG_FILE] ?? null;
    if (text === null) return undefined;
    const cfg = parseInstanceCfg(text);
    if (cfg.OverrideMemory !== 'true') {
      skipped.push({ file: PRISM_CONFIG_FILE, setting: 'MaxMemAlloc', why: 'This instance uses Prism Launcher\'s global memory setting, which the assistant does not change.' });
      return undefined;
    }
    const max = Number(cfg.MaxMemAlloc);
    if (!Number.isFinite(max) || max <= memory.budgetMb) return undefined;
    const updates: Record<string, string> = { MaxMemAlloc: String(memory.suggestedXmxMb) };
    const min = Number(cfg.MinMemAlloc);
    // Prism checks the larger of the two against free memory, so the minimum may not exceed the new maximum.
    if (Number.isFinite(min) && min > memory.suggestedXmxMb) updates.MinMemAlloc = String(Math.min(512, memory.suggestedXmxMb));
    const edited = editIni(text, updates);
    if (edited === undefined) {
      skipped.push({ file: PRISM_CONFIG_FILE, setting: 'MaxMemAlloc', why: 'The memory line could not be changed on its own, so it is left as it is.' });
      return undefined;
    }
    const back = parseInstanceCfg(edited);
    if (back.MaxMemAlloc !== String(memory.suggestedXmxMb)) return undefined;
    changes.push({
      file: PRISM_CONFIG_FILE,
      setting: 'MaxMemAlloc',
      label: 'Game memory (MB)',
      before: String(max),
      after: String(memory.suggestedXmxMb),
      reason: MEMORY_REASON,
      source: MEMORY_SOURCE,
    });
    if (updates.MinMemAlloc !== undefined) {
      changes.push({
        file: PRISM_CONFIG_FILE,
        setting: 'MinMemAlloc',
        label: 'Starting memory (MB)',
        before: String(min),
        after: updates.MinMemAlloc,
        reason: 'The starting memory may not be larger than the maximum.',
        source: MEMORY_SOURCE,
      });
    }
    return { kind: 'write', relPath: PRISM_CONFIG_FILE, contents: edited };
  }
  const rel = `${input.layout.gameRoot}${LAUNCH_PROFILE_FILE}`;
  const text = input.files[rel] ?? null;
  if (text === null) return undefined;
  let profile;
  try {
    profile = parseLaunchProfile(text);
  } catch {
    skipped.push({ file: rel, setting: 'memory.xmxMb', why: 'The launch profile could not be read, so it is left as it is.' });
    return undefined;
  }
  if (profile.memory.xmxMb <= memory.budgetMb) return undefined;
  const xmx = memory.suggestedXmxMb;
  const next = {
    ...profile,
    memory: {
      ...profile.memory,
      xmxMb: xmx,
      jvmArgs: profile.memory.jvmArgs.map((a) => (/^-Xmx/i.test(a) ? `-Xmx${xmx}m` : a)),
      rationale: `${profile.memory.rationale} Capped to ${xmx} MB, what this PC can give (spec 0027).`,
    },
  };
  const contents = renderLaunchProfileJson(next);
  if (parseLaunchProfile(contents).memory.xmxMb !== xmx) return undefined;
  changes.push({
    file: rel,
    setting: 'memory.xmxMb',
    label: 'Game memory (MB)',
    before: String(profile.memory.xmxMb),
    after: String(xmx),
    reason: MEMORY_REASON,
    source: MEMORY_SOURCE,
  });
  return { kind: 'write', relPath: rel, contents };
}

/** Build the tuning plan (spec 0027 FR-5/FR-6). Pure; writes nothing. */
export function planTuning(input: TuningInput): TuningPlan {
  const changes: TuningChange[] = [];
  const skipped: TuningSkip[] = [];
  const fileChanges: FileChange[] = [];

  const memoryChange = planMemory(input, changes, skipped);
  if (memoryChange) fileChanges.push(memoryChange);

  for (const profile of input.profiles ?? TUNING_PROFILES) {
    const rel = `${input.layout.gameRoot}${profile.file}`;
    // No config file and the mod is not in the pack: nothing to say. A file that exists is tuned even
    // when the mod list misses it (a jar dropped in by hand still wrote its settings).
    const absent = (input.files[rel] ?? null) === null;
    if (absent && input.mods !== undefined && !input.mods.some((m) => modMatches(profile, m) !== undefined)) continue;
    const change = planProfile(profile, rel, input.files[rel] ?? null, input.cpuThreads, changes, skipped);
    if (change) fileChanges.push(change);
  }

  // The baseline rides with the change (and is undone with it), so the next session has something
  // to be compared with (FR-7). It is only written when something else is.
  if (fileChanges.length > 0 && input.baseline !== undefined) {
    fileChanges.push({ kind: 'write', relPath: SESSION_BASELINE_FILE, contents: `${JSON.stringify(input.baseline, null, 2)}\n` });
  }

  let gpu: GpuRoutingChange | undefined;
  let gpuSkip: string | undefined;
  if (input.gpu !== undefined) {
    if ('skip' in input.gpu) gpuSkip = input.gpu.skip;
    else if (parseGpuPreference(input.gpu.current).setting === 'high-performance') {
      gpuSkip = 'Java is already set to use the separate graphics card.';
    } else {
      gpu = {
        appPath: input.gpu.appPath,
        location: input.gpu.location,
        before: input.gpu.current,
        after: withHighPerformance(input.gpu.current),
        reason: 'Laptops with two graphics cards often start Java on the built-in one; this asks Windows to use the separate, faster card for it.',
      };
    }
  }

  return {
    changes,
    skipped,
    fileChanges,
    ...(gpu ? { gpu } : {}),
    ...(gpuSkip !== undefined ? { gpuSkip } : {}),
  };
}
