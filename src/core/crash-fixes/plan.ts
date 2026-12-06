/**
 * `planCrashFixes` (spec 0030) — for each `0010` finding, the fix the system can apply to the pack,
 * "already fixed", or "can't fix" with the reason (FR-1).
 *
 * Grounded, never guessed (Constitution P5): builds come from the catalog through the same
 * resolution `orchestrate`/`build` use (spec 0006), memory from the `0002` requirements figure, Java
 * from DOMAIN-KNOWLEDGE §2. When a fact is missing — the mod is not in the pack, the catalog cannot be
 * reached, it does not say which side a build runs on — the answer is "can't fix", with the reason.
 * Reads the catalog; writes nothing.
 */
import type { DiagnosisFinding, DiagnosisReport } from '../crash-diagnosis/types.ts';
import {
  type JavaMajor,
  type Mod,
  type ModFile,
  type ModpackBrief,
  type PackState,
  type PackStateMod,
  type ResolvedMod,
  requiredJavaMajorFor,
} from '../domain/index.ts';
import type { GameLauncher, Logger, ModSourceProvider } from '../ports/index.ts';
import { isFileCompatible } from '../orchestration/compatibility.ts';
import { resolveModpack } from '../orchestration/resolve.ts';
import { isBlockingIssue } from '../distribution/gate.ts';
import { predictRequirements } from '../requirements/predict.ts';
import { findPackMod, findingModNames, neededJavaFromEvidence, ranAsSide, wrongVersionFacts } from './match.ts';
import type { CrashFixPlan, CrashFixProposal, FindingFix, ModChange, PackSnapshot } from './types.ts';

export interface PlanCrashFixesDeps {
  readonly provider: ModSourceProvider;
  /** Optional: names a matching Java on this computer for `wrong-java` (spec FR-7). */
  readonly launcher?: Pick<GameLauncher, 'discoverJdks'>;
  /**
   * The most memory (MB) this machine can give the game. The seam for spec 0027, which will measure
   * it; this spec does not read the machine (FR-8).
   */
  readonly maxXmxMb?: number;
  /** Jar file names present in the game folder's `mods/` (drives the `invalid-side` "already fixed"). */
  readonly jarsPresent?: readonly string[];
  readonly logger?: Logger;
}

/** The Java majors a launch profile accepts (mirrors `parseLaunchProfile`). */
const PROFILE_JAVA_MAJORS: readonly number[] = [8, 16, 17, 21];

/** Shown with every removal (FR-6; DOMAIN-KNOWLEDGE §6.4). */
export const REMOVAL_WARNINGS: readonly string[] = [
  'Worlds you already played with this mod lose its blocks and items when they are opened without it. ' +
    'Undo puts the mod back, but not what a world already lost — back up worlds you care about first.',
  'If another mod needs this one, the test boot refuses the change and nothing is removed.',
];

type Draft = Omit<CrashFixProposal, 'number' | 'findingIndex' | 'category'>;
type Answer =
  | { readonly status: 'fixable'; readonly proposal: Draft }
  | { readonly status: 'already-fixed'; readonly message: string }
  | { readonly status: 'not-fixable'; readonly reason: string };

