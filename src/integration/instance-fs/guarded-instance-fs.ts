/**
 * The guarded implementation of {@link InstanceFs} — the single safe path to a user's game
 * instance (Constitution P4).
 *
 * Guarantees enforced here:
 *  - **Detection is read-only.** `detectInstance` only probes; it never writes.
 *  - **Dry-run by default.** `apply` refuses unless `confirm === true`, returning the plan
 *    reason instead of mutating anything.
 *  - **Backup before write.** When confirmed, every existing target is copied into the backup
 *    directory *before* any write/delete happens (a two-pass apply).
 *  - **No path escape.** Reads, changes and backup destinations are checked against
 *    canonical roots, including symbolic links and Windows junctions.
 *
 * Path checks are not an atomic sandbox against concurrent hostile filesystem replacement
 * or hard-link aliasing (spec 0003 FR-9).
 */
import { createHash } from 'node:crypto';
import { constants, createReadStream } from 'node:fs';
import {
  access,
  copyFile,
  lstat,
  mkdir,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
  rmdir,
  stat,
  writeFile,
} from 'node:fs/promises';
import type { Dirent } from 'node:fs';
import * as path from 'node:path';
import { pipeline } from 'node:stream/promises';

import {
  CHANGE_ENTRY_FILE,
  CHANGE_ENTRY_SCHEMA,
  HISTORY_DIR,
  type ChangeEntry,
  type ChangeFileRecord,
  type FileState,
} from '../../core/ports/instance-fs.ts';
import type {
  ApplyOptions,
  ApplyResult,
  ChangePlan,
  FileChange,
  InstanceFs,
  InstanceInfo,
} from '../../core/ports/instance-fs.ts';
import type { Logger } from '../../core/ports/logger.ts';
import { noopLogger } from '../logging/console-logger.ts';

async function exists(p: string): Promise<boolean> {
  try {
    await access(p);
    return true;
  } catch {
    return false;
  }
}

function errorCode(error: unknown): string | undefined {
  return (error as NodeJS.ErrnoException | undefined)?.code;
}

