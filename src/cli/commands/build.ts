/**
 * The `build` command (spec 0008) — assemble a resolved pack into an importable instance and apply
 * the predicted Java + `-Xmx`, writing **only** through the guarded `InstanceFs`.
 *
 * A **thin adapter** (Constitution P2): it resolves the set (orchestration), predicts requirements,
 * assembles the build, and renders the plan; the safety contract (dry-run by default, backup before
 * write, path-escape refusal) lives in the core/ports, not here. Dry-run is the default — files are
 * written only with `--apply` (and `--force` is additionally required to overwrite existing files).
 */
import {
  type InstanceFs,
  type JarTransport,
  type LoaderVersionProvider,
  type MachineProbe,
  type ModSourceProvider,
  type PackFormat,
  type RequirementsTarget,
  type TestBootResult,
  EXIT_BLOCKED,
  assembleBuild,
  applyInstall,
  blockingIssues,
  capXmxToBudget,
  isBlocked,
  planDownload,
  planInstall,
  predictRequirements,
  renderBlockedReport,
  renderBuildPlan,
  renderBuildResult,
  renderOverrideNotice,
  resolveModpack,
  withUnsupportedInstanceMarker,
} from '../../core/index.ts';
import { createModrinthProvider } from '../../integration/modrinth/index.ts';
import { createOfficialLoaderVersions } from '../../integration/loader-versions/official-loader-versions.ts';
import { GuardedInstanceFs } from '../../integration/instance-fs/index.ts';
import { PackwizFormat } from '../../integration/packwiz/index.ts';
import { createJarTransport } from '../../integration/download/index.ts';
import { NodeMachineProbe } from '../../integration/machine/index.ts';
import { briefFromOptions, type OrchestrateOptions } from './orchestrate.ts';
import { type GateStep, type TestBootFlags, type TestBootPorts, testBootStep } from './testboot-gate.ts';
import { realTestBootPorts } from './testboot-ports.ts';

export interface BuildOptions extends OrchestrateOptions {
  /** Where to build the instance (required). */
  readonly instancePath: string;
  /** Write the plan to disk (default false = dry-run). */
  readonly apply?: boolean;
  /** Required in addition to --apply when the plan overwrites existing files. */
  readonly force?: boolean;
  /**
   * Expert escape hatch (spec 0023 FR-3): build a pack with known-blocking issues anyway. The
   * instance is stamped UNSUPPORTED and may not launch.
   */
  readonly allowUnsupported?: boolean;
  /** Test-boot choices (spec 0029). */
  readonly testBoot?: TestBootFlags;
}

/** Ports the build needs; injectable so the command is testable without real disk/network. */
export interface BuildPorts {
  readonly loaderVersions?: LoaderVersionProvider;
  readonly packFormat: PackFormat;
  readonly instanceFs: InstanceFs;
  /**
   * When present (with `transport`), the request is test-booted before anything is written: the
   * new pack description plus the jars `install` would write, together (spec 0029 FR-1).
   */
  readonly testBoot?: TestBootPorts;
  readonly transport?: JarTransport;
  /**
   * When present, the written `-Xmx` never exceeds what this machine can give (spec 0027 FR-8):
   * total memory minus the OS reserve and Java's own overhead.
   */
  readonly machine?: MachineProbe;
}

/** Structured outcome for a GUI (spec 0022 FR-2): facts it cannot recover from rendered text. */
export interface BuildRunDetail {
  /** The test boot that ran before the apply (spec 0029). */
  readonly testBoot?: TestBootResult;
  /** True once the build was written. */
  readonly applied?: boolean;
  /** Whether the plan replaces existing files, so a GUI asks for the overwrite tick only then (FR-6). */
  readonly destructive?: boolean;
}