/** The brief resolution needs for this pack: same Minecraft, the pack's own concrete loader pin. */
function briefFor(state: PackState): ModpackBrief {
  return {
    theme: state.name,
    minecraftVersion: state.minecraft,
    loader: state.loader,
    audienceLevel: 'beginner',
    distribution: 'singleplayer',
    mustHaveMechanics: [],
    defaultsApplied: [],
  };
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function target(state: PackState): string {
  return `Minecraft ${state.minecraft.raw} (${state.loader.family})`;
}

function inPack(state: PackState, entry: PackStateMod): boolean {
  return state.mods.some(
    (m) => (entry.projectId !== undefined && m.projectId === entry.projectId) || m.slug === entry.slug,
  );
}

type Resolution =
  | { readonly ok: true; readonly main: PackStateMod; readonly mainFile: ModFile; readonly extra: readonly PackStateMod[] }
  | { readonly ok: false; readonly kind: 'no-build' | 'unreachable' | 'blocked' | 'unknown-side'; readonly message: string };

/**
 * Resolve `ref` for this pack exactly as `orchestrate` would (spec 0006): newest compatible build,
 * release preferred, plus its required dependencies. Mods the pack already has are not returned as
 * extras (they stay pinned as they are).
 */
async function resolveForPack(ref: string, state: PackState, provider: ModSourceProvider): Promise<Resolution> {
  let result;
  try {
    result = await resolveModpack(briefFor(state), { include: [ref] }, provider, { loaderVersion: state.loader.version });
  } catch (error) {
    return { ok: false, kind: 'unreachable', message: errorText(error) };
  }
  const requested = result.modpack.mods.find((m) => m.origin === 'requested');
  if (!requested) {
    const own = result.issues[0];
    if (own?.code === 'unresolved') return { ok: false, kind: 'no-build', message: own.message };
    return { ok: false, kind: 'unreachable', message: own?.message ?? 'the catalog returned nothing' };
  }
  const trouble = result.issues.filter((i) => isBlockingIssue(i) || i.code === 'provider-error');
  if (trouble.length > 0) {
    return { ok: false, kind: 'blocked', message: trouble.map((i) => `${i.projectRef}: ${i.message}`).join('; ') };
  }
  const main = result.packState.mods.find((m) => m.projectId === requested.file.projectId);
  if (!main) return { ok: false, kind: 'unreachable', message: 'the resolved build could not be pinned' };
  const extra = result.packState.mods.filter((m) => m !== main && !inPack(state, m));
  const unknown = [main, ...extra].find((m) => m.side === 'unknown');
  if (unknown) {
    return {
      ok: false,
      kind: 'unknown-side',
      message: `the catalog does not say whether ${unknown.name} runs on the client, the server or both, so it can't be written to the pack`,
    };
  }
  return { ok: true, main, mainFile: requested.file, extra };
}

/** Why a resolution failed, in plain words. */
function resolutionReason(name: string, state: PackState, res: Extract<Resolution, { ok: false }>): string {
  switch (res.kind) {
    case 'unreachable':
      return `Couldn't look up ${name} in the mod catalog (${res.message}). Nothing can be fixed without it; try again later.`;
    case 'blocked':
      return `A build of ${name} for ${target(state)} exists, but it needs mods that can't be added cleanly: ${res.message}.`;
    case 'unknown-side':
      return `Can't fix automatically: ${res.message}.`;
    case 'no-build':
      return `There is no build of ${name} for ${target(state)} in the mod catalog.`;
  }
}

function dependencyChanges(extra: readonly PackStateMod[], requiredBy: string): ModChange[] {
  return extra.map((m) => ({ action: 'add', slug: m.slug, name: m.name, after: m, requiredBy }));
}

function andNeeds(extra: readonly PackStateMod[]): string {
  if (extra.length === 0) return '';
  return `, plus ${extra.length === 1 ? 'a mod it needs' : `${extra.length} mods it needs`}: ${extra.map((m) => m.name).join(', ')}`;
}

/** A replacement keeps the pack's own slug and name (so its `*.pw.toml` is rewritten, not renamed). */
function repinned(current: PackStateMod, resolved: PackStateMod): PackStateMod {
  return { ...resolved, slug: current.slug, name: current.name };
}

function removalDraft(mod: PackStateMod, why: string, suspected: boolean): Draft {
  return {
    kind: 'remove-mod',
    summary: `Remove ${mod.name} from the pack.`,
    label: `Fix: remove ${mod.slug}`,
    details: `${why} Removes mods/${mod.slug}.pw.toml and mods/${mod.fileName}.`,
    modChanges: [{ action: 'remove', slug: mod.slug, name: mod.name, before: mod }],
    removesMod: true,
    suspected,
    warnings: [...REMOVAL_WARNINGS, ...(suspected ? [suspectedWarning(mod)] : [])],
  };
}

function suspectedWarning(mod: PackStateMod): string {
  return `The log does not prove ${mod.name} caused the crash; its name was taken from the error. The test boot checks the result.`;
}

function updateDraft(
  current: PackStateMod,
  res: Extract<Resolution, { ok: true }>,
  state: PackState,
  summary: string,
  label: string,
  suspected: boolean,
): Draft {
  const after = repinned(current, res.main);
  return {
    kind: 'update-mod',
    summary: `${summary}${andNeeds(res.extra)}.`,
    label,
    details:
      `${current.slug}: ${current.fileName} → ${after.fileName} (version ${current.versionId ?? 'unknown'} → ` +
      `${after.versionId ?? 'unknown'}, ${after.download.hashFormat} pinned). Chosen like \`orchestrate\`: the newest ` +
      `build for ${target(state)}, releases first (spec 0006).`,
    modChanges: [
      { action: 'replace', slug: current.slug, name: current.name, before: current, after },
      ...dependencyChanges(res.extra, current.slug),
    ],
    removesMod: false,
    suspected,
    warnings: suspected ? [suspectedWarning(current)] : [],
  };
}

async function fixWrongGameVersion(finding: DiagnosisFinding, pack: PackSnapshot, deps: PlanCrashFixesDeps): Promise<Answer> {
  const { state } = pack;
  const names = findingModNames(finding);
  const mod = findPackMod(state, names);
  if (!mod) {
    return {
      status: 'not-fixable',
      reason: `${names[names.length - 1] ?? 'The mod'} isn't in this pack's description (it may already be gone, or was added by hand), so it can't be fixed automatically.`,
    };
  }
  const ref = mod.projectId ?? mod.slug;
  let builds: ModFile[];
  try {
    builds = await deps.provider.listVersions(ref, { loaders: [state.loader.family], gameVersions: [state.minecraft.raw] });
  } catch (error) {
    return { status: 'not-fixable', reason: `Couldn't look up ${mod.name} in the mod catalog (${errorText(error)}). Try again later.` };
  }
  const compatible = builds.filter((f) => isFileCompatible(f, state.loader, state.minecraft.raw));
  if (mod.versionId !== undefined && compatible.some((f) => f.versionId === mod.versionId)) {
    return { status: 'already-fixed', message: `${mod.name} in your pack is now a build for ${target(state)}.` };
  }
  const res = await resolveForPack(ref, state, deps.provider);
  const facts = wrongVersionFacts(finding);
  if (res.ok) {
    return {
      status: 'fixable',
      proposal: updateDraft(
        mod,
        res,
        state,
        `Replace ${mod.name}${facts.modVersion ? ` ${facts.modVersion}` : ''} with ${res.mainFile.versionNumber}, its build for Minecraft ${state.minecraft.raw}`,
        `Fix: replace ${mod.slug} with its ${state.minecraft.raw} build`,
        false,
      ),
    };
  }
  if (res.kind === 'no-build') {
    return {
      status: 'fixable',
      proposal: removalDraft(mod, `No build of ${mod.name} exists for ${target(state)}.`, false),
    };
  }
  return { status: 'not-fixable', reason: resolutionReason(mod.name, state, res) };
}

async function fixModError(finding: DiagnosisFinding, pack: PackSnapshot, deps: PlanCrashFixesDeps): Promise<Answer> {
  const { state } = pack;
  const names = findingModNames(finding);
  if (names.length === 0) {
    return { status: 'not-fixable', reason: "The log doesn't name the mod that failed, so there is nothing safe to change." };
  }
  const mod = findPackMod(state, names);
  if (!mod) {
    return {
      status: 'not-fixable',
      reason: `Couldn't tell which mod in your pack "${names[0]}" is, so nothing is changed. Look for it in your mods list.`,
    };
  }
  const suspected = finding.certainty !== 'certain';
  const res = await resolveForPack(mod.projectId ?? mod.slug, state, deps.provider);
  if (res.ok && res.main.versionId !== mod.versionId) {
    return {
      status: 'fixable',
      proposal: updateDraft(
        mod,
        res,
        state,
        `Update ${mod.name} to ${res.mainFile.versionNumber}, its newest build for Minecraft ${state.minecraft.raw}`,
        `Fix: update ${mod.slug} to its newest ${state.minecraft.raw} build`,
        suspected,
      ),
    };
  }
  if (res.ok || res.kind === 'no-build') {
    const why = res.ok
      ? `${mod.name} is already the newest build for ${target(state)}; no update can help.`
      : `No build of ${mod.name} exists for ${target(state)}.`;
    return { status: 'fixable', proposal: removalDraft(mod, why, suspected) };
  }
  return { status: 'not-fixable', reason: resolutionReason(mod.name, state, res) };
}

async function fixMissingDependency(finding: DiagnosisFinding, pack: PackSnapshot, deps: PlanCrashFixesDeps): Promise<Answer> {
  const { state } = pack;
  const dependency = finding.mods[0];
  if (!dependency) {
    return { status: 'not-fixable', reason: "The log doesn't name the missing mod, so it can't be added automatically." };
  }
  const present = findPackMod(state, [dependency]);
  if (present) return { status: 'already-fixed', message: `${present.name} is in your pack now.` };

  const res = await resolveForPack(dependency, state, deps.provider);
  if (!res.ok) {
    if (res.kind === 'unreachable') {
      return {
        status: 'not-fixable',
        reason: `Couldn't find a mod called "${dependency}" in the mod catalog (${res.message}). Its catalog name may differ from the name in the log; add it by hand.`,
      };
    }
    return { status: 'not-fixable', reason: resolutionReason(`"${dependency}"`, state, res) };
  }
  return {
    status: 'fixable',
    proposal: {
      kind: 'add-dependency',
      summary: `Add ${res.main.name} ${res.mainFile.versionNumber}, which your pack needs${andNeeds(res.extra)}.`,
      label: `Fix: add ${res.main.slug}`,
      details:
        `"${dependency}" resolved to ${res.main.slug} (${res.main.fileName}, ${res.main.download.hashFormat} pinned): the newest ` +
        `build for ${target(state)}, releases first (spec 0006).`,
      modChanges: [
        { action: 'add', slug: res.main.slug, name: res.main.name, after: res.main },
        ...dependencyChanges(res.extra, res.main.slug),
      ],
      removesMod: false,
      suspected: false,
      warnings: [],
    },
  };
}

function fixInvalidSide(finding: DiagnosisFinding, pack: PackSnapshot, deps: PlanCrashFixesDeps): Answer {
  const { state } = pack;
  const names = findingModNames(finding);
  const mod = names.length > 0 ? findPackMod(state, names) : undefined;
  if (!mod) {
    return {
      status: 'not-fixable',
      reason: names.length > 0
        ? `Couldn't tell which mod in your pack "${names[0]}" is, so nothing is changed.`
        : "The log doesn't name the mod on the wrong side, so nothing is changed.",
    };
  }
  const ranAs = ranAsSide(finding);
  if (ranAs === null) {
    return { status: 'not-fixable', reason: "The log doesn't say whether this folder ran as a client or a server, so the right side can't be set." };
  }
  const side = ranAs === 'server' ? 'client' : 'server';
  const jarHere = deps.jarsPresent?.includes(mod.fileName) ?? true;
  if (mod.side === side && !jarHere) {
    return { status: 'already-fixed', message: `${mod.name} is marked ${side}-only and is no longer in this folder.` };
  }
  const after: PackStateMod = { ...mod, side };
  return {
    status: 'fixable',
    proposal: {
      kind: 'set-side',
      summary: `Keep ${mod.name} off the ${ranAs}: mark it ${side}-only and take its jar out of this folder.`,
      label: `Fix: keep ${mod.slug} off the ${ranAs}`,
      details: `The log shows this folder ran as a ${ranAs} and ${mod.name} loaded ${side} code there. Sets side = "${side}" in mods/${mod.slug}.pw.toml and removes mods/${mod.fileName} here.`,
      modChanges: [{ action: 'set-side', slug: mod.slug, name: mod.name, before: mod, after }],
      removesMod: false,
      suspected: finding.certainty !== 'certain',
      warnings: finding.certainty === 'certain' ? [] : [suspectedWarning(mod)],
      removeJarHere: true,
    },
  };
}

async function jdkNote(major: number, deps: PlanCrashFixesDeps): Promise<string> {
  if (!deps.launcher) return '';
  try {
    const found = (await deps.launcher.discoverJdks()).find((j) => j.majorVersion === major);
    return found
      ? ` Java ${major} was found on this computer: ${found.javaPath}.`
      : ` No Java ${major} was found on this computer; install one (for example a Temurin JDK ${major}).`;
  } catch {
    return '';
  }
}

async function fixWrongJava(finding: DiagnosisFinding, pack: PackSnapshot, deps: PlanCrashFixesDeps): Promise<Answer> {
  const { state, profile } = pack;
  if (!profile) {
    return { status: 'not-fixable', reason: 'This pack has no launch settings (mpa-launch.json) to change. Build it with `mpa build` first.' };
  }
  let required: number;
  try {
    required = requiredJavaMajorFor(state.minecraft.raw);
  } catch {
    return { status: 'not-fixable', reason: `Don't know which Java Minecraft ${state.minecraft.raw} needs, so nothing is changed.` };
  }
  const classNeeds = neededJavaFromEvidence(finding);
  if (classNeeds !== undefined && classNeeds > required) {
    return {
      status: 'not-fixable',
      reason:
        `A mod was built for Java ${classNeeds}, newer than the Java ${required} that Minecraft ${state.minecraft.raw} uses ` +
        '(DOMAIN-KNOWLEDGE §2). Changing the pack\'s Java is not the fix: use a build of that mod made for your Minecraft version.',
    };
  }
  const note = await jdkNote(required, deps);
  if (profile.java.majorVersion === required) {
    return {
      status: 'already-fixed',
      message: `Your pack already asks for Java ${required}. If the game still starts on another Java, choose Java ${required} in your launcher.${note}`,
    };
  }
  if (!PROFILE_JAVA_MAJORS.includes(required)) {
    return { status: 'not-fixable', reason: `Java ${required} can't be written to the launch settings yet.` };
  }
  return {
    status: 'fixable',
    proposal: {
      kind: 'set-java',
      summary: `Run this pack on Java ${required} (its launch settings ask for Java ${profile.java.majorVersion}).`,
      label: `Fix: run on Java ${required}`,
      details: `Minecraft ${state.minecraft.raw} needs Java ${required} (DOMAIN-KNOWLEDGE §2). Changes java.majorVersion in mpa-launch.json.${note}`,
      modChanges: [],
      launchChange: { field: 'java', from: profile.java.majorVersion, to: required as JavaMajor },
      removesMod: false,
      suspected: false,
      warnings: [],
    },
  };
}

/** A file stand-in for the `0002` prediction, which reads only side (size feeds the disk figure, unused here). */
function predictionFile(mod: PackStateMod, state: PackState): ModFile {
  return {
    provider: mod.provider,
    projectId: mod.projectId ?? mod.slug,
    versionId: mod.versionId ?? mod.fileName,
    versionNumber: '',
    displayName: mod.name,
    fileName: mod.fileName,
    size: 0,
    hashes: {},
    loaders: [state.loader.family],
    gameVersions: [state.minecraft.raw],
    dependencies: [],
    side: mod.side,
    downloadUrl: mod.download.url,
  };
}

/** The `0002` memory figure for the pack as it is now; `null` when the catalog answered for no mod. */
async function predictedXmx(state: PackState, deps: PlanCrashFixesDeps): Promise<{ readonly xmxMb: number; readonly rationale: string } | null> {
  const mods: ResolvedMod[] = [];
  let found = 0;
  for (const m of state.mods) {
    let mod: Mod;
    try {
      mod = await deps.provider.getMod(m.projectId ?? m.slug);
      found += 1;
    } catch {
      // Unknown categories take 0002's neutral weight and lower its confidence — the same rule build uses.
      mod = { provider: m.provider, projectId: m.projectId ?? m.slug, slug: m.slug, name: m.name, categories: [] };
    }
    mods.push({ mod, file: predictionFile(m, state), origin: 'requested' });
  }
  if (state.mods.length > 0 && found === 0) return null;
  const report = predictRequirements({ brief: briefFor(state), mods }, { target: 'client' });
  return { xmxMb: report.ram.suggestedXmxMb, rationale: report.ram.rationale };
}

async function fixOutOfMemory(pack: PackSnapshot, deps: PlanCrashFixesDeps): Promise<Answer> {
  const { state, profile } = pack;
  if (!profile) {
    return { status: 'not-fixable', reason: 'This pack has no launch settings (mpa-launch.json) to change. Build it with `mpa build` first.' };
  }
  const figure = await predictedXmx(state, deps);
  if (!figure) {
    return { status: 'not-fixable', reason: "Couldn't reach the mod catalog to work out how much memory this pack needs. Try again later." };
  }
  const capped = deps.maxXmxMb !== undefined && figure.xmxMb > deps.maxXmxMb;
  const to = capped ? deps.maxXmxMb! : figure.xmxMb;
  const current = profile.memory.xmxMb;
  if (current >= to) {
    return {
      status: 'already-fixed',
      message: capped
        ? `Your pack already gives the game ${current} MB, as much as this computer allows (${to} MB).`
        : `Your pack already gives the game ${current} MB, the amount predicted for it (${figure.xmxMb} MB). ` +
          'If it still runs out of memory, the prediction may be low for this pack: fewer heavy mods, or more memory set by hand, can help.',
    };
  }
  return {
    status: 'fixable',
    proposal: {
      kind: 'set-memory',
      summary: `Give the game ${to} MB of memory instead of ${current} MB${capped ? ' (as much as this computer allows)' : ''}.`,
      label: `Fix: give the game ${to} MB of memory`,
      details: `Sets -Xmx${to}m in mpa-launch.json. ${figure.rationale}${capped ? ` The prediction was ${figure.xmxMb} MB; capped at ${to} MB.` : ''}`,
      modChanges: [],
      launchChange: { field: 'memory', from: current, to },
      removesMod: false,
      suspected: false,
      warnings: [],
    },
  };
}

async function answerFor(finding: DiagnosisFinding, pack: PackSnapshot, deps: PlanCrashFixesDeps): Promise<Answer> {
  switch (finding.category) {
    case 'wrong-game-version':
      return fixWrongGameVersion(finding, pack, deps);
    case 'missing-dependency':
      return fixMissingDependency(finding, pack, deps);
    case 'invalid-side':
      return fixInvalidSide(finding, pack, deps);
    case 'mixin-apply':
    case 'generic-mod-exception':
      return fixModError(finding, pack, deps);
    case 'wrong-java':
      return fixWrongJava(finding, pack, deps);
    case 'out-of-memory':
      return fixOutOfMemory(pack, deps);
  }
}

/** Answer every finding of `report` for this pack (FR-1). Reads the catalog; writes nothing. */
export async function planCrashFixes(
  report: DiagnosisReport,
  pack: PackSnapshot,
  deps: PlanCrashFixesDeps,
): Promise<CrashFixPlan> {
  const log = deps.logger?.child({ module: 'crash-fixes' });
  const items: FindingFix[] = [];
  const proposals: CrashFixProposal[] = [];
  for (const [findingIndex, finding] of report.findings.entries()) {
    const ref = { findingIndex, category: finding.category, mods: finding.mods };
    const answer = await answerFor(finding, pack, deps);
    if (answer.status === 'fixable') {
      const proposal: CrashFixProposal = { ...answer.proposal, number: proposals.length + 1, findingIndex, category: finding.category };
      proposals.push(proposal);
      items.push({ ...ref, status: 'fixable', proposal });
    } else if (answer.status === 'already-fixed') {
      items.push({ ...ref, status: 'already-fixed', message: answer.message });
    } else {
      items.push({ ...ref, status: 'not-fixable', reason: answer.reason });
    }
    log?.debug('finding answered', { category: finding.category, status: answer.status });
  }
  log?.info('crash fixes planned', { findings: items.length, proposals: proposals.length });
  return { items, proposals };
}
