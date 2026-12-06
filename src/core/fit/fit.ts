/**
 * The fit verdict (spec 0027 FR-2, FR-3) — pure arithmetic over the machine readout, the pack's
 * memory need and its heavy features. No I/O; every number that decides the verdict is returned.
 *
 * Budget = total memory − OS reserve − JVM overhead (DOMAIN-KNOWLEDGE §11.1):
 * - OS reserve 4096 MB: the memory Windows 11 itself requires [S30];
 * - JVM overhead 1024 MB: Java uses memory outside the heap (class data, threads, compiled code,
 *   garbage-collector structures) [S31]. The amount is a conservative v1 figure, calibrated later.
 *
 * The suggestion is never above the budget. A launcher compares the heap it is about to start with
 * the memory free right now and stops with "Not enough RAM" unless the player continues [S33], so
 * free memory below the chosen `-Xmx` is always a warning.
 */
import type { MachineReadout } from '../ports/machine.ts';
import { HEAVY_FEATURES, type HeavyFeatureEntry } from './heavy-features.ts';
import type { FitArithmetic, FitReport, FitVerdict, GpuRoutingState, HeavyFeatureHit, ModRef, PackNeed } from './types.ts';

/** Memory the operating system keeps for itself (Windows 11 minimum, DOMAIN-KNOWLEDGE §11.1 [S30]). */
export const OS_RESERVE_MB = 4096;
/** Memory Java uses outside the heap — a conservative v1 figure (§11.1 [S31]). */
export const JVM_OVERHEAD_MB = 1024;

/** The most heap this machine can give the game. */
export function heapBudgetMb(totalRamMb: number): number {
  return Math.max(0, Math.floor(totalRamMb - OS_RESERVE_MB - JVM_OVERHEAD_MB));
}

/** Whether `mod` is the one `entry` names (by slug or jar-name prefix); returns what matched. */
export function modMatches(entry: Pick<HeavyFeatureEntry, 'slugs' | 'fileNamePrefixes'>, mod: ModRef): string | undefined {
  const slug = mod.slug?.toLowerCase();
  if (slug !== undefined && entry.slugs.includes(slug)) return `slug ${slug}`;
  const file = mod.fileName?.toLowerCase();
  if (file !== undefined) {
    const prefix = entry.fileNamePrefixes.find((p) => file.startsWith(p));
    if (prefix !== undefined) return `file ${mod.fileName}`;
  }
  return undefined;
}

/** Known costly mods in the set (spec 0027 FR-3), one hit per feature. */
export function detectHeavyFeatures(mods: readonly ModRef[], table: readonly HeavyFeatureEntry[] = HEAVY_FEATURES): HeavyFeatureHit[] {
  const hits: HeavyFeatureHit[] = [];
  for (const entry of table) {
    for (const mod of mods) {
      const by = modMatches(entry, mod);
      if (by === undefined) continue;
      hits.push({
        id: entry.id,
        name: entry.name,
        kind: entry.kind,
        cost: entry.cost,
        note: entry.note,
        source: entry.source,
        matchedBy: by,
      });
      break;
    }
  }
  return hits;
}

const gb = (mb: number): string => `${(mb / 1024).toFixed(1)} GB`;

export interface FitInput {
  readonly machine: MachineReadout;
  /** Absent when the pack's memory need is not known (verdict `unknown`). */
  readonly need?: PackNeed;
  readonly heavy?: readonly HeavyFeatureHit[];
  /** The user said the pack runs shaders (spec 0002 flag). */
  readonly shaders?: boolean;
  readonly routing?: GpuRoutingState;
}

