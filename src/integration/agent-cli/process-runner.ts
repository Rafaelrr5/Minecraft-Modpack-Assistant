/**
 * Run a sign-in-based agent CLI (Claude Code, Codex) as a **bounded child process** (spec 0031).
 *
 * Safety rules every caller relies on:
 *  - **No shell, ever.** `spawn(executable, args)` with an argument array; the caller resolves the
 *    real executable (never a `.cmd` shim), so user text is never parsed by `cmd.exe` or `sh`. User
 *    text travels on **stdin** only.
 *  - **Bounded.** A wall-clock timeout and a combined stdout+stderr byte cap; on either, or when the
 *    caller aborts, the whole process tree is killed (`taskkill /T` on Windows, the process group
 *    elsewhere) and the run is rejected.
 *  - Output is returned to the adapter, never logged here (it can echo the transcript).
 */
import { spawn } from 'node:child_process';

export interface RunOptions {
  /** Written to the child's stdin, then stdin is closed. */
  readonly stdin: string;
  /** The child's complete environment (the caller has already stripped what must not pass). */
  readonly env: Record<string, string | undefined>;
  readonly cwd?: string;
  readonly timeoutMs: number;
  /** Cap on stdout + stderr together; exceeding it kills the run. */
  readonly maxOutputBytes: number;
  /** Aborting kills the process tree and rejects with reason `cancelled`. */
  readonly signal?: AbortSignal;
}

export interface RunResult {
  readonly exitCode: number | null;
  readonly stdout: string;
  readonly stderr: string;
}

/** The injectable seam: adapters take one of these so tests never start a real process. */
export type ProcessRunner = (executable: string, args: readonly string[], options: RunOptions) => Promise<RunResult>;

export type CliRunFailure = 'timeout' | 'output-limit' | 'cancelled' | 'not-started';

export class CliRunError extends Error {
  readonly reason: CliRunFailure;

  constructor(reason: CliRunFailure, message: string) {
    super(message);
    this.name = 'CliRunError';
    this.reason = reason;
  }
}

function killTree(pid: number | undefined): void {
  if (pid === undefined) return;
  try {
    if (process.platform === 'win32') {
      spawn('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }).on('error', () => {});
    } else {
      process.kill(-pid, 'SIGKILL');
    }
  } catch {
    // Already gone.
  }
}

/** The real runner: `child_process.spawn` with `shell: false`. */
export const spawnProcess: ProcessRunner = (executable, args, options) =>
  new Promise<RunResult>((resolve, reject) => {
    const child = spawn(executable, [...args], {
      cwd: options.cwd,
      env: options.env as NodeJS.ProcessEnv,
      shell: false,
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
      // Own process group on POSIX so the whole tree can be killed at once.
      detached: process.platform !== 'win32',
    });

    const out: Buffer[] = [];
    const err: Buffer[] = [];
    let size = 0;
    let failure: CliRunError | undefined;
    let settled = false;

    const finish = (result: RunResult | CliRunError): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      options.signal?.removeEventListener('abort', onAbort);
      if (result instanceof CliRunError) reject(result);
      else resolve(result);
    };
    const stop = (reason: CliRunFailure, message: string): void => {
      if (failure) return;
      failure = new CliRunError(reason, message);
      killTree(child.pid);
      // Never hang on a child that ignores the kill: settle anyway shortly after.
      setTimeout(() => finish(failure as CliRunError), 5000).unref();
    };
    const onAbort = (): void => stop('cancelled', 'The request was cancelled.');
    const timer = setTimeout(
      () => stop('timeout', `No answer within ${Math.round(options.timeoutMs / 1000)} seconds.`),
      options.timeoutMs,
    );
    if (options.signal?.aborted) onAbort();
    else options.signal?.addEventListener('abort', onAbort, { once: true });

    const collect = (sink: Buffer[]) => (chunk: Buffer) => {
      size += chunk.length;
      if (size > options.maxOutputBytes) stop('output-limit', 'The answer was larger than allowed.');
      else sink.push(chunk);
    };
    child.stdout.on('data', collect(out));
    child.stderr.on('data', collect(err));
    child.on('error', (error) => {
      // Spawn failure (e.g. the executable vanished): there may be no `close` event.
      if (child.pid === undefined) finish(new CliRunError('not-started', error.message));
    });
    child.on('close', (code) => {
      finish(
        failure ?? {
          exitCode: code,
          stdout: Buffer.concat(out).toString('utf8'),
          stderr: Buffer.concat(err).toString('utf8'),
        },
      );
    });
    // The child may exit before reading stdin (EPIPE); its exit code tells the story.
    child.stdin.on('error', () => {});
    child.stdin.end(options.stdin, 'utf8');
  });
