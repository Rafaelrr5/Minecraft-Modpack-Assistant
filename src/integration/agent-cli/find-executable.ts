/**
 * Find the real executable of an agent CLI on `PATH` (spec 0031), so it can be started **without a
 * shell**. On Windows, npm installs a `.cmd` shim that Node can only run through `cmd.exe` (Node
 * refuses `.cmd` without `shell` since the 2024 batch-file fix), and `cmd.exe` would re-parse every
 * argument. So we look for the `.exe` first and, when only an npm shim is on `PATH`, follow it to the
 * native binary the package ships — the same location the package's own launcher uses
 * (docs/DOMAIN-KNOWLEDGE.md §12.3). Nothing found → `undefined` ("not installed").
 */
import { existsSync } from 'node:fs';
import * as path from 'node:path';

export type AgentCliName = 'claude' | 'codex';

/** Read an env var case-insensitively (Windows spells it `Path`). */
function envValue(env: Record<string, string | undefined>, name: string): string | undefined {
  const key = Object.keys(env).find((k) => k.toUpperCase() === name);
  return key === undefined ? undefined : env[key];
}

/** Native binaries an npm-installed shim in `dir` points at (Windows only). */
function npmShimTargets(name: AgentCliName, dir: string, arch: string): string[] {
  const join = path.win32.join;
  const modules = join(dir, 'node_modules');
  if (name === 'claude') return [join(modules, '@anthropic-ai', 'claude-code', 'bin', 'claude.exe')];
  const triple = arch === 'arm64' ? 'aarch64-pc-windows-msvc' : 'x86_64-pc-windows-msvc';
  const pkg = arch === 'arm64' ? 'codex-win32-arm64' : 'codex-win32-x64';
  const tail = [pkg, 'vendor', triple, 'bin', 'codex.exe'];
  return [
    join(modules, '@openai', 'codex', 'node_modules', '@openai', ...tail),
    join(modules, '@openai', ...tail),
  ];
}

export interface FindCliOptions {
  readonly env?: Record<string, string | undefined>;
  readonly platform?: NodeJS.Platform;
  readonly arch?: string;
  readonly exists?: (file: string) => boolean;
}

export function findAgentCli(name: AgentCliName, options: FindCliOptions = {}): string | undefined {
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const exists = options.exists ?? existsSync;
  const windows = platform === 'win32';
  const join = windows ? path.win32.join : path.posix.join;
  const dirs = (envValue(env, 'PATH') ?? '').split(windows ? ';' : ':').filter((d) => d.trim() !== '');
  for (const dir of dirs) {
    if (!windows) {
      const candidate = join(dir, name);
      if (exists(candidate)) return candidate;
      continue;
    }
    const exe = join(dir, `${name}.exe`);
    if (exists(exe)) return exe;
    if (exists(join(dir, `${name}.cmd`))) {
      const target = npmShimTargets(name, dir, options.arch ?? process.arch).find((p) => exists(p));
      if (target !== undefined) return target;
    }
  }
  return undefined;
}
