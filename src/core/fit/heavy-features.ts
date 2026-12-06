/**
 * Known costly mods (spec 0027 FR-3) — **data, not code**: contributors add or correct an entry
 * without touching the fit logic. Every entry names its source in DOMAIN-KNOWLEDGE §11.6. A cost
 * no source quantifies is left out (`recommendedHeapMb` absent), never estimated (Constitution P5).
 *
 * Matching is by Modrinth slug (the pack state) or by jar file-name prefix (jars added by hand).
 */
import type { HeavyCost, HeavyKind } from './types.ts';

export interface HeavyFeatureEntry {
  readonly id: string;
  readonly name: string;
  readonly kind: HeavyKind;
  readonly slugs: readonly string[];
  /** Lower-case jar file-name prefixes. */
  readonly fileNamePrefixes: readonly string[];
  readonly cost: HeavyCost;
  readonly note: string;
  readonly source: string;
}

/** Bumped whenever an entry changes meaning, so reports can say which table they used. */
export const HEAVY_FEATURES_VERSION = 1;

export const HEAVY_FEATURES: readonly HeavyFeatureEntry[] = [
  {
    id: 'distant-horizons',
    name: 'Distant Horizons',
    kind: 'far-terrain',
    slugs: ['distanthorizons', 'distant-horizons'],
    fileNamePrefixes: ['distanthorizons'],
    // The mod's own FAQ: "For CPUs with 4-8 cores: try allocating 6-8 GB". The lower end is used so
    // the recommendation never over-allocates (DOMAIN-KNOWLEDGE §9).
    cost: { recommendedHeapMb: 6144, cpu: true, gpu: true },
    note: 'draws terrain far past the normal view distance and builds it in the background, which uses the processor, memory and graphics card',
    source: 'DOMAIN-KNOWLEDGE §11.6 [S41]',
  },
  {
    id: 'voxy',
    name: 'Voxy',
    kind: 'far-terrain',
    slugs: ['voxy'],
    fileNamePrefixes: ['voxy'],
    cost: { cpu: true, gpu: true },
    note: 'draws distant terrain in less detail, which uses the graphics card and builds data in the background',
    source: 'DOMAIN-KNOWLEDGE §11.6 [S45]',
  },
  {
    id: 'iris',
    name: 'Iris Shaders',
    kind: 'shader-loader',
    slugs: ['iris'],
    fileNamePrefixes: ['iris-', 'iris+'],
    cost: { cpu: false, gpu: true },
    note: 'loads shader packs, which run on the graphics card and need its own memory',
    source: 'DOMAIN-KNOWLEDGE §9 [S24], §11.6 [S45]',
  },
  {
    id: 'oculus',
    name: 'Oculus',
    kind: 'shader-loader',
    slugs: ['oculus'],
    fileNamePrefixes: ['oculus-'],
    cost: { cpu: false, gpu: true },
    note: 'loads shader packs, which run on the graphics card and need its own memory',
    source: 'DOMAIN-KNOWLEDGE §9 [S24], §11.6 [S45]',
  },
  {
    id: 'valkyrien-skies',
    name: 'Valkyrien Skies',
    kind: 'physics',
    slugs: ['valkyrien-skies'],
    fileNamePrefixes: ['valkyrienskies'],
    cost: { cpu: true, gpu: false },
    note: 'simulates physics for moving ships, which adds work to every game tick',
    source: 'DOMAIN-KNOWLEDGE §11.6 [S45]',
  },
  {
    id: 'sound-physics-remastered',
    name: 'Sound Physics Remastered',
    kind: 'audio-ray-tracing',
    slugs: ['sound-physics-remastered'],
    fileNamePrefixes: ['sound-physics-remastered', 'soundphysics'],
    cost: { cpu: true, gpu: false },
    note: 'traces sound through the world for echo and muffling, which uses the processor',
    source: 'DOMAIN-KNOWLEDGE §11.6 [S45]',
  },
  {
    id: 'terralith',
    name: 'Terralith',
    kind: 'dense-worldgen',
    slugs: ['terralith'],
    fileNamePrefixes: ['terralith'],
    cost: { cpu: true, gpu: false },
    note: 'adds many new biomes, so new land takes more work to generate',
    source: 'DOMAIN-KNOWLEDGE §9 [S22], §11.6 [S45]',
  },
  {
    id: 'tectonic',
    name: 'Tectonic',
    kind: 'dense-worldgen',
    slugs: ['tectonic'],
    fileNamePrefixes: ['tectonic'],
    cost: { cpu: true, gpu: false },
    note: 'reshapes terrain generation, so new land takes more work to generate',
    source: 'DOMAIN-KNOWLEDGE §9 [S22], §11.6 [S45]',
  },
];