/** Compute the fit verdict and its arithmetic (spec 0027 FR-2). */
export function computeFit(input: FitInput): FitReport {
  const { machine } = input;
  const heavy = input.heavy ?? [];
  const budgetMb = heapBudgetMb(machine.totalRamMb);
  const steps: string[] = [
    `Total memory ${machine.totalRamMb} MB − ${OS_RESERVE_MB} MB for the operating system − ${JVM_OVERHEAD_MB} MB Java uses outside the game's memory = ${budgetMb} MB this PC can give the game.`,
  ];
  const warnings: string[] = [];
  const gpuNotes: string[] = [];

  // FR-3 / AC-6: a shader loader in the pack triggers the GPU note even without the user's flag.
  const shaderLoader = heavy.find((h) => h.kind === 'shader-loader');
  if (shaderLoader !== undefined || input.shaders === true) {
    const why = shaderLoader !== undefined ? `${shaderLoader.name} is in the pack` : 'you said the pack uses shaders';
    gpuNotes.push(
      `Graphics card matters for this pack: ${why}. Shaders run on the graphics card; a separate card with at least 4 GB of its own memory is recommended (DOMAIN-KNOWLEDGE §9).`,
    );
  }
  for (const h of heavy.filter((x) => x.kind !== 'shader-loader' && x.cost.gpu)) {
    gpuNotes.push(`${h.name} ${h.note}.`);
  }

  if (input.need === undefined) {
    const arithmetic: FitArithmetic = {
      totalMb: machine.totalRamMb,
      osReserveMb: OS_RESERVE_MB,
      jvmOverheadMb: JVM_OVERHEAD_MB,
      budgetMb,
      freeMb: machine.freeRamMb,
    };
    return {
      verdict: 'unknown',
      headline: `This PC can give a pack up to ${gb(budgetMb)}; the pack's memory need is not known yet.`,
      machine,
      arithmetic,
      steps,
      heavy,
      gpuNotes,
      warnings,
      ...(input.routing ? { routing: input.routing } : {}),
    };
  }

  const need = input.need;
  let recommendedMb = need.recommendedMb;
  for (const h of heavy) {
    const floor = h.cost.recommendedHeapMb;
    if (floor !== undefined && floor > recommendedMb) {
      steps.push(`${h.name}'s own advice raises the recommendation from ${recommendedMb} MB to ${floor} MB.`);
      recommendedMb = floor;
    }
  }
  const minMb = Math.min(need.minMb, recommendedMb);
  const suggestedXmxMb = Math.min(recommendedMb, budgetMb);
  steps.push(
    `The pack wants ${recommendedMb} MB (at least ${minMb} MB). Suggested memory: the smaller of that and ${budgetMb} MB = ${suggestedXmxMb} MB.`,
  );
  const neededNowMb = suggestedXmxMb + JVM_OVERHEAD_MB;
  steps.push(
    `To start now it needs ${suggestedXmxMb} MB + ${JVM_OVERHEAD_MB} MB = ${neededNowMb} MB free; ${machine.freeRamMb} MB is free.`,
  );
  const chosenXmxMb = need.currentXmxMb ?? suggestedXmxMb;

  let verdict: FitVerdict;
  if (minMb > budgetMb) verdict = 'does-not-fit';
  else if (machine.freeRamMb >= neededNowMb) verdict = 'fits';
  else verdict = 'fits-if-apps-closed';

  if (need.currentXmxMb !== undefined && need.currentXmxMb > budgetMb) {
    warnings.push(
      `The pack is set to ${need.currentXmxMb} MB, more than the ${budgetMb} MB this PC can give: the game would push the rest of the computer onto the disk. Lower it to ${suggestedXmxMb} MB.`,
    );
  }
  if (machine.freeRamMb < chosenXmxMb) {
    warnings.push(
      `Only ${machine.freeRamMb} MB is free and the game is set to ${chosenXmxMb} MB: Prism Launcher will stop with "Not enough RAM" unless you choose to continue, and the game would then slow down. Close other programs first.`,
    );
  }
  if (verdict !== 'does-not-fit' && suggestedXmxMb < recommendedMb) {
    warnings.push(
      `This PC can give ${suggestedXmxMb} MB, less than the ${recommendedMb} MB the pack wants: it should start, but expect it to be slower than intended.`,
    );
  }

  const toFree = Math.max(0, neededNowMb - machine.freeRamMb);
  const headline =
    verdict === 'does-not-fit'
      ? `Does not fit: the pack needs at least ${gb(minMb)} of memory and this PC can give ${gb(budgetMb)}.`
      : verdict === 'fits'
        ? `Fits. Memory: ${gb(suggestedXmxMb)}.`
        : `Fits if you close other programs (free about ${gb(toFree)} more). Memory: ${gb(suggestedXmxMb)}.`;

  const arithmetic: FitArithmetic = {
    totalMb: machine.totalRamMb,
    osReserveMb: OS_RESERVE_MB,
    jvmOverheadMb: JVM_OVERHEAD_MB,
    budgetMb,
    freeMb: machine.freeRamMb,
    recommendedMb,
    minMb,
    suggestedXmxMb,
    chosenXmxMb,
    neededNowMb,
  };
  return {
    verdict,
    headline,
    machine,
    arithmetic,
    steps,
    heavy,
    gpuNotes,
    warnings,
    ...(input.routing ? { routing: input.routing } : {}),
  };
}

/** Cap a predicted `-Xmx` at this machine's budget (spec 0027 FR-8): never above it. */
export function capXmxToBudget(xmxMb: number, totalRamMb: number): { readonly xmxMb: number; readonly capped: boolean; readonly budgetMb: number } {
  const budgetMb = heapBudgetMb(totalRamMb);
  return xmxMb > budgetMb ? { xmxMb: budgetMb, capped: true, budgetMb } : { xmxMb, capped: false, budgetMb };
}
