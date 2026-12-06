/**
 * Graphics-card facts (spec 0027 FR-1, FR-4) — pure rules, no I/O.
 *
 * - {@link classifyGpu}: integrated vs dedicated from the PCI vendor and the adapter name
 *   (DOMAIN-KNOWLEDGE §11.2). A name the rules do not recognise is `unknown`, not guessed.
 * - {@link parseGpuPreference} / {@link withHighPerformance}: the Windows per-program preference
 *   text, e.g. `AppStatus=4096;GpuPreference=2;` (§11.3). Other pairs are kept exactly.
 * - {@link rendererUse}: which adapter a game log's renderer line names.
 */
import type { GpuInfo, GpuKind } from '../ports/machine.ts';
import type { GpuPreferenceSetting, GpuRoutingState, RendererUse } from './types.ts';

/** PCI vendor ids (DOMAIN-KNOWLEDGE §11.2 [S38]). */
const VENDOR_IDS: Readonly<Record<string, GpuInfo['vendor']>> = {
  '10de': 'nvidia',
  '1002': 'amd',
  '8086': 'intel',
};

/** The vendor from a PCI device id such as `PCI\VEN_10DE&DEV_25E2…`, else from the name. */
export function gpuVendor(name: string, pnpDeviceId?: string): GpuInfo['vendor'] {
  const id = /ven_([0-9a-f]{4})/i.exec(pnpDeviceId ?? '')?.[1]?.toLowerCase();
  if (id !== undefined && VENDOR_IDS[id] !== undefined) return VENDOR_IDS[id];
  if (/nvidia|geforce|quadro/i.test(name)) return 'nvidia';
  if (/\bamd\b|radeon/i.test(name)) return 'amd';
  if (/intel/i.test(name)) return 'intel';
  return 'other';
}

/**
 * Integrated or dedicated (DOMAIN-KNOWLEDGE §11.2): NVIDIA GeForce/RTX/Quadro cards are dedicated;
 * Intel graphics are integrated except numbered Arc cards (A/B series); AMD Radeon cards with an RX,
 * Pro or R5/R7/R9 model are dedicated and the bare "Radeon(TM) Graphics"/"Vega N Graphics" of a
 * processor is integrated. Anything else is `unknown`.
 */
export function classifyGpu(name: string, vendor: GpuInfo['vendor']): GpuKind {
  const n = name.replace(/\((?:R|TM)\)/gi, '');
  if (vendor === 'nvidia') return 'dedicated';
  if (vendor === 'intel') return /\barc\s+[ab]\d{3}/i.test(n) ? 'dedicated' : 'integrated';
  if (vendor === 'amd') {
    if (/radeon\s+graphics|radeon\s+r[57]\s+graphics|vega\s*\d+\s+graphics|radeon\s+\d{3}m\b/i.test(n)) return 'integrated';
    if (/\brx\s*\d|\bpro\s+\w*\d|\br[579]\s+\d{3}/i.test(n)) return 'dedicated';
    return 'unknown';
  }
  return 'unknown';
}

/** True when the machine has both an integrated and a dedicated adapter. */
export function isHybrid(gpus: readonly GpuInfo[] | 'unknown'): boolean {
  if (gpus === 'unknown') return false;
  return gpus.some((g) => g.kind === 'integrated') && gpus.some((g) => g.kind === 'dedicated');
}

function normalise(text: string): string {
  return text
    .replace(/\((?:R|TM)\)/gi, '')
    .replace(/[^a-z0-9]+/gi, ' ')
    .trim()
    .toLowerCase();
}

/**
 * Which adapter a log's renderer string names (e.g. `NVIDIA GeForce RTX 3050 Laptop GPU/PCIe/SSE2`).
 * Matched against the machine's adapters by name; without a match, classified from the text alone.
 */
export function rendererUse(renderer: string, gpus: readonly GpuInfo[] | 'unknown'): RendererUse {
  const r = normalise(renderer);
  if (gpus !== 'unknown') {
    const match = gpus.find((g) => {
      const name = normalise(g.name);
      return name.length > 0 && r.includes(name);
    });
    if (match !== undefined) return { renderer, kind: match.kind, gpu: match };
  }
  return { renderer, kind: classifyGpu(renderer, gpuVendor(renderer)) };
}

/** The parsed preference text: its pairs in order, and what `GpuPreference` asks for. */
export interface ParsedGpuPreference {
  readonly pairs: readonly (readonly [string, string])[];
  readonly setting: GpuPreferenceSetting;
}

/**
 * Parse `key=value;key=value;`. `GpuPreference=2` is high performance and `=1` power saving
 * (§11.3 [S37]); any other number is `other`. Text that does not split cleanly into pairs, or a
 * non-numeric `GpuPreference`, is `malformed`.
 */