/** SHA-256 (hex) of a buffer. */
function sha256Of(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

/** Streamed SHA-256 (hex) of a file; `null` when nothing exists at that path. */
async function sha256File(file: string): Promise<string | null> {
  const hash = createHash('sha256');
  try {
    await pipeline(createReadStream(file), hash);
  } catch (error) {
    const code = errorCode(error);
    if (code === 'ENOENT' || code === 'ENOTDIR') return null;
    throw error;
  }
  return hash.digest('hex');
}

/** Forward-slash, normalized instance-relative path (for history records and reserved checks). */
function toRecordPath(relPath: string): string {
  return path.posix.normalize(relPath.replace(/\\/g, '/')).replace(/^\.\//, '');
}

/** True for paths only the seam itself may write: the history folder and the entry file name. */
function isReservedPath(relPath: string): boolean {
  const normalized = toRecordPath(relPath).toLowerCase();
  return (
    normalized === HISTORY_DIR ||
    normalized.startsWith(`${HISTORY_DIR}/`) ||
    normalized === CHANGE_ENTRY_FILE
  );
}

/** Write JSON through a temp file + rename, so a crash can never leave a truncated entry. */
async function writeJsonAtomically(file: string, value: unknown): Promise<void> {
  const tmp = `${file}.tmp`;
  await writeFile(tmp, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
  await rename(tmp, file);
}

/**
 * Replace `target` in one step: produce the new bytes in an exclusively created temp file beside it,
 * then rename over it (atomic on the same volume). A failure removes only a temp file this call
 * created — an existing file with the temp's name is never touched.
 */
async function replaceAtomically(
  target: string,
  changeId: string,
  produce: (tmp: string) => Promise<void>,
): Promise<void> {
  await mkdir(path.dirname(target), { recursive: true });
  const tmp = `${target}.${changeId}.mpa-tmp`;
  try {
    await produce(tmp);
    await rename(tmp, target);
  } catch (error) {
    if (errorCode(error) !== 'EEXIST') await rm(tmp, { force: true }).catch(() => undefined);
    throw error;
  }
}

function isWithin(root: string, target: string): boolean {
  const relative = path.relative(root, target);
  return relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative);
}

/** Resolve an explicitly selected root, including a missing suffix for new builds. */
async function canonicalRoot(root: string): Promise<string> {
  try {
    await lstat(root);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    const parent = path.dirname(root);
    if (parent === root) throw error;
    return path.join(await canonicalRoot(parent), path.basename(root));
  }
  // Outside the catch: dangling links must not be mistaken for missing directories.
  return realpath(root);
}

/** Check each existing component; a missing suffix is safe only after its ancestors. */
async function containedPath(root: string, target: string, label: string): Promise<string> {
  const refuse = () => new Error(`Refusing path outside the ${label}: ${target}`);
  if (!isWithin(root, target)) throw refuse();
  const parts = path.relative(root, target).split(path.sep).filter(Boolean);
  let current = root;
  for (const [index, part] of parts.entries()) {
    current = path.join(current, part);
    try {
      await lstat(current);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      return path.join(current, ...parts.slice(index + 1));
    }
    current = await realpath(current);
    if (!isWithin(root, current)) throw refuse();
  }
  return current;
}

async function instancePath(instanceDir: string, relPath: string): Promise<string> {
  const base = path.resolve(instanceDir);
  const target = path.resolve(base, relPath);
  if (!isWithin(base, target)) {
    throw new Error(`Refusing path outside the instance directory: ${relPath}`);
  }
  const root = await canonicalRoot(base);
  return containedPath(root, path.resolve(root, path.relative(base, target)), 'instance directory');
}

export interface GuardedInstanceFsOptions {
  readonly logger?: Logger;
  /** Timestamp source for default backup-dir naming; injectable for tests. */
  readonly now?: () => string;
}

export class GuardedInstanceFs implements InstanceFs {
  readonly #log: Logger;
  readonly #now: () => string;

  constructor(options: GuardedInstanceFsOptions = {}) {
    this.#log = options.logger ?? noopLogger;
    this.#now = options.now ?? (() => new Date().toISOString().replace(/[:.]/g, '-'));
  }

  async detectInstance(dir: string): Promise<InstanceInfo | null> {
    try {
      const s = await stat(dir);
      if (!s.isDirectory()) return null;
    } catch {
      return null;
    }
    const [hasMods, hasConfig, hasOptionsTxt, hasVersions] = await Promise.all([
      exists(path.join(dir, 'mods')),
      exists(path.join(dir, 'config')),
      exists(path.join(dir, 'options.txt')),
      exists(path.join(dir, 'versions')),
    ]);
    const looksLikeInstance = hasMods || hasOptionsTxt || hasVersions;
    this.#log.debug('detected instance', { dir, looksLikeInstance });
    return {
      path: path.resolve(dir),
      hasMods,
      hasConfig,
      hasOptionsTxt,
      hasVersions,
      looksLikeInstance,
    };
  }

  async readText(instanceDir: string, relPath: string): Promise<string | null> {
    const target = await instancePath(instanceDir, relPath);
    try {
      return await readFile(target, 'utf8');
    } catch {
      return null; // absent or unreadable — caller treats as "no data"
    }
  }

  async readBytes(instanceDir: string, relPath: string): Promise<Uint8Array | null> {
    const target = await instancePath(instanceDir, relPath);
    try {
      return await readFile(target); // no encoding → raw bytes (Buffer is a Uint8Array)
    } catch {
      return null; // absent or unreadable — caller treats as "no data"
    }
  }

  async hashFile(instanceDir: string, relPath: string): Promise<string | null> {
    let target: string;
    try {
      target = await instancePath(instanceDir, relPath);
    } catch (error) {
      // A parent component is a regular file (Linux/macOS report ENOTDIR while Windows reports
      // ENOENT): nothing can exist at this path, so it is absent — the same answer on every OS.
      if (errorCode(error) === 'ENOTDIR') return null;
      throw error;
    }
    return sha256File(target);
  }

  async listFiles(instanceDir: string, relDir?: string): Promise<string[]> {
    // Canonicalize the root first: on Windows an 8.3 short path (`RAFAEL~1`) resolves to its long
    // form, and comparing a resolved child against an unresolved root would reject everything.
    const root = await canonicalRoot(path.resolve(instanceDir));
    const start = relDir === undefined ? root : await instancePath(root, relDir);
    const out: string[] = [];

    const walk = async (dir: string): Promise<void> => {
      let names: Dirent[];
      try {
        names = await readdir(dir, { withFileTypes: true });
      } catch {
        return; // unreadable directory — reported as absent, never fatal (read-only probe)
      }
      for (const dirent of names) {
        const child = path.join(dir, dirent.name);
        let resolved: string;
        try {
          // Resolve the entry itself: a symlink/junction escaping the instance is skipped, not
          // followed (same rule as reads — Constitution P4).
          resolved = await realpath(child);
        } catch {
          continue;
        }
        if (!isWithin(root, resolved)) continue;

        let entry;
        try {
          entry = await stat(resolved);
        } catch {
          continue;
        }
        if (entry.isDirectory()) {
          await walk(resolved);
        } else if (entry.isFile()) {
          out.push(path.relative(root, resolved).split(path.sep).join('/'));
        }
      }
    };

    await walk(start);
    out.sort();
    return out;
  }

  plan(instanceDir: string, changes: readonly FileChange[]): ChangePlan {
    // Pure: building a plan performs no I/O. Callers review it before applying.
    return { instanceDir, changes };
  }

  async apply(plan: ChangePlan, options: ApplyOptions): Promise<ApplyResult> {
    if (options.confirm !== true) {
      const reason =
        'Confirmation required: apply is dry-run by default (Constitution P4). ' +
        'Re-run with confirm=true to apply, after reviewing the plan.';
      this.#log.info('apply refused — dry-run by default', {
        instanceDir: plan.instanceDir,
        changes: plan.changes.length,
      });
      return { applied: false, written: [], reason };
    }

    const base = path.resolve(plan.instanceDir);
    const root = await canonicalRoot(base);

    // The history folder is written only by this seam (spec 0028 FR-11), and one plan may not name
    // a file twice in different letter case (it would be one file on Windows and macOS).
    const seen = new Set<string>();
    for (const change of plan.changes) {
      if (isReservedPath(change.relPath)) {
        throw new Error(`Refusing to write into the change history (${HISTORY_DIR}): ${change.relPath}`);
      }
      const key = toRecordPath(change.relPath).toLowerCase();
      if (seen.has(key)) {
        throw new Error(`Refusing a plan that names the same file twice (letter case aside): ${change.relPath}`);
      }
      seen.add(key);
    }

    // Validate every target, and every copy source (hash included), before creating anything.
    const targets = [];
    for (const change of plan.changes) {
      const target = await instancePath(base, change.relPath);
      let source: string | undefined;
      if (change.kind === 'copy') {
        source = await instancePath(base, change.fromRelPath);
        const actual = await sha256File(source);
        if (actual !== change.sha256) {
          throw new Error(
            `Refusing: ${change.fromRelPath} ${actual === null ? 'is missing' : 'changed'} since this ` +
              'change was planned. Nothing was written.',
          );
        }
      }
      targets.push({ change, target, source });
    }

    // Claim the backup folder. Default: an exclusive mkdir per id, so two applies started at the
    // same instant can never share a folder (spec 0028 AC-12).
    let backupRoot: string;
    let backupPath: string;
    let changeId: string;
    if (options.backupDir !== undefined) {
      const requested = path.resolve(options.backupDir);
      backupRoot = isWithin(base, requested)
        ? await instancePath(base, path.relative(base, requested))
        : await canonicalRoot(requested);
      backupPath = options.backupDir;
      changeId = path.basename(requested);
      await mkdir(backupRoot, { recursive: true });
    } else {
      const historyRoot = await instancePath(base, HISTORY_DIR);
      await mkdir(historyRoot, { recursive: true });
      const stamp = this.#now();
      for (let n = 1; ; n += 1) {
        const id = n === 1 ? stamp : `${stamp}-${n}`;
        const candidate = await instancePath(base, `${HISTORY_DIR}/${id}`);
        try {
          await mkdir(candidate);
        } catch (error) {
          if (errorCode(error) === 'EEXIST' && n < 1000) continue;
          throw error;
        }
        backupRoot = candidate;
        backupPath = path.join(base, HISTORY_DIR, id);
        changeId = id;
        break;
      }
    }

    const entries = [];
    for (const { change, target, source } of targets) {
      const relative = path.relative(base, path.resolve(base, change.relPath));
      const dest = await containedPath(backupRoot, path.resolve(backupRoot, relative), 'backup directory');
      entries.push({ change, target, source, dest });
    }

    // Folders the writes will create (recorded so undo can remove them again), deepest first.
    const createdDirs = new Set<string>();
    for (const { change } of entries) {
      if (change.kind === 'delete' || change.kind === 'remove-dir') continue;
      for (let dir = path.posix.dirname(toRecordPath(change.relPath)); dir !== '.'; dir = path.posix.dirname(dir)) {
        if (!(await exists(path.join(base, dir)))) createdDirs.add(dir);
      }
    }

    // Pass 1 — back up every existing target BEFORE writing anything, and record its hash.
    const files: ChangeFileRecord[] = [];
    for (const { change, target, dest } of entries) {
      await containedPath(root, target, 'instance directory');
      await containedPath(backupRoot, dest, 'backup directory');
      if (change.kind === 'remove-dir') continue;
      let before: FileState = { present: false };
      if (await exists(target)) {
        await mkdir(path.dirname(dest), { recursive: true });
        await copyFile(target, dest);
        const sha256 = await sha256File(dest);
        if (sha256 !== null) before = { present: true, sha256 };
      }
      const after: FileState =
        change.kind === 'write'
          ? { present: true, sha256: sha256Of(Buffer.from(change.contents, 'utf8')) }
          : change.kind === 'write-bytes'
            ? { present: true, sha256: sha256Of(change.contents) }
            : change.kind === 'copy'
              ? { present: true, sha256: change.sha256 }
              : { present: false };
      files.push({ relPath: toRecordPath(change.relPath), before, after });
    }

    const entryFile = path.join(backupRoot, CHANGE_ENTRY_FILE);
    const entry: ChangeEntry = {
      schema: CHANGE_ENTRY_SCHEMA,
      id: changeId,
      createdAt: new Date().toISOString(),
      label: options.label ?? 'change',
      status: 'applying',
      files,
      createdDirs: [...createdDirs].sort((a, b) => b.split('/').length - a.split('/').length || a.localeCompare(b)),
      ...(options.testBoot ? { testBoot: options.testBoot } : {}),
    };
    await writeJsonAtomically(entryFile, entry);

    // Pass 2 — apply the changes; each file is replaced in one step (spec 0028 FR-12).
    const written: string[] = [];
    try {
      for (const { change, target, source } of entries) {
        await containedPath(root, target, 'instance directory');
        if (change.kind === 'write') {
          const bytes = Buffer.from(change.contents, 'utf8');
          await replaceAtomically(target, changeId, (tmp) => writeFile(tmp, bytes, { flag: 'wx' }));
        } else if (change.kind === 'write-bytes') {
          await replaceAtomically(target, changeId, (tmp) => writeFile(tmp, change.contents, { flag: 'wx' }));
        } else if (change.kind === 'copy') {
          const from = source as string;
          await replaceAtomically(target, changeId, (tmp) => copyFile(from, tmp, constants.COPYFILE_EXCL));
        } else if (change.kind === 'remove-dir') {
          try {
            await rmdir(target);
          } catch (error) {
            const code = errorCode(error);
            // Not empty, already gone or not a folder: leave it exactly as it is.
            if (code !== 'ENOTEMPTY' && code !== 'EEXIST' && code !== 'ENOENT' && code !== 'ENOTDIR') {
              throw error;
            }
          }
        } else {
          // Validate the referent, but unlink a final link rather than deleting its referent.
          const original = path.resolve(base, change.relPath);
          await instancePath(base, change.relPath);
          const parent = await instancePath(base, path.relative(base, path.dirname(original)));
          await rm(path.join(parent, path.basename(original)), { force: true });
        }
        written.push(change.relPath);
      }
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      throw new Error(
        `Change ${changeId} was interrupted after ${written.length} of ${entries.length} step(s): ${detail}. ` +
          'Every file is either as it was or as planned. To go back, run ' +
          `\`mpa undo --instance ${plan.instanceDir} --id ${changeId} --apply\`.`,
        { cause: error },
      );
    }

    await writeJsonAtomically(entryFile, { ...entry, status: 'applied' });

    this.#log.info('apply complete', { backupPath: backupRoot, written: written.length, changeId });
    return { applied: true, backupPath, written, changeId };
  }
}
