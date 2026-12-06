/**
 * Tuning profiles (spec 0027 FR-5) — **data, not code**. Each profile names one mod's own config
 * file and the settings the assistant may change in it, with the reason and the source. The keys are
 * taken from each mod's source code at the versions listed in `verifiedIn` (DOMAIN-KNOWLEDGE §11.5);
 * none is invented.
 *
 * Safety rule (planning amendment to FR-5): a setting is changed **only when the mod already wrote
 * that exact key into its file** with a value of the expected type. A missing key — an older or
 * newer version of the mod, or a game never started with it — is reported as "not applicable",
 * never added. That presence check is what ties a profile to the mod versions it was verified on.
 */

/** How a setting is adjusted. */
export type TuningRule =
  /** Turn a switch to this value. */
  | { readonly kind: 'set-boolean'; readonly value: boolean }
  /** Lower a number to `max` when it is above it; never raise it. */
  | { readonly kind: 'at-most'; readonly max: number }
  /** Lower a thread count to ceil(cpuThreads × share), at least `min`; never raise it. */
  | { readonly kind: 'at-most-cpu-share'; readonly share: number; readonly min: number };

export interface TuningSetting {
  /** The key path inside the file (TOML table path + key, or JSON object path). */
  readonly key: readonly string[];
  /** Plain-language name of the setting. */
  readonly label: string;
  readonly rule: TuningRule;
  readonly reason: string;
  readonly source: string;
}

export interface TuningProfile {
  readonly id: string;
  readonly mod: string;
  /** How the mod is recognised in a pack (Modrinth slug, or the start of its jar name). */
  readonly slugs: readonly string[];
  readonly fileNamePrefixes: readonly string[];
  /** The mod's config file, relative to the game folder. */
  readonly file: string;
  readonly format: 'json' | 'toml';
  /** Mod versions whose source was checked for these exact keys. */
  readonly verifiedIn: string;
  readonly settings: readonly TuningSetting[];
}

/** Bumped whenever a profile changes meaning. */
export const TUNING_PROFILES_VERSION = 1;

const CULLING_REASON =
  'this switch makes the game skip drawing what you cannot see; turning it off costs speed instead of saving it';

function cullingSettings(source: string): readonly TuningSetting[] {
  return [
    {
      key: ['performance', 'use_entity_culling'],
      label: 'Entity culling',
      rule: { kind: 'set-boolean', value: true },
      reason: `Skips mobs and items hidden behind walls: ${CULLING_REASON}.`,
      source,
    },
    {
      key: ['performance', 'use_fog_occlusion'],
      label: 'Fog occlusion',
      rule: { kind: 'set-boolean', value: true },
      reason: `Skips terrain hidden in the fog: ${CULLING_REASON}.`,
      source,
    },
    {
      key: ['performance', 'use_block_face_culling'],
      label: 'Block face culling',
      rule: { kind: 'set-boolean', value: true },
      reason: `Skips the sides of blocks facing away from you: ${CULLING_REASON}.`,
      source,
    },
  ];
}

export const TUNING_PROFILES: readonly TuningProfile[] = [
  {
    id: 'distant-horizons',
    mod: 'Distant Horizons',
    slugs: ['distanthorizons', 'distant-horizons'],
    fileNamePrefixes: ['distanthorizons'],
    file: 'config/DistantHorizons.toml',
    format: 'toml',
    verifiedIn: '2.4.5b, 3.0.0b, 3.4.0',
    settings: [
      {
        key: ['client', 'advanced', 'graphics', 'quality', 'lodChunkRenderDistanceRadius'],
        label: 'Far terrain distance (chunks)',
        // Area grows with the square of the radius: 64 chunks is a quarter of the area of 128.
        // 64 is this project's conservative choice (the mod allows 32–4096, default 256).
        rule: { kind: 'at-most', max: 64 },
        reason:
          'The far terrain is built for the whole circle around you, so halving the distance cuts that work to a quarter. The mod\'s own advice for stutter is to lower its load.',
        source: 'DOMAIN-KNOWLEDGE §11.5 [S41]',
      },
      {
        key: ['common', 'multiThreading', 'numberOfThreads'],
        label: 'Far terrain worker threads',
        // The mod's own "Low impact" thread preset is 25% of the processor's threads.
        rule: { kind: 'at-most-cpu-share', share: 0.25, min: 1 },
        reason:
          'Fewer background workers leave the processor free for the game itself, so the world stops falling behind. This is the mod\'s own "low impact" preset.',
        source: 'DOMAIN-KNOWLEDGE §11.5 [S41]',
      },
    ],
  },
  {
    id: 'sodium-culling',
    mod: 'Sodium',
    slugs: ['sodium'],
    fileNamePrefixes: ['sodium-fabric', 'sodium-neoforge', 'sodium-forge'],
    file: 'config/sodium-options.json',
    format: 'json',
    verifiedIn: '0.5.11 (Minecraft 1.20.1), 0.6.13 (Minecraft 1.21.1)',
    settings: cullingSettings('DOMAIN-KNOWLEDGE §11.5 [S39]'),
  },
  {
    id: 'embeddium-culling',
    mod: 'Embeddium',
    slugs: ['embeddium'],
    fileNamePrefixes: ['embeddium'],
    file: 'config/embeddium-options.json',
    format: 'json',
    verifiedIn: 'source branch 20.1 (Minecraft 1.20.1)',
    settings: cullingSettings('DOMAIN-KNOWLEDGE §11.5 [S40]'),
  },
];
