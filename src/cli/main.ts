#!/usr/bin/env node
/**
 * The CLI entry — a **thin adapter** over the core/integration layers (Constitution P2).
 * It only parses arguments, calls a capability, and renders the result; it holds no domain
 * logic. Phase 0 ships `help`, `version`, and the read-only `doctor`.
 */
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';

import { isLoaderFamily } from '../core/index.ts';
import { CLI_VERSION, runHelp } from './commands/help.ts';
import { renderDoctor, runDoctor } from './commands/doctor.ts';
import { runDiscoverCli } from './commands/discover.ts';
import { type OrchestrateOptions, runOrchestrateCli } from './commands/orchestrate.ts';
import { type BuildOptions, runBuildCli } from './commands/build.ts';
import { type InstallOptions, runInstallCli } from './commands/install.ts';
import { runHistoryCli, runUndoCli } from './commands/history.ts';
import { runAfterSessionCli, runFitCli, runTuneCli, runUndoGpuCli } from './commands/fit.ts';
import { runTestBootCli } from './commands/testboot.ts';
import type { TestBootFlags } from './commands/testboot-gate.ts';
import { type LaunchCommandOptions, runLaunchCli } from './commands/launch.ts';
import { type LaunchableOptions, runLaunchableCli } from './commands/launchable.ts';
import { type ExportOptions, runExportCli } from './commands/export.ts';
import { type ReleaseOptions, runReleaseCli } from './commands/release.ts';
import { type DiagnoseOptions, runDiagnoseCli } from './commands/diagnose.ts';
import { type DiagnoseFixOptions, parseFixChoice, runDiagnoseFixCli } from './commands/diagnose-fix.ts';
import { type QuestsOptions, runQuestsCli } from './commands/quests.ts';
import { type KubeJsOptions, runKubeJsCli } from './commands/kubejs.ts';
import { type UpdatesOptions, runUpdatesCli } from './commands/updates.ts';
import { type MigrateOptions, runMigrateCli } from './commands/migrate.ts';
import { parseAssistantArgs, runAssistantCli } from './commands/assistant.ts';

/** The test-boot flags shared by `build`, `install` and `kubejs` (spec 0029). */
function testBootFlags(values: {
  readonly 'no-test-boot'?: boolean;
  readonly 'keep-anyway'?: boolean;
  readonly 'test-time-limit'?: string;
}): TestBootFlags {
  const limit = values['test-time-limit'] !== undefined ? Number(values['test-time-limit']) : undefined;
  return {
    ...(values['no-test-boot'] ? { noTestBoot: true } : {}),
    ...(values['keep-anyway'] ? { keepAnyway: true } : {}),
    ...(limit !== undefined && Number.isFinite(limit) && limit > 0 ? { testTimeLimitSec: limit } : {}),
  };
}

/**
 * `diagnose --fix` with no value lists the fixes (spec 0030). `parseArgs` has no optional-value
 * options, so a bare `--fix` (last, or followed by another option) is read as `--fix=list`.
 */
export function withBareFix(args: readonly string[]): string[] {
  return args.map((arg, i) => (arg === '--fix' && (i + 1 >= args.length || args[i + 1]!.startsWith('-')) ? '--fix=list' : arg));
}

/**
 * Run one CLI invocation. A mistyped or misplaced option is a usage error with a plain message and
 * exit code 2, never a stack trace.
 */
export async function run(argv: readonly string[]): Promise<number> {
  try {
    return await runCommand(argv);
  } catch (error) {
    const code = (error as { code?: unknown } | null)?.code;
    if (typeof code === 'string' && code.startsWith('ERR_PARSE_ARGS_')) {
      const message = error instanceof Error ? error.message.split('. ')[0] : String(error);
      process.stderr.write(`mpa ${argv[0] ?? ''}: ${message}. Run \`mpa help\` to see each command's options.\n`);
      return 2;
    }
    throw error;
  }
}

