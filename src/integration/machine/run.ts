/**
 * A small, injectable way to run an operating-system tool (spec 0027): argument arrays only, never a
 * shell string; no window; bounded time and output. Values that must not become part of a command
 * line (e.g. a registry value name) travel in extra environment variables. Tests pass a fake.
 */
import { execFile } from 'node:child_process';

export interface RunResult {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
}

export interface RunOptions {
  /** Extra environment variables for the child (added to the current environment). */
  readonly env?: Readonly<Record<string, string>>;
}

export type CommandRunner = (file: string, args: readonly string[], options?: RunOptions) => Promise<RunResult>;

/** The real runner: `execFile` (no shell), hidden window, 20 s and 4 MB limits. */
export const execCommand: CommandRunner = (file, args, options = {}) =>
  new Promise((resolve) => {
    execFile(
      file,
      [...args],
      {
        windowsHide: true,
        timeout: 20_000,
        maxBuffer: 4 * 1024 * 1024,
        encoding: 'utf8',
        shell: false,
        ...(options.env ? { env: { ...process.env, ...options.env } } : {}),
      },
      (error, stdout, stderr) => {
        const code = error === null ? 0 : typeof error.code === 'number' ? error.code : 1;
        resolve({ code, stdout: String(stdout), stderr: String(stderr) });
      },
    );
  });
