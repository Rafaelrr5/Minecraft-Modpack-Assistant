/**
 * The isolated test area (spec 0029 FR-3, FR-6): a real byte copy of the user's game folder with the
 * request applied, the pinned helper mod added and a few headless-friendly options set — all in the
 * runner's own cache. The user's folder is only ever read.
 *
 * Kept free of process/network code so it is unit-tested with temp folders (Constitution P3).
 */
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { copyFile, mkdir, readFile, readdir, rm, rmdir, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';

import type { FileChange } from '../../core/ports/instance-fs.ts';

/** Top-level entries of the game folder never copied into a test area (worlds, history, old logs). */
export const SKIPPED_TOP_LEVEL: readonly string[] = [
  '.mpa-backups',
  'saves',
  'logs',
  'crash-reports',
  'screenshots',
  'backups',
];

/** `options.txt` keys forced in the copy so nothing waits for a click or a focused window. */
export const HEADLESS_OPTIONS: Readonly<Record<string, string>> = {
  onboardAccessibility: 'false',
  pauseOnLostFocus: 'false',
  narrator: '0',
};

/** A relative path that would leave its root, or is not a plain relative path. */
export class AreaPathError extends Error {
  constructor(relPath: string, why: string) {
    super(`refused path "${relPath}": ${why}`);
    this.name = 'AreaPathError';
  }
}

/**
 * Normalise a game-folder-relative path to forward slashes and refuse anything that is absolute,
 * has a drive letter, is empty, or climbs out with `..`.
 */
export function normalizeRelPath(relPath: string): string {
  if (typeof relPath !== 'string' || relPath.trim() === '') throw new AreaPathError(String(relPath), 'empty');
  if (relPath.includes('\0')) throw new AreaPathError(relPath, 'contains a NUL byte');
  const slashed = relPath.replace(/\\/g, '/');
  if (slashed.startsWith('/') || /^[A-Za-z]:/.test(slashed)) throw new AreaPathError(relPath, 'absolute path');
  const parts: string[] = [];
  for (const part of slashed.split('/')) {
    if (part === '' || part === '.') continue;
    if (part === '..') throw new AreaPathError(relPath, 'climbs out of the folder');
    parts.push(part);
  }
  if (parts.length === 0) throw new AreaPathError(relPath, 'names the folder itself');
  return parts.join('/');
}

/** Resolve `relPath` under `root`, refusing any result that is not strictly inside `root`. */
export function resolveInside(root: string, relPath: string): string {
  const norm = normalizeRelPath(relPath);
  const base = path.resolve(root);
  const full = path.resolve(base, ...norm.split('/'));
  const rel = path.relative(base, full);
  if (rel === '' || rel.startsWith('..') || path.isAbsolute(rel)) throw new AreaPathError(relPath, 'escapes the folder');
  return full;
}

function samePath(a: string, b: string, caseInsensitive: boolean): boolean {
  return caseInsensitive ? a.toLowerCase() === b.toLowerCase() : a === b;
}

export interface CopyOptions {
  /** Game-folder-relative paths (files or folders) to leave out. */
  readonly exclude: readonly string[];
  /** Compare names case-insensitively (default: on Windows). */
  readonly caseInsensitive?: boolean;
}

export interface CopyReport {
  readonly filesCopied: number;
  readonly bytesCopied: number;
  /** Relative paths not copied because they are links to folders (never followed, never linked). */
  readonly skippedLinks: readonly string[];
}

/**
 * Copy `src` into `dest` as real files. Skips {@link SKIPPED_TOP_LEVEL} and `exclude`. Links to files
 * are copied by content; links to folders are skipped (no link to the user's files may exist in the
 * area, and following them risks cycles).
 */
export async function copyGameDir(src: string, dest: string, options: CopyOptions): Promise<CopyReport> {
  const ci = options.caseInsensitive ?? process.platform === 'win32';
  const excluded = options.exclude.map((p) => normalizeRelPath(p));
  const isExcluded = (rel: string): boolean => excluded.some((e) => samePath(e, rel, ci));
  const skippedLinks: string[] = [];
  let filesCopied = 0;
  let bytesCopied = 0;

  const walk = async (relDir: string): Promise<void> => {
    const absDir = relDir === '' ? src : path.join(src, ...relDir.split('/'));
    const entries = await readdir(absDir, { withFileTypes: true });
    const outDir = relDir === '' ? dest : path.join(dest, ...relDir.split('/'));
    await mkdir(outDir, { recursive: true });
    for (const entry of entries) {
      const rel = relDir === '' ? entry.name : `${relDir}/${entry.name}`;
      if (relDir === '' && SKIPPED_TOP_LEVEL.some((s) => samePath(s, entry.name, ci))) continue;
      if (isExcluded(rel)) continue;
      const abs = path.join(absDir, entry.name);
      let isDir = entry.isDirectory();
      let isFile = entry.isFile();
      if (entry.isSymbolicLink()) {
        const target = await stat(abs).catch(() => null);
        if (target === null || target.isDirectory()) {
          skippedLinks.push(rel);
          continue;
        }
        isDir = false;
        isFile = target.isFile();
      }
      if (isDir) {
        await walk(rel);
      } else if (isFile) {
        const out = path.join(outDir, entry.name);
        // copyFile writes a new, independent file (never a hard link); it follows file links by content.
        await copyFile(abs, out);
        bytesCopied += (await stat(out)).size;
        filesCopied += 1;
      }
    }
  };
  await walk('');
  return { filesCopied, bytesCopied, skippedLinks };
}

/** SHA-256 hex of a file, streamed. */
export async function sha256File(file: string): Promise<string> {
  return hashFile(file, 'sha256');
}

/** Hex digest of a file with any Node hash algorithm, streamed. */
export async function hashFile(file: string, algorithm: string): Promise<string> {
  const hash = createHash(algorithm);
  await new Promise<void>((resolve, reject) => {
    const s = createReadStream(file);
    s.on('data', (c) => hash.update(c));
    s.on('error', reject);
    s.on('end', () => resolve());
  });
  return hash.digest('hex');
}

/**
 * Apply the request's changes to the area. Paths are relative to the game folder; `copy` reads its
 * source from the user's game folder (read-only) and refuses it when the bytes no longer match.
 */
export async function applyChanges(area: string, gameDir: string, changes: readonly FileChange[]): Promise<void> {
  // Validate every path first so a bad plan leaves the area untouched.
  for (const c of changes) {
    resolveInside(area, c.relPath);
    if (c.kind === 'copy') resolveInside(gameDir, c.fromRelPath);
  }
  for (const c of changes) {
    const target = resolveInside(area, c.relPath);
    switch (c.kind) {
      case 'write':
        await mkdir(path.dirname(target), { recursive: true });
        await writeFile(target, c.contents, 'utf8');
        break;
      case 'write-bytes':
        await mkdir(path.dirname(target), { recursive: true });
        await writeFile(target, c.contents);
        break;
      case 'delete':
        await rm(target, { force: true });
        break;
      case 'copy': {
        const from = resolveInside(gameDir, c.fromRelPath);
        const actual = await sha256File(from);
        if (actual !== c.sha256.toLowerCase()) {
          throw new Error(`copy source ${c.fromRelPath} changed (sha256 ${actual}, expected ${c.sha256})`);
        }
        await mkdir(path.dirname(target), { recursive: true });
        await copyFile(from, target);
        const copied = await sha256File(target);
        if (copied !== actual) throw new Error(`copy of ${c.fromRelPath} did not match its source`);
        break;
      }
      case 'remove-dir':
        // rmdir (not rm -r) only removes an empty folder; a non-empty or missing one is left alone.
        await rmdir(target).catch(() => undefined);
        break;
    }
  }
}

/** Merge {@link HEADLESS_OPTIONS} into the area's `options.txt` (creating it when absent). */
export async function writeHeadlessOptions(area: string): Promise<void> {
  const file = path.join(area, 'options.txt');
  const existing = await readFile(file, 'utf8').catch(() => '');
  const eol = existing.includes('\r\n') ? '\r\n' : '\n';
  const lines = existing === '' ? [] : existing.split(/\r?\n/);
  if (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();
  const pending = new Map(Object.entries(HEADLESS_OPTIONS));
  const out = lines.map((line) => {
    const idx = line.indexOf(':');
    if (idx <= 0) return line;
    const key = line.slice(0, idx);
    const value = pending.get(key);
    if (value === undefined) return line;
    pending.delete(key);
    return `${key}:${value}`;
  });
  for (const [k, v] of pending) out.push(`${k}:${v}`);
  await writeFile(file, out.join(eol) + eol, 'utf8');
}

/** Every file under `root` as forward-slash relative paths, sorted. */
export async function listFiles(root: string): Promise<string[]> {
  const out: string[] = [];
  const walk = async (rel: string): Promise<void> => {
    const abs = rel === '' ? root : path.join(root, ...rel.split('/'));
    for (const e of await readdir(abs, { withFileTypes: true })) {
      const r = rel === '' ? e.name : `${rel}/${e.name}`;
      if (e.isDirectory()) await walk(r);
      else if (e.isFile()) out.push(r);
    }
  };
  await walk('');
  return out.sort();
}

export interface FingerprintInput {
  readonly minecraftVersion: string;
  readonly loader: { readonly family: string; readonly version: string };
  readonly jvmArgs: readonly string[];
  /** Pinned helper build — its file is left out of the walk, its pin goes in here. */
  readonly helperSha256?: string;
}

/**
 * SHA-256 over the area's content (sorted relative path + content hash of every file, minus
 * `ignore`) and the launch settings. Same bytes and settings → same value.
 */
export async function fingerprintArea(
  area: string,
  input: FingerprintInput,
  ignore: readonly string[] = [],
): Promise<string> {
  const h = createHash('sha256');
  h.update(
    JSON.stringify({
      v: 1,
      mc: input.minecraftVersion,
      loader: `${input.loader.family}@${input.loader.version}`,
      jvm: input.jvmArgs,
      helper: input.helperSha256 ?? null,
    }),
  );
  for (const rel of await listFiles(area)) {
    if (ignore.includes(rel)) continue;
    h.update(`\n${rel}\0${await sha256File(path.join(area, ...rel.split('/')))}`);
  }
  return h.digest('hex');
}

export interface BuildAreaInput {
  readonly gameDir: string;
  readonly changes: readonly FileChange[];
  readonly exclude: readonly string[];
  /** Where the copy goes (must not exist yet or be empty). */
  readonly areaDir: string;
  /** The verified helper jar to add to `mods/`, with the file name to use. */
  readonly helper?: { readonly path: string; readonly fileName: string };
}

export interface BuiltArea extends CopyReport {
  /** Area-relative path of the helper jar (left out of the fingerprint). */
  readonly helperRelPath?: string;
}

/** FR-6 steps in order: copy (skipping worlds/history/excluded) → apply changes → helper → options. */
export async function buildTestArea(input: BuildAreaInput): Promise<BuiltArea> {
  const gameStat = await stat(input.gameDir).catch((e: NodeJS.ErrnoException) => {
    if (e.code === 'ENOENT') return null;
    throw e;
  });
  if (gameStat !== null && !gameStat.isDirectory()) throw new Error(`not a folder: ${input.gameDir}`);
  // A first build creates the game folder: the area then starts empty and holds only the request.
  const report: CopyReport =
    gameStat === null
      ? (await mkdir(input.areaDir, { recursive: true }), { filesCopied: 0, bytesCopied: 0, skippedLinks: [] })
      : await copyGameDir(input.gameDir, input.areaDir, { exclude: input.exclude });
  // A left-out file must stay out even when the request itself adds it (a build adds its jars), so the
  // exclusion applies to the changes as well as to the copy (FR-15).
  const ci = process.platform === 'win32';
  const excluded = input.exclude.map((p) => normalizeRelPath(p));
  const kept = input.changes.filter((c) => !excluded.some((e) => samePath(e, normalizeRelPath(c.relPath), ci)));
  await applyChanges(input.areaDir, input.gameDir, kept);
  let helperRelPath: string | undefined;
  if (input.helper) {
    helperRelPath = `mods/${input.helper.fileName}`;
    const target = resolveInside(input.areaDir, helperRelPath);
    await mkdir(path.dirname(target), { recursive: true });
    await copyFile(input.helper.path, target);
  }
  await writeHeadlessOptions(input.areaDir);
  return { ...report, ...(helperRelPath ? { helperRelPath } : {}) };
}