async function runCommand(argv: readonly string[]): Promise<number> {
  const [command, ...rest] = argv;

  if (command === undefined || command === 'help' || command === '--help' || command === '-h') {
    runHelp();
    return 0;
  }

  if (command === 'version' || command === '--version' || command === '-v') {
    process.stdout.write(`${CLI_VERSION}\n`);
    return 0;
  }

  if (command === 'doctor') {
    const { values } = parseArgs({
      args: [...rest],
      options: {
        json: { type: 'boolean', default: false },
        instance: { type: 'string' },
      },
      allowPositionals: false,
    });
    const report = await runDoctor(
      values.instance !== undefined ? { instancePath: values.instance } : {},
    );
    process.stdout.write(renderDoctor(report, { json: values.json === true }));
    return report.checks.some((check) => check.status === 'fail') ? 1 : 0;
  }

  if (command === 'discover') {
    const { values } = parseArgs({
      args: [...rest],
      options: {
        expert: { type: 'boolean', default: false },
      },
      allowPositionals: false,
    });
    return runDiscoverCli({ audienceLevel: values.expert === true ? 'expert' : 'beginner' });
  }

  if (command === 'orchestrate') {
    const { values } = parseArgs({
      args: [...rest],
      options: {
        loader: { type: 'string' },
        'loader-version': { type: 'string' },
        mc: { type: 'string' },
        mods: { type: 'string' },
        recommend: { type: 'boolean', default: false },
        'recommend-limit': { type: 'string' },
        playstyle: { type: 'string' },
        theme: { type: 'string' },
        requirements: { type: 'boolean', default: false },
        side: { type: 'string' },
        shaders: { type: 'boolean', default: false },
        'hd-textures': { type: 'boolean', default: false },
        preflight: { type: 'boolean', default: false },
        instance: { type: 'string' },
      },
      allowPositionals: false,
    });

    if (values.loader === undefined || !isLoaderFamily(values.loader)) {
      process.stderr.write('orchestrate: --loader <neoforge|forge|fabric|quilt> is required.\n');
      return 2;
    }
    if (values.mc === undefined) {
      process.stderr.write('orchestrate: --mc <minecraft-version> is required (e.g. 1.21.1).\n');
      return 2;
    }
    const include = (values.mods ?? '')
      .split(',')
      .map((s) => s.trim())
      .filter((s) => s.length > 0);

    const options: OrchestrateOptions = {
      loader: values.loader,
      ...(values['loader-version'] !== undefined ? { loaderVersion: values['loader-version'] } : {}),
      minecraft: values.mc,
      include,
      recommend: values.recommend === true,
      ...(values['recommend-limit'] !== undefined
        ? { recommendLimit: Number(values['recommend-limit']) }
        : {}),
      ...(values.playstyle !== undefined ? { playstyle: values.playstyle } : {}),
      ...(values.theme !== undefined ? { theme: values.theme } : {}),
      requirements: values.requirements === true,
      ...(values.side === 'server' || values.side === 'client' ? { side: values.side } : {}),
      shaders: values.shaders === true,
      hdTextures: values['hd-textures'] === true,
      preflight: values.preflight === true,
      ...(values.instance !== undefined ? { instancePath: values.instance } : {}),
    };
    return runOrchestrateCli(options);
  }

  if (command === 'build') {
    const { values } = parseArgs({
      args: [...rest],
      options: {
        loader: { type: 'string' },
        'loader-version': { type: 'string' },
        mc: { type: 'string' },
        mods: { type: 'string' },
        recommend: { type: 'boolean', default: false },
        'recommend-limit': { type: 'string' },
        playstyle: { type: 'string' },
        theme: { type: 'string' },
        side: { type: 'string' },
        shaders: { type: 'boolean', default: false },
        'hd-textures': { type: 'boolean', default: false },
        instance: { type: 'string' },
        apply: { type: 'boolean', default: false },
        force: { type: 'boolean', default: false },
        'allow-unsupported': { type: 'boolean', default: false },
        'no-test-boot': { type: 'boolean', default: false },
        'keep-anyway': { type: 'boolean', default: false },
        'test-time-limit': { type: 'string' },
      },
      allowPositionals: false,
    });

    if (values.loader === undefined || !isLoaderFamily(values.loader)) {
      process.stderr.write('build: --loader <neoforge|forge|fabric|quilt> is required.\n');
      return 2;
    }
    if (values.mc === undefined) {
      process.stderr.write('build: --mc <minecraft-version> is required (e.g. 1.21.1).\n');
      return 2;
    }
    if (values.instance === undefined) {
      process.stderr.write('build: --instance <dir> is required (where to build the instance).\n');
      return 2;
    }
    const include = (values.mods ?? '')
      .split(',')
      .map((s) => s.trim())
      .filter((s) => s.length > 0);

    const options: BuildOptions = {
      loader: values.loader,
      ...(values['loader-version'] !== undefined ? { loaderVersion: values['loader-version'] } : {}),
      minecraft: values.mc,
      include,
      recommend: values.recommend === true,
      ...(values['recommend-limit'] !== undefined
        ? { recommendLimit: Number(values['recommend-limit']) }
        : {}),
      ...(values.playstyle !== undefined ? { playstyle: values.playstyle } : {}),
      ...(values.theme !== undefined ? { theme: values.theme } : {}),
      ...(values.side === 'server' || values.side === 'client' ? { side: values.side } : {}),
      shaders: values.shaders === true,
      hdTextures: values['hd-textures'] === true,
      instancePath: values.instance,
      apply: values.apply === true,
      force: values.force === true,
      allowUnsupported: values['allow-unsupported'] === true,
      testBoot: testBootFlags(values),
    };
    return runBuildCli(options);
  }

  if (command === 'install') {
    const { values } = parseArgs({
      args: [...rest],
      options: {
        instance: { type: 'string' },
        from: { type: 'string' },
        apply: { type: 'boolean', default: false },
        force: { type: 'boolean', default: false },
        'no-test-boot': { type: 'boolean', default: false },
        'keep-anyway': { type: 'boolean', default: false },
        'test-time-limit': { type: 'string' },
      },
      allowPositionals: false,
    });

    if (values.instance === undefined) {
      process.stderr.write(
        'install: --instance <dir> is required (the built instance to download jars into).\n',
      );
      return 2;
    }

    const options: InstallOptions = {
      instancePath: values.instance,
      ...(values.from !== undefined ? { from: values.from } : {}),
      apply: values.apply === true,
      force: values.force === true,
      testBoot: testBootFlags(values),
    };
    return runInstallCli(options);
  }

  if (command === 'testboot') {
    const { values } = parseArgs({
      args: [...rest],
      options: {
        instance: { type: 'string' },
        status: { type: 'boolean', default: false },
        consent: { type: 'boolean', default: false },
        yes: { type: 'boolean', default: false },
        withdraw: { type: 'boolean', default: false },
        'time-limit': { type: 'string' },
        'clear-cache': { type: 'boolean', default: false },
      },
      allowPositionals: false,
    });
    return runTestBootCli({
      ...(values.instance !== undefined ? { instancePath: values.instance } : {}),
      status: values.status === true,
      consent: values.consent === true,
      yes: values.yes === true,
      withdraw: values.withdraw === true,
      ...(values['time-limit'] !== undefined ? { timeLimitSec: Number(values['time-limit']) } : {}),
      clearCache: values['clear-cache'] === true,
    });
  }

  if (command === 'history') {
    const { values } = parseArgs({
      args: [...rest],
      options: { instance: { type: 'string' }, json: { type: 'boolean', default: false } },
      allowPositionals: false,
    });
    if (values.instance === undefined) {
      process.stderr.write('history: --instance <dir> is required (the pack whose changes to list).\n');
      return 2;
    }
    return runHistoryCli({ instancePath: values.instance, json: values.json === true });
  }

  if (command === 'undo') {
    const { values } = parseArgs({
      args: [...rest],
      options: {
        instance: { type: 'string' },
        id: { type: 'string' },
        apply: { type: 'boolean', default: false },
        force: { type: 'boolean', default: false },
        json: { type: 'boolean', default: false },
      },
      allowPositionals: false,
    });
    if (values.instance === undefined) {
      process.stderr.write('undo: --instance <dir> is required (the pack to undo a change in).\n');
      return 2;
    }
    return runUndoCli({
      instancePath: values.instance,
      ...(values.id !== undefined ? { id: values.id } : {}),
      apply: values.apply === true,
      force: values.force === true,
      json: values.json === true,
    });
  }

  if (command === 'fit') {
    const { values } = parseArgs({
      args: [...rest],
      options: {
        instance: { type: 'string' },
        'after-session': { type: 'boolean', default: false },
        xmx: { type: 'string' },
        java: { type: 'string' },
        loader: { type: 'string' },
        'loader-version': { type: 'string' },
        mc: { type: 'string' },
        mods: { type: 'string' },
        shaders: { type: 'boolean', default: false },
        json: { type: 'boolean', default: false },
      },
      allowPositionals: false,
    });
    const xmx = values.xmx !== undefined ? Number(values.xmx) : undefined;
    if (xmx !== undefined && !(Number.isInteger(xmx) && xmx > 0)) {
      process.stderr.write('fit: --xmx takes the memory in MB, e.g. --xmx 8192.\n');
      return 2;
    }
    if (values['after-session']) {
      if (values.instance === undefined) {
        process.stderr.write('fit: --after-session needs --instance <dir> (the pack whose last game session to read).\n');
        return 2;
      }
      return runAfterSessionCli({
        instancePath: values.instance,
        ...(values.java !== undefined ? { javaPath: values.java } : {}),
        json: values.json === true,
      });
    }
    let pack: OrchestrateOptions | undefined;
    if (values.mc !== undefined || values.loader !== undefined || values.mods !== undefined) {
      if (values.loader === undefined || !isLoaderFamily(values.loader) || values.mc === undefined) {
        process.stderr.write('fit: sizing a mod list needs --loader <neoforge|forge|fabric|quilt>, --mc <version> and --mods <a,b,...>.\n');
        return 2;
      }
      pack = {
        loader: values.loader,
        ...(values['loader-version'] !== undefined ? { loaderVersion: values['loader-version'] } : {}),
        minecraft: values.mc,
        include: (values.mods ?? '')
          .split(',')
          .map((s) => s.trim())
          .filter((s) => s.length > 0),
        shaders: values.shaders === true,
      };
    }
    return runFitCli({
      ...(values.instance !== undefined ? { instancePath: values.instance } : {}),
      ...(pack ? { pack } : {}),
      ...(xmx !== undefined ? { xmxMb: xmx } : {}),
      ...(values.java !== undefined ? { javaPath: values.java } : {}),
      shaders: values.shaders === true,
      json: values.json === true,
    });
  }

  if (command === 'tune') {
    const { values } = parseArgs({
      args: [...rest],
      options: {
        instance: { type: 'string' },
        java: { type: 'string' },
        gpu: { type: 'boolean', default: false },
        apply: { type: 'boolean', default: false },
        'undo-gpu': { type: 'boolean', default: false },
        force: { type: 'boolean', default: false },
        json: { type: 'boolean', default: false },
      },
      allowPositionals: false,
    });
    if (values['undo-gpu']) {
      return runUndoGpuCli({ apply: values.apply === true, force: values.force === true, json: values.json === true });
    }
    if (values.instance === undefined) {
      process.stderr.write('tune: --instance <dir> is required (the pack to tune).\n');
      return 2;
    }
    return runTuneCli({
      instancePath: values.instance,
      ...(values.java !== undefined ? { javaPath: values.java } : {}),
      gpu: values.gpu === true,
      apply: values.apply === true,
      json: values.json === true,
    });
  }

  if (command === 'launch') {
    const { values } = parseArgs({
      args: [...rest],
      options: {
        instance: { type: 'string' },
        apply: { type: 'boolean', default: false },
        arg: { type: 'string', multiple: true },
        json: { type: 'boolean', default: false },
      },
      allowPositionals: false,
    });

    if (values.instance === undefined) {
      process.stderr.write('launch: --instance <dir> is required (the built instance to launch).\n');
      return 2;
    }

    const programArgs = Array.isArray(values.arg) ? values.arg : [];
    const options: LaunchCommandOptions = {
      instancePath: values.instance,
      apply: values.apply === true,
      ...(programArgs.length > 0 ? { programArgs } : {}),
      json: values.json === true,
    };
    return runLaunchCli(options);
  }

  if (command === 'launchable') {
    const { values } = parseArgs({
      args: [...rest],
      options: {
        instance: { type: 'string' },
        target: { type: 'string' },
        out: { type: 'string' },
        apply: { type: 'boolean', default: false },
        force: { type: 'boolean', default: false },
        'allow-unsupported': { type: 'boolean', default: false },
        json: { type: 'boolean', default: false },
      },
      allowPositionals: false,
    });

    if (values.instance === undefined) {
      process.stderr.write(
        'launchable: --instance <dir> is required (the built instance to hand over).\n',
      );
      return 2;
    }
    if (values.target !== undefined && values.target !== 'prism' && values.target !== 'modrinth-app') {
      process.stderr.write('launchable: --target must be one of prism|modrinth-app.\n');
      return 2;
    }

    const options: LaunchableOptions = {
      instancePath: values.instance,
      target: values.target === 'modrinth-app' ? 'modrinth-app' : 'prism',
      ...(values.out !== undefined ? { out: values.out } : {}),
      apply: values.apply === true,
      force: values.force === true,
      allowUnsupported: values['allow-unsupported'] === true,
      json: values.json === true,
    };
    return runLaunchableCli(options);
  }

  if (command === 'export') {
    const { values } = parseArgs({
      args: [...rest],
      options: {
        loader: { type: 'string' },
        'loader-version': { type: 'string' },
        mc: { type: 'string' },
        mods: { type: 'string' },
        recommend: { type: 'boolean', default: false },
        'recommend-limit': { type: 'string' },
        playstyle: { type: 'string' },
        theme: { type: 'string' },
        format: { type: 'string' },
        name: { type: 'string' },
        'pack-version': { type: 'string' },
        overrides: { type: 'string' },
        out: { type: 'string' },
        apply: { type: 'boolean', default: false },
        force: { type: 'boolean', default: false },
        'allow-unsupported': { type: 'boolean', default: false },
      },
      allowPositionals: false,
    });

    if (values.loader === undefined || !isLoaderFamily(values.loader)) {
      process.stderr.write('export: --loader <neoforge|forge|fabric|quilt> is required.\n');
      return 2;
    }
    if (values.mc === undefined) {
      process.stderr.write('export: --mc <minecraft-version> is required (e.g. 1.21.1).\n');
      return 2;
    }
    if (values.format !== undefined && values.format !== 'mrpack' && values.format !== 'curseforge') {
      process.stderr.write('export: --format must be one of mrpack|curseforge.\n');
      return 2;
    }
    const include = (values.mods ?? '')
      .split(',')
      .map((s) => s.trim())
      .filter((s) => s.length > 0);

    const options: ExportOptions = {
      loader: values.loader,
      ...(values['loader-version'] !== undefined ? { loaderVersion: values['loader-version'] } : {}),
      minecraft: values.mc,
      include,
      recommend: values.recommend === true,
      ...(values['recommend-limit'] !== undefined
        ? { recommendLimit: Number(values['recommend-limit']) }
        : {}),
      ...(values.playstyle !== undefined ? { playstyle: values.playstyle } : {}),
      ...(values.theme !== undefined ? { theme: values.theme } : {}),
      format: values.format === 'curseforge' ? 'curseforge' : 'mrpack',
      ...(values.name !== undefined ? { name: values.name } : {}),
      ...(values['pack-version'] !== undefined ? { packVersion: values['pack-version'] } : {}),
      ...(values.overrides !== undefined ? { overrides: values.overrides } : {}),
      ...(values.out !== undefined ? { out: values.out } : {}),
      apply: values.apply === true,
      force: values.force === true,
      allowUnsupported: values['allow-unsupported'] === true,
    };
    return runExportCli(options);
  }

  if (command === 'release') {
    const { values } = parseArgs({
      args: [...rest],
      options: {
        loader: { type: 'string' },
        'loader-version': { type: 'string' },
        mc: { type: 'string' },
        mods: { type: 'string' },
        recommend: { type: 'boolean', default: false },
        'recommend-limit': { type: 'string' },
        playstyle: { type: 'string' },
        theme: { type: 'string' },
        format: { type: 'string' },
        name: { type: 'string' },
        'pack-version': { type: 'string' },
        from: { type: 'string' },
        'release-date': { type: 'string' },
        overrides: { type: 'string' },
        out: { type: 'string' },
        apply: { type: 'boolean', default: false },
        force: { type: 'boolean', default: false },
        'allow-unsupported': { type: 'boolean', default: false },
      },
      allowPositionals: false,
    });

    if (values.loader === undefined || !isLoaderFamily(values.loader)) {
      process.stderr.write('release: --loader <neoforge|forge|fabric|quilt> is required.\n');
      return 2;
    }
    if (values.mc === undefined) {
      process.stderr.write('release: --mc <minecraft-version> is required (e.g. 1.21.1).\n');
      return 2;
    }
    if (values.format !== undefined && values.format !== 'mrpack' && values.format !== 'curseforge') {
      process.stderr.write('release: --format must be one of mrpack|curseforge.\n');
      return 2;
    }
    const include = (values.mods ?? '')
      .split(',')
      .map((s) => s.trim())
      .filter((s) => s.length > 0);

    const options: ReleaseOptions = {
      loader: values.loader,
      ...(values['loader-version'] !== undefined ? { loaderVersion: values['loader-version'] } : {}),
      minecraft: values.mc,
      include,
      recommend: values.recommend === true,
      ...(values['recommend-limit'] !== undefined
        ? { recommendLimit: Number(values['recommend-limit']) }
        : {}),
      ...(values.playstyle !== undefined ? { playstyle: values.playstyle } : {}),
      ...(values.theme !== undefined ? { theme: values.theme } : {}),
      format: values.format === 'curseforge' ? 'curseforge' : 'mrpack',
      ...(values.name !== undefined ? { name: values.name } : {}),
      ...(values['pack-version'] !== undefined ? { packVersion: values['pack-version'] } : {}),
      ...(values.from !== undefined ? { from: values.from } : {}),
      ...(values['release-date'] !== undefined ? { releaseDate: values['release-date'] } : {}),
      ...(values.overrides !== undefined ? { overrides: values.overrides } : {}),
      ...(values.out !== undefined ? { out: values.out } : {}),
      apply: values.apply === true,
      force: values.force === true,
      allowUnsupported: values['allow-unsupported'] === true,
    };
    return runReleaseCli(options);
  }

  if (command === 'diagnose') {
    const { values } = parseArgs({
      args: withBareFix(rest),
      options: {
        instance: { type: 'string' },
        crash: { type: 'string' },
        log: { type: 'string' },
        mclogs: { type: 'boolean', default: false },
        json: { type: 'boolean', default: false },
        mc: { type: 'string' },
        loader: { type: 'string' },
        fix: { type: 'string' },
        apply: { type: 'boolean', default: false },
        'no-test-boot': { type: 'boolean', default: false },
        'keep-anyway': { type: 'boolean', default: false },
        'test-time-limit': { type: 'string' },
      },
      allowPositionals: false,
    });

    if (values.instance === undefined) {
      process.stderr.write('diagnose: --instance <dir> is required (the instance to inspect).\n');
      return 2;
    }
    if (values.loader !== undefined && !isLoaderFamily(values.loader)) {
      process.stderr.write('diagnose: --loader must be one of neoforge|forge|fabric|quilt.\n');
      return 2;
    }

    // Spec 0030: `--fix` lists fixes, `--fix <n|n,m|all>` previews them, `--apply` applies them.
    const fix = values.fix !== undefined ? parseFixChoice(values.fix) : undefined;
    if (fix === null) {
      process.stderr.write('diagnose: --fix takes a fix number, numbers like 1,3, or "all" (or nothing, to list them).\n');
      return 2;
    }
    if (values.apply && (fix === undefined || fix === 'list')) {
      process.stderr.write('diagnose: --apply needs --fix <n|all> to say which fix to apply. Run with --fix first to list them.\n');
      return 2;
    }
    if (fix !== undefined) {
      if (values.mclogs) {
        process.stderr.write('diagnose: --mclogs is not used with --fix; run them separately.\n');
        return 2;
      }
      const options: DiagnoseFixOptions = {
        instancePath: values.instance,
        ...(values.crash !== undefined ? { crashPath: values.crash } : {}),
        ...(values.log !== undefined ? { logPath: values.log } : {}),
        ...(values.mc !== undefined ? { minecraft: values.mc } : {}),
        ...(values.loader !== undefined && isLoaderFamily(values.loader) ? { loader: values.loader } : {}),
        json: values.json === true,
        fix,
        apply: values.apply === true,
        testBoot: testBootFlags(values),
      };
      return runDiagnoseFixCli(options);
    }

    const options: DiagnoseOptions = {
      instancePath: values.instance,
      ...(values.crash !== undefined ? { crashPath: values.crash } : {}),
      ...(values.log !== undefined ? { logPath: values.log } : {}),
      mclogs: values.mclogs === true,
      json: values.json === true,
      ...(values.mc !== undefined ? { minecraft: values.mc } : {}),
      ...(values.loader !== undefined && isLoaderFamily(values.loader)
        ? { loader: values.loader }
        : {}),
    };
    return runDiagnoseCli(options);
  }

  if (command === 'quests') {
    const { values } = parseArgs({
      args: [...rest],
      options: {
        instance: { type: 'string' },
        def: { type: 'string' },
        describe: { type: 'string' },
        attempts: { type: 'string' },
        namespaces: { type: 'string' },
        apply: { type: 'boolean', default: false },
        force: { type: 'boolean', default: false },
        json: { type: 'boolean', default: false },
      },
      allowPositionals: false,
    });

    if (values.instance === undefined) {
      process.stderr.write('quests: --instance <dir> is required (where to write the quests).\n');
      return 2;
    }
    if (values.def === undefined && values.describe === undefined) {
      process.stderr.write('quests: one of --def <file> or --describe "<text>" is required.\n');
      return 2;
    }
    if (values.def !== undefined && values.describe !== undefined) {
      process.stderr.write('quests: use only one of --def or --describe.\n');
      return 2;
    }
    const namespaces = (values.namespaces ?? '')
      .split(',')
      .map((s) => s.trim())
      .filter((s) => s.length > 0);

    const options: QuestsOptions = {
      instancePath: values.instance,
      ...(values.def !== undefined ? { defPath: values.def } : {}),
      ...(values.describe !== undefined ? { describe: values.describe } : {}),
      ...(values.attempts !== undefined ? { attempts: Number(values.attempts) } : {}),
      ...(namespaces.length > 0 ? { namespaces } : {}),
      apply: values.apply === true,
      force: values.force === true,
      json: values.json === true,
    };
    return runQuestsCli(options);
  }

  if (command === 'kubejs') {
    const { values } = parseArgs({
      args: [...rest],
      options: {
        instance: { type: 'string' },
        def: { type: 'string' },
        describe: { type: 'string' },
        attempts: { type: 'string' },
        quests: { type: 'string' },
        namespaces: { type: 'string' },
        apply: { type: 'boolean', default: false },
        force: { type: 'boolean', default: false },
        json: { type: 'boolean', default: false },
        'no-test-boot': { type: 'boolean', default: false },
        'keep-anyway': { type: 'boolean', default: false },
        'test-time-limit': { type: 'string' },
      },
      allowPositionals: false,
    });

    if (values.instance === undefined) {
      process.stderr.write('kubejs: --instance <dir> is required (where to write the scripts).\n');
      return 2;
    }
    if (values.def === undefined && values.describe === undefined) {
      process.stderr.write('kubejs: one of --def <file> or --describe "<text>" is required.\n');
      return 2;
    }
    if (values.def !== undefined && values.describe !== undefined) {
      process.stderr.write('kubejs: use only one of --def or --describe.\n');
      return 2;
    }
    const namespaces = (values.namespaces ?? '')
      .split(',')
      .map((s) => s.trim())
      .filter((s) => s.length > 0);

    const options: KubeJsOptions = {
      instancePath: values.instance,
      ...(values.def !== undefined ? { defPath: values.def } : {}),
      ...(values.describe !== undefined ? { describe: values.describe } : {}),
      ...(values.attempts !== undefined ? { attempts: Number(values.attempts) } : {}),
      ...(values.quests !== undefined ? { questsPath: values.quests } : {}),
      ...(namespaces.length > 0 ? { namespaces } : {}),
      apply: values.apply === true,
      force: values.force === true,
      json: values.json === true,
      testBoot: testBootFlags(values),
    };
    return runKubeJsCli(options);
  }

  if (command === 'updates') {
    const { values } = parseArgs({
      args: [...rest],
      options: {
        loader: { type: 'string' },
        'loader-version': { type: 'string' },
        mc: { type: 'string' },
        mods: { type: 'string' },
        side: { type: 'string' },
        json: { type: 'boolean', default: false },
      },
      allowPositionals: false,
    });

    if (values.loader === undefined || !isLoaderFamily(values.loader)) {
      process.stderr.write('updates: --loader <neoforge|forge|fabric|quilt> is required.\n');
      return 2;
    }
    if (values.mc === undefined) {
      process.stderr.write('updates: --mc <minecraft-version> is required (e.g. 1.21.1).\n');
      return 2;
    }
    const include = (values.mods ?? '')
      .split(',')
      .map((s) => s.trim())
      .filter((s) => s.length > 0);

    const options: UpdatesOptions = {
      loader: values.loader,
      ...(values['loader-version'] !== undefined ? { loaderVersion: values['loader-version'] } : {}),
      minecraft: values.mc,
      include,
      ...(values.side === 'server' || values.side === 'client' ? { side: values.side } : {}),
      json: values.json === true,
    };
    return runUpdatesCli(options);
  }

  if (command === 'migrate') {
    const { values } = parseArgs({
      args: [...rest],
      options: {
        loader: { type: 'string' },
        'loader-version': { type: 'string' },
        'from-mc': { type: 'string' },
        'to-mc': { type: 'string' },
        'to-loader': { type: 'string' },
        'to-loader-version': { type: 'string' },
        mods: { type: 'string' },
        side: { type: 'string' },
        json: { type: 'boolean', default: false },
      },
      allowPositionals: false,
    });

    if (values.loader === undefined || !isLoaderFamily(values.loader)) {
      process.stderr.write('migrate: --loader <neoforge|forge|fabric|quilt> is required (current loader).\n');
      return 2;
    }
    if (values['from-mc'] === undefined) {
      process.stderr.write('migrate: --from-mc <minecraft-version> is required (current version).\n');
      return 2;
    }
    if (values['to-mc'] === undefined) {
      process.stderr.write('migrate: --to-mc <minecraft-version> is required (target version).\n');
      return 2;
    }
    if (values['to-loader'] !== undefined && !isLoaderFamily(values['to-loader'])) {
      process.stderr.write('migrate: --to-loader must be one of neoforge|forge|fabric|quilt.\n');
      return 2;
    }
    const include = (values.mods ?? '')
      .split(',')
      .map((s) => s.trim())
      .filter((s) => s.length > 0);

    const options: MigrateOptions = {
      loader: values.loader,
      ...(values['loader-version'] !== undefined ? { loaderVersion: values['loader-version'] } : {}),
      fromMinecraft: values['from-mc'],
      toMinecraft: values['to-mc'],
      ...(values['to-loader-version'] !== undefined ? { toLoaderVersion: values['to-loader-version'] } : {}),
      ...(values['to-loader'] !== undefined && isLoaderFamily(values['to-loader'])
        ? { toLoader: values['to-loader'] }
        : {}),
      include,
      ...(values.side === 'server' || values.side === 'client' ? { side: values.side } : {}),
      json: values.json === true,
    };
    return runMigrateCli(options);
  }

  if (command === 'assistant') {
    return runAssistantCli(parseAssistantArgs(rest));
  }

  runHelp();
  process.stderr.write(`\nUnknown command: ${command}\n`);
  return 2;
}

// Only run when invoked directly (not when imported by a test). Compare via pathToFileURL so the
// guard holds across platforms (Windows paths + relative argv would never match a raw `file://`+path).
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  run(process.argv.slice(2))
    .then((code) => {
      process.exitCode = code;
    })
    .catch((error: unknown) => {
      // Users get the message; the stack only when asked for (MPA_DEBUG=1).
      const detail =
        error instanceof Error ? (process.env.MPA_DEBUG ? (error.stack ?? error.message) : error.message) : String(error);
      process.stderr.write(`${detail}\n`);
      process.exitCode = 1;
    });
}
