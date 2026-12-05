/**
 * The `testboot` command (spec 0029): turn test boots on or off, see their settings, clear their
 * downloads, or test the current pack without changing it (FR-8, FR-11, FR-17).
 *
 *   mpa testboot --status
 *   mpa testboot --consent            show what turning test boots on means
 *   mpa testboot --consent --yes      turn them on (remembered)
 *   mpa testboot --withdraw           turn them off
 *   mpa testboot --time-limit <s>     set the boot time limit (0 = automatic)
 *   mpa testboot --clear-cache        remove every test-boot download and test area
 *   mpa testboot --instance <dir>     test the pack now; writes nothing to it
 *
 * A thin adapter (Constitution P2): the decisions live in the core gate.
 */
import {
  type InstanceFs,
  type PackFormat,
  type PackState,
  type TestBootResult,
  type TestBootSettings,
} from '../../core/index.ts';
import { GuardedInstanceFs } from '../../integration/instance-fs/index.ts';
import { PackwizFormat } from '../../integration/packwiz/index.ts';
import { type TestBootPorts, readLaunchProfile, testBootStep } from './testboot-gate.ts';
import { realTestBootPorts } from './testboot-ports.ts';

export interface TestBootCommandOptions {
  readonly instancePath?: string;
  readonly status?: boolean;
  readonly consent?: boolean;
  readonly yes?: boolean;
  readonly withdraw?: boolean;
  /** Seconds; 0 clears the setting (automatic, size-based). */
  readonly timeLimitSec?: number;
  readonly clearCache?: boolean;
}

export interface TestBootCommandPorts extends TestBootPorts {
  readonly instanceFs: InstanceFs;
  readonly packFormat: PackFormat;
}

/** The consent text (FR-8, AC-15): three points, all confirmed together, with where files go. */
export function consentText(cacheDir: string): string {
  return [
  'Turning on test boots means:',
  '  1. Before each change that alters what your game loads, the assistant starts your pack on this',
  '     computer, without a window, to check it reaches a world. This runs the pack\'s mods, as',
  '     playing would, automatically.',
  '  2. It downloads the Minecraft game files from Mojang and runs them without signing in. This is',
  '     only for people who own Minecraft: Java Edition.',
  '  3. It needs about 1 GB of downloads per Minecraft version (plus about 100 MB once for the test',
  '     tool), and some free disk space for each test.',
  `     They are stored in: ${cacheDir}`,
  'No account, password or launcher file is used or read.',
  ].join('\n');
}

/** Structured outcome for the desktop (spec 0022 parity). */
export interface TestBootCommandDetail {
  readonly consent: boolean;
  readonly timeLimitSec?: number;
  readonly result?: TestBootResult;
  readonly freedBytes?: number;
  /** The consent text, when it was shown (desktop shows the same words, spec 0022 parity). */
  readonly consentText?: string;
}

export async function runTestBootCommand(
  options: TestBootCommandOptions,
  ports: TestBootCommandPorts,
  write: (text: string) => void,
  onDetail?: (detail: TestBootCommandDetail) => void,
): Promise<number> {
  const settings = await ports.settings.read();

  if (options.consent) {
    if (!options.yes) {
      const text = consentText(ports.runner.cacheLocation());
      write(`${text}\n\nIf you own Minecraft and agree to all three, run: mpa testboot --consent --yes\n`);
      onDetail?.({ consent: settings.consent !== undefined, consentText: text });
      return 0;
    }
    await ports.settings.write({ ...settings, consent: { givenAt: new Date().toISOString() } });
    write('Test boots are on. Changes that alter what your game loads are now tested before they are kept.\n');
    onDetail?.({ consent: true });
    return 0;
  }

  if (options.withdraw) {
    const rest: TestBootSettings = settings.timeLimitSec !== undefined ? { timeLimitSec: settings.timeLimitSec } : {};
    await ports.settings.write(rest);
    write('Test boots are off. Changes are applied without a test (and say "not tested").\n');
    onDetail?.({ consent: false });
    return 0;
  }

  if (options.timeLimitSec !== undefined) {
    if (!Number.isFinite(options.timeLimitSec) || options.timeLimitSec < 0) {
      write('testboot: --time-limit takes a number of seconds (0 = automatic).\n');
      return 2;
    }
    const rest: TestBootSettings = settings.consent ? { consent: settings.consent } : {};
    const next: TestBootSettings =
      options.timeLimitSec === 0 ? rest : { ...rest, timeLimitSec: Math.round(options.timeLimitSec) };
    await ports.settings.write(next);
    write(
      options.timeLimitSec === 0
        ? 'Test-boot time limit: automatic (grows with the pack\'s size, at least 5 minutes).\n'
        : `Test-boot time limit: ${Math.round(options.timeLimitSec)} s.\n`,
    );
    onDetail?.({ consent: settings.consent !== undefined, ...(next.timeLimitSec ? { timeLimitSec: next.timeLimitSec } : {}) });
    return 0;
  }

  if (options.clearCache) {
    const { freedBytes } = await ports.runner.clearCache();
    write(`Removed test-boot downloads and test areas: ${(freedBytes / 1024 ** 2).toFixed(0)} MB freed.\n`);
    onDetail?.({ consent: settings.consent !== undefined, freedBytes });
    return 0;
  }

  if (options.instancePath !== undefined) {
    let state: PackState | undefined;
    try {
      state = await ports.packFormat.readPack(options.instancePath);
    } catch {
      state = undefined; // names fall back to file names
    }
    const step = await testBootStep({
      ports,
      instanceFs: ports.instanceFs,
      gameDir: options.instancePath,
      changes: [],
      profile: await readLaunchProfile(ports.instanceFs, options.instancePath),
      ...(state ? { state } : {}),
      flags: {},
      onDemand: true,
      write,
    });
    onDetail?.({ consent: settings.consent !== undefined, result: step.result });
    const ok = step.result.outcome === 'passed' || step.result.outcome === 'partial';
    return ok ? 0 : 1;
  }

  // --status (the default)
  write(
    [
      `Test boots: ${settings.consent ? `on (since ${settings.consent.givenAt})` : 'off — turn on with `mpa testboot --consent`'}`,
      `Time limit: ${settings.timeLimitSec ? `${settings.timeLimitSec} s` : 'automatic (at least 5 minutes, grows with the pack)'}`,
      'Proven for: Fabric packs on Windows (spec 0029).',
    ].join('\n') + '\n',
  );
  onDetail?.({ consent: settings.consent !== undefined, ...(settings.timeLimitSec ? { timeLimitSec: settings.timeLimitSec } : {}) });
  return 0;
}

export async function runTestBootCli(options: TestBootCommandOptions): Promise<number> {
  return runTestBootCommand(
    options,
    { ...realTestBootPorts(), instanceFs: new GuardedInstanceFs(), packFormat: new PackwizFormat() },
    (text) => process.stdout.write(text),
  );
}