export function parseGpuPreference(data: string | null): ParsedGpuPreference {
  if (data === null) return { pairs: [], setting: 'unset' };
  const pairs: (readonly [string, string])[] = [];
  let malformed = false;
  for (const token of data.split(';')) {
    const t = token.trim();
    if (t.length === 0) continue;
    const eq = t.indexOf('=');
    if (eq <= 0) {
      malformed = true;
      continue;
    }
    pairs.push([t.slice(0, eq).trim(), t.slice(eq + 1).trim()]);
  }
  const pref = pairs.filter(([k]) => k === 'GpuPreference');
  if (malformed || pref.length > 1) return { pairs, setting: 'malformed' };
  if (pref.length === 0) return { pairs, setting: 'unset' };
  const value = pref[0]?.[1] ?? '';
  if (!/^\d+$/.test(value)) return { pairs, setting: 'malformed' };
  return { pairs, setting: value === '2' ? 'high-performance' : value === '1' ? 'power-saving' : 'other' };
}

/**
 * The preference text that asks for the high-performance card, keeping every other well-formed
 * pair as it was (Windows stores more than one setting in the same value, e.g. `AppStatus`).
 */
export function withHighPerformance(data: string | null): string {
  const kept = parseGpuPreference(data).pairs.filter(([k]) => k !== 'GpuPreference');
  return [...kept, ['GpuPreference', '2'] as const].map(([k, v]) => `${k}=${v};`).join('');
}

/** A Java program path the preference can be set for: absolute, ending in java(w).exe. */
export function isJavaProgramPath(appPath: string): boolean {
  return /^[a-z]:[\\/]/i.test(appPath) && /[\\/]javaw?\.exe$/i.test(appPath);
}

/**
 * Windows names the preference by the program's full path with `\` separators (§11.3 [S37]);
 * launchers may store the path with `/` (Prism's `JavaPath`), so it is normalised first.
 */
export function windowsProgramPath(appPath: string): string {
  return appPath.replace(/\//g, '\\');
}

export interface RoutingInput {
  readonly supported: boolean;
  readonly gpus: readonly GpuInfo[] | 'unknown';
  readonly appPath?: string;
  /** The stored preference text, `null` when absent; `undefined` when it was not read. */
  readonly preferenceData?: string | null;
  readonly location?: string;
  readonly lastUse?: RendererUse;
}

/** Put the routing facts together into one honest state (spec 0027 FR-4, amended). */
export function routingState(input: RoutingInput): GpuRoutingState {
  const hybrid = isHybrid(input.gpus);
  const base = {
    supported: input.supported,
    hybrid,
    ...(input.appPath !== undefined ? { appPath: input.appPath } : {}),
    ...(input.location !== undefined ? { location: input.location } : {}),
    ...(input.lastUse !== undefined ? { lastUse: input.lastUse } : {}),
  };
  const used = input.lastUse
    ? ` The last game session used ${input.lastUse.renderer} (${input.lastUse.kind}).`
    : ' No game log shows which card was used yet.';

  if (!input.supported) {
    return { ...base, status: 'unknown', message: 'Choosing the graphics card per program is not supported on this system yet.' };
  }
  if (!hybrid) {
    const why =
      input.gpus === 'unknown'
        ? 'The graphics cards could not be read, so there is nothing to route.'
        : 'This computer does not have both a built-in and a separate graphics card, so there is nothing to route.';
    return { ...base, status: input.gpus === 'unknown' ? 'unknown' : 'not-needed', message: why };
  }
  if (input.appPath === undefined || input.preferenceData === undefined) {
    return {
      ...base,
      status: input.lastUse?.kind === 'dedicated' ? 'confirmed' : 'unknown',
      message:
        input.lastUse?.kind === 'dedicated'
          ? `The game already uses the separate graphics card.${used}`
          : `Tell me which Java the launcher uses to check its graphics setting.${used}`,
    };
  }
  const parsed = parseGpuPreference(input.preferenceData);
  const withPref = {
    ...base,
    preference: parsed.setting,
    ...(input.preferenceData !== null ? { rawPreference: input.preferenceData } : {}),
  };
  if (parsed.setting === 'high-performance') {
    if (input.lastUse?.kind === 'dedicated') {
      return { ...withPref, status: 'confirmed', message: `Set to the separate graphics card, and the last game session used it.${used}` };
    }
    return {
      ...withPref,
      status: 'set-not-confirmed',
      message: `Set to the separate graphics card, not confirmed yet: play once, then run the after-session check.${used}`,
    };
  }
  if (input.lastUse?.kind === 'dedicated') {
    return {
      ...withPref,
      status: 'confirmed',
      message: `The last game session used the separate graphics card, although Java has no Windows preference for it (another tool may route it).${used}`,
    };
  }
  return {
    ...withPref,
    status: 'not-set',
    message: `Java is not set to use the separate graphics card (${parsed.setting === 'malformed' ? 'the stored setting is damaged' : parsed.setting === 'unset' ? 'no setting' : parsed.setting}).${used}`,
  };
}