/** Resolve → predict → assemble → plan → (optionally) apply. Returns a process exit code. */
export async function runBuild(
  options: BuildOptions,
  provider: ModSourceProvider,
  ports: BuildPorts,
  write: (text: string) => void,
  onDetail?: (detail: BuildRunDetail) => void,
): Promise<number> {
  const brief = briefFromOptions(options);
  const result = await resolveModpack(
    brief,
    {
      include: options.include,
      ...(options.recommend ? { recommend: true } : {}),
      ...(options.recommendLimit !== undefined ? { recommendLimit: options.recommendLimit } : {}),
    },
    provider,
    ports.loaderVersions ? { loaderVersions: ports.loaderVersions } : {},
  );

  const blocked = isBlocked(result.issues);
  const override = options.allowUnsupported === true;

  // The distribution gate (spec 0023): a set with unresolved/incompatible issues is not
  // materialized at all unless the expert flag is given, and then only as UNSUPPORTED.
  if (blocked && !override) {
    write(renderBlockedReport(result.issues, { command: 'build', verb: 'built' }));
    return EXIT_BLOCKED;
  }
  if (blocked) write(renderOverrideNotice(result.issues, { verb: 'building' }));

  const nonBlocking = result.issues.length - blockingIssues(result.issues).length;
  if (nonBlocking > 0) {
    write(
      `⚠ ${nonBlocking} mod(s) could not be checked (catalog lookup failed); ` +
        `building anyway. Run 'orchestrate' to inspect.\n`,
    );
  }

  const target: RequirementsTarget = options.side === 'server' ? 'server' : 'client';
  let report = predictRequirements(result.modpack, {
    target,
    flags: { shaders: options.shaders === true, hdTextures: options.hdTextures === true },
  });
  if (ports.machine && target === 'client') {
    // Spec 0027 FR-8: never write a heap above what this PC can give.
    const machine = await ports.machine.read();
    const cap = capXmxToBudget(report.ram.suggestedXmxMb, machine.totalRamMb);
    if (cap.capped) {
      write(
        `ℹ Memory set to ${cap.xmxMb} MB instead of ${report.ram.suggestedXmxMb} MB: that is the most this PC can give ` +
          `(see 'mpa fit').${report.ram.minMb > cap.budgetMb ? ` The pack needs at least ${report.ram.minMb} MB, so it may not run here.` : ''}\n`,
      );
      report = {
        ...report,
        ram: {
          ...report.ram,
          suggestedXmxMb: cap.xmxMb,
          rationale: `${report.ram.rationale} Capped to ${cap.xmxMb} MB, what this PC can give (spec 0027).`,
        },
      };
    }
  }

  const assembled = assembleBuild(result.packState, report, ports.packFormat);
  const artifacts = blocked
    ? withUnsupportedInstanceMarker(assembled, result.issues, { command: 'build' })
    : assembled;

  // Read-only probe: which target files already exist (drives destructive classification, FR-6).
  const existing: string[] = [];
  for (const file of artifacts.files) {
    if ((await ports.instanceFs.readText(options.instancePath, file.relPath)) !== null) {
      existing.push(file.relPath);
    }
  }

  const plan = planInstall(artifacts, options.instancePath, ports.instanceFs, existing);
  write(renderBuildPlan(plan, { applying: options.apply === true }));

  if (!options.apply) {
    onDetail?.({ destructive: plan.destructive });
    return 0; // dry-run by default (AC-3)
  }

  if (plan.destructive && options.force !== true) {
    write(
      'Refusing to overwrite existing files without --force. ' +
        'Review the plan above, then re-run with --apply --force.\n',
    );
    return 1;
  }

  let gate: GateStep | undefined;
  if (ports.testBoot && ports.transport) {
    // The request is "this pack": its description and the jars that make it loadable, tested
    // together, before either is written (spec 0029 FR-1). Only the description is written here;
    // `install` writes the same jars next and reuses this boot's result.
    const jars = await planDownload(result.packState, options.instancePath, ports.transport, ports.instanceFs);
    if (jars.hasFailures) {
      write(`⚠ ${jars.entries.filter((e) => e.status === 'failed').length} jar(s) could not be fetched; the test boot runs without them.\n`);
    }
    gate = await testBootStep({
      ports: ports.testBoot,
      instanceFs: ports.instanceFs,
      gameDir: options.instancePath,
      changes: [...plan.changePlan.changes, ...jars.changePlan.changes],
      profile: plan.launchProfile,
      state: result.packState,
      flags: options.testBoot ?? {},
      write,
    });
    if (!gate.apply) {
      onDetail?.({ testBoot: gate.result, applied: false, destructive: plan.destructive });
      return 1; // the test failed: nothing was written (spec 0029 FR-1)
    }
  }

  const applyResult = await applyInstall(plan, ports.instanceFs, {
    confirm: true,
    ...(gate?.record ? { testBoot: gate.record } : {}),
  });
  write(renderBuildResult(applyResult));
  onDetail?.({ applied: applyResult.applied, destructive: plan.destructive, ...(gate ? { testBoot: gate.result } : {}) });
  return applyResult.applied ? 0 : 1;
}

/** Wire the real Modrinth provider + packwiz format + guarded instance FS for terminal use. */
export async function runBuildCli(options: BuildOptions): Promise<number> {
  return runBuild(
    options,
    createModrinthProvider(),
    {
      packFormat: new PackwizFormat(),
      instanceFs: new GuardedInstanceFs(),
      loaderVersions: createOfficialLoaderVersions(),
      testBoot: realTestBootPorts(),
      transport: createJarTransport(),
      machine: new NodeMachineProbe({ readGpus: false }),
    },
    (text) => process.stdout.write(text),
  );
}
