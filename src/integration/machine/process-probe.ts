/**
 * {@link ProcessProbe}: is a program running? (spec 0027 FR-6 — Prism Launcher keeps an instance's
 * settings in memory and writes them back when the game stops, so the assistant must not edit them
 * while it runs; DOMAIN-KNOWLEDGE §11.7 [S34]).
 *
 * Windows: `tasklist /FO CSV /NH` (image names). Elsewhere: `ps -A -o comm=`. A check that cannot
 * run answers `unknown`, and callers treat that as "maybe running" (Constitution P4: when unsure,
 * stop).
 */
import path from 'node:path';

import type { ProcessProbe } from '../../core/ports/machine.ts';
import { type CommandRunner, execCommand } from './run.ts';

/** Prism Launcher's program names (its build names the binary `prismlauncher` [S34]). */
export const PRISM_PROCESS_NAMES: readonly string[] = ['prismlauncher.exe', 'prismlauncher'];

export class OsProcessProbe implements ProcessProbe {
  readonly #platform: NodeJS.Platform;
  readonly #run: CommandRunner;

  constructor(options: { readonly platform?: NodeJS.Platform; readonly run?: CommandRunner } = {}) {
    this.#platform = options.platform ?? process.platform;
    this.#run = options.run ?? execCommand;
  }

  async isRunning(imageNames: readonly string[]): Promise<boolean | 'unknown'> {
    const wanted = new Set(imageNames.map((n) => n.toLowerCase()));
    if (this.#platform === 'win32') {
      const result = await this.#run('tasklist.exe', ['/FO', 'CSV', '/NH']);
      if (result.code !== 0) return 'unknown';
      for (const line of result.stdout.split(/\r?\n/)) {
        const name = /^"([^"]+)"/.exec(line)?.[1]?.toLowerCase();
        if (name !== undefined && wanted.has(name)) return true;
      }
      return false;
    }
    const result = await this.#run('ps', ['-A', '-o', 'comm=']);
    if (result.code !== 0) return 'unknown';
    return result.stdout
      .split(/\r?\n/)
      .map((l) => path.basename(l.trim()).toLowerCase())
      .some((name) => wanted.has(name));
  }
}
