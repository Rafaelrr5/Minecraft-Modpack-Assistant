/**
 * HeadlessMC adapter for the {@link TestBootRunner} port (spec 0029, ADR 0011).
 *
 * - Runner + helper mod: fetched on demand into the cache and checked against the SHA-256 pins in
 *   `pins.ts` before first use; a mismatching file is deleted and never run (FR-11).
 * - Game, library and loader files: HeadlessMC downloads them and checks Mojang's/Fabric's sha1 *while
 *   downloading*, but trusts any file already on disk (see `verifyGameFiles`). So after `prepare` we
 *   re-check every client jar, library, logging config, asset index and asset object against the
 *   hashes in the version JSONs / asset index, delete any mismatch, and record a size+mtime stamp so
 *   later runs only re-hash what changed.
 * - Isolation (FR-6): HeadlessMC and the game run with `HMC_FILES_LOCATION` and every home/appdata/temp
 *   variable pointed into the cache, set for the child process only. The user's game folder is only read.
 * - Limits (FR-9, FR-10): hard time limit, fatal log lines, cancel; the whole process tree is killed and
 *   any java process still naming this boot is found and killed afterwards.
 */
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { StringDecoder } from 'node:string_decoder';
import { once } from 'node:events';

import type {
  NotAvailableReason,
  RunnerAvailability,
  TestBootGame,
  TestBootRequest,
  TestBootRun,
  TestBootRunner,
} from '../../core/ports/test-boot-runner.ts';
import {
  HEADLESSMC_VERSION,
  HELPER_PINS,
  RUNNER_PINS,
  helperPinFor,
  runnerPinFor,
  type HelperPin,
  type RunnerPin,
} from './pins.ts';
import { defaultSettingsFile } from './settings-store.ts';
import { buildTestArea, fingerprintArea, hashFile, sha256File } from './test-area.ts';

/** The helper mod's line once it has entered a world and is about to quit (spike 2026-12-04). */
export const SUCCESS_MARKER = 'Successfully finished.';
/** Bounded in-memory log tail handed back in `TestBootRun.logText`. */
export const LOG_TAIL_CHARS = 256 * 1024;
/** Boots kept per instance (FR-11). */
export const EVIDENCE_KEEP = 10;
/** After a fatal line, give the game this long to write its crash report before killing it. */
export const FATAL_GRACE_MS = 2000;
/**
 * ESTIMATE of the game files for one Minecraft version when none are cached: measured about 0.9 GB for
 * 1.21.1 (assets 829 MB + libraries 66 MB, DOMAIN-KNOWLEDGE §10). Not measured for other versions.
 */
export const GAME_FILES_ESTIMATE_BYTES = 900_000_000;
const PREPARE_TIMEOUT_MS = 30 * 60_000;
const PREPARE_LOCK_WAIT_MS = 30 * 60_000;
const USER_AGENT = 'minecraft-modpack-assistant/0.1.0 (+https://github.com/Rafaelrr5/Minecraft-Modpack-Assistant)';
const RESULT_SCHEMA = 'mpa-testboot-result/1';

// ---------------------------------------------------------------------------------------------------
// Paths

/** Default cache: `%LOCALAPPDATA%/mpa/testboot` on Windows, XDG cache elsewhere; `MPA_TESTBOOT_CACHE` wins. */
export function defaultCacheDir(env: NodeJS.ProcessEnv = process.env, platform: string = process.platform): string {
  if (env.MPA_TESTBOOT_CACHE) return env.MPA_TESTBOOT_CACHE;
  if (platform === 'win32') {
    return path.join(env.LOCALAPPDATA ?? path.join(os.homedir(), 'AppData', 'Local'), 'mpa', 'testboot');
  }
  return path.join(env.XDG_CACHE_HOME || path.join(os.homedir(), '.cache'), 'mpa', 'testboot');
}

/** A folder-safe, stable name for an instance key (readable prefix + hash so keys never collide). */
export function instanceSlug(instanceKey: string): string {
  const readable = instanceKey.replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^[-.]+|[-.]+$/g, '').slice(0, 40) || 'instance';
  return `${readable}-${createHash('sha256').update(instanceKey).digest('hex').slice(0, 10)}`;
}

/** JDK home from a `.../bin/java(.exe)` path. */
export function javaHomeOf(javaPath: string): string {
  const p = javaPath.replace(/\\/g, '/');
  const m = /^(.*)\/bin\/javaw?(\.exe)?$/i.exec(p);
  return m?.[1] ?? path.dirname(path.dirname(p)).replace(/\\/g, '/');
}

const fwd = (p: string): string => p.replace(/\\/g, '/');

/** HeadlessMC `config.properties` (keys from the mc-runtime-test action, spike 2026-12-04). */
export function hmcConfig(input: { javaHome?: string; gameDir: string; mcDir: string }): string {
  const lines = [
    ...(input.javaHome ? [`hmc.java.versions=${fwd(input.javaHome)}`] : []),
    'hmc.java.download=false',
    `hmc.files.game=${fwd(input.gameDir)}`,
    'hmc.files.game-for-each-version=false',
    `hmc.files.mc=${fwd(input.mcDir)}`,
    'hmc.jline.enabled=false',
    'hmc.launcher.crash-report-watcher=true',
    'hmc.updater.enabled=false',
  ];
  return lines.join('\n') + '\n';
}

function setEnv(env: NodeJS.ProcessEnv, key: string, value: string): void {
  for (const k of Object.keys(env)) if (k.toUpperCase() === key.toUpperCase()) delete env[k];
  env[key] = value;
}

/**
 * The child's environment: the parent's, with every home/appdata/temp/XDG variable and
 * `HMC_FILES_LOCATION` pointing into `root`. Never applied to this process.
 */
export async function isolatedEnv(base: NodeJS.ProcessEnv, root: string, hmcFiles: string): Promise<NodeJS.ProcessEnv> {
  const env: NodeJS.ProcessEnv = { ...base };
  const dirs: Record<string, string> = {
    HOME: root,
    USERPROFILE: root,
    APPDATA: path.join(root, 'AppData', 'Roaming'),
    LOCALAPPDATA: path.join(root, 'AppData', 'Local'),
    TEMP: path.join(root, 'tmp'),
    TMP: path.join(root, 'tmp'),
    TMPDIR: path.join(root, 'tmp'),
    XDG_CONFIG_HOME: path.join(root, '.config'),
    XDG_DATA_HOME: path.join(root, '.local', 'share'),
    XDG_STATE_HOME: path.join(root, '.local', 'state'),
    XDG_CACHE_HOME: path.join(root, '.cache'),
    HMC_FILES_LOCATION: hmcFiles,
  };
  for (const [k, v] of Object.entries(dirs)) {
    await fs.mkdir(v, { recursive: true });
    setEnv(env, k, v);
  }
  // Settings of the assistant itself are not the child's business.
  for (const k of Object.keys(env)) if (/^MPA_/i.test(k)) delete env[k];
  return env;
}

// ---------------------------------------------------------------------------------------------------
// Log watching

/** Splits the boot's output into lines, keeps a bounded tail, spots the success marker and fatal lines. */
export class LogWatcher {
  readonly #fatal: RegExp[];
  readonly #partial = new Map<string, string>();
  readonly #max: number;
  #tail = '';
  worldEntered = false;
  fatalLine: string | undefined;

  constructor(fatalPatterns: readonly string[], maxTailChars: number = LOG_TAIL_CHARS) {
    this.#fatal = fatalPatterns.map((p) => {
      try {
        return new RegExp(p);
      } catch {
        return new RegExp(p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
      }
    });
    this.#max = maxTailChars;
  }

  /** Feed decoded text from one stream; returns the first fatal line found in it, if any. */
  push(text: string, stream = 'out'): string | undefined {
    this.#tail += text;
    if (this.#tail.length > this.#max) this.#tail = this.#tail.slice(this.#tail.length - this.#max);
    const buf = (this.#partial.get(stream) ?? '') + text;
    const lines = buf.split(/\r?\n|\r/);
    this.#partial.set(stream, lines.pop() ?? '');
    let found: string | undefined;
    for (const line of lines) found = this.#line(line) ?? found;
    return found;
  }

  /** Flush unterminated lines at the end of the output. */
  end(): string | undefined {
    let found: string | undefined;
    for (const [k, rest] of this.#partial) {
      if (rest !== '') found = this.#line(rest) ?? found;
      this.#partial.set(k, '');
    }
    return found;
  }

  get tail(): string {
    return this.#tail;
  }

  #line(line: string): string | undefined {
    if (line.includes(SUCCESS_MARKER)) this.worldEntered = true;
    if (this.fatalLine === undefined && this.#fatal.some((r) => r.test(line))) {
      this.fatalLine = line.trim();
      return this.fatalLine;
    }
    return undefined;
  }
}

// ---------------------------------------------------------------------------------------------------
// Locks, evidence, reuse

export function isPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/** Create `file` holding our pid. Returns false when a live process holds it; a stale lock is replaced. */
export async function acquireLock(file: string, pid: number = process.pid): Promise<boolean> {
  await fs.mkdir(path.dirname(file), { recursive: true });
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      await fs.writeFile(file, String(pid), { flag: 'wx' });
      return true;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
    }
    const holder = Number.parseInt(await fs.readFile(file, 'utf8').catch(() => ''), 10);
    if (isPidAlive(holder)) return false;
    await fs.rm(file, { force: true });
  }
  return false;
}

/** Remove the lock only when it is ours. */
export async function releaseLock(file: string, pid: number = process.pid): Promise<void> {
  const holder = await fs.readFile(file, 'utf8').catch(() => '');
  if (holder.trim() === String(pid)) await fs.rm(file, { force: true });
}

const BOOT_ID = /^\d{8}T\d{9}Z-[0-9a-f]{6}$/;

/** Sortable, unique boot id: UTC timestamp to the millisecond + random suffix. */
export function newBootId(now: Date = new Date()): string {
  const s = now.toISOString().replace(/[-:]/g, '').replace('.', ''); // 20261204T193512123Z
  return `${s}-${randomBytes(3).toString('hex')}`;
}

/** Boot folders of one instance, oldest first. */
export async function listBoots(instanceDir: string): Promise<string[]> {
  const entries = await fs.readdir(instanceDir, { withFileTypes: true }).catch(() => []);
  return entries.filter((e) => e.isDirectory() && BOOT_ID.test(e.name)).map((e) => e.name).sort();
}

/** Keep the newest `keep` boots; delete the rest. Returns the removed ids. */
export async function pruneEvidence(instanceDir: string, keep: number = EVIDENCE_KEEP): Promise<string[]> {
  const boots = await listBoots(instanceDir);
  const old = boots.slice(0, Math.max(0, boots.length - keep));
  for (const id of old) await rmrf(path.join(instanceDir, id));
  return old;
}

/** Remove the copied game folder (and the per-boot home/HeadlessMC folders) of every earlier boot. */
export async function removeLeftoverAreas(instanceDir: string): Promise<string[]> {
  const removed: string[] = [];
  for (const id of await listBoots(instanceDir)) {
    for (const sub of ['game', 'home', 'hmc']) {
      const p = path.join(instanceDir, id, sub);
      if (await exists(p)) {
        await rmrf(p);
        removed.push(`${id}/${sub}`);
      }
    }
  }
  return removed;
}

export interface StoredResult {
  readonly schema: string;
  readonly bootId: string;
  readonly instanceKey: string;
  readonly fingerprint: string;
  readonly startedAt: string;
  readonly finishedAt: string;
  readonly run: Omit<TestBootRun, 'logText' | 'crashReportText'>;
  readonly leftoverJavaKilled?: readonly number[];
}

export function isPass(run: Pick<TestBootRun, 'kind' | 'exitCode' | 'worldEntered'>): boolean {
  return run.kind === 'exited' && run.exitCode === 0 && run.worldEntered;
}

/** Newest earlier boot of this instance that passed with the same fingerprint. */
export async function findReusablePass(
  instanceDir: string,
  fingerprint: string,
): Promise<{ readonly result: StoredResult; readonly dir: string } | undefined> {
  for (const id of (await listBoots(instanceDir)).reverse()) {
    const dir = path.join(instanceDir, id);
    const text = await fs.readFile(path.join(dir, 'result.json'), 'utf8').catch(() => null);
    if (text === null) continue;
    let result: StoredResult;
    try {
      result = JSON.parse(text) as StoredResult;
    } catch {
      continue;
    }
    if (result.schema === RESULT_SCHEMA && result.fingerprint === fingerprint && isPass(result.run)) return { result, dir };
  }
  return undefined;
}

// ---------------------------------------------------------------------------------------------------
// Game-file verification (FR-11)

interface VersionJson {
  id?: string;
  inheritsFrom?: string;
  downloads?: { client?: { sha1?: string; size?: number } };
  libraries?: Array<{
    name?: string;
    sha1?: string;
    size?: number;
    downloads?: {
      artifact?: { path?: string; sha1?: string; size?: number };
      classifiers?: Record<string, { path?: string; sha1?: string; size?: number }>;
    };
  }>;
  assetIndex?: { id?: string; sha1?: string };
  logging?: { client?: { file?: { id?: string; sha1?: string; size?: number } } };
}

/** `group:artifact:version[:classifier][@ext]` → maven repository path. */
export function mavenPath(name: string): string | undefined {
  const [coords, ext = 'jar'] = name.split('@') as [string, string?];
  const parts = coords.split(':');
  if (parts.length < 3) return undefined;
  const [group, artifact, version, classifier] = parts as [string, string, string, string?];
  return `${group.replace(/\./g, '/')}/${artifact}/${version}/${artifact}-${version}${classifier ? `-${classifier}` : ''}.${ext}`;
}

export function fabricVersionId(mc: string, loader: string): string {
  return `fabric-loader-${loader}-${mc}`;
}

export interface GameFileCheck {
  readonly checked: number;
  /** mc-dir-relative files whose hash did not match (already deleted). */
  readonly mismatched: readonly string[];
  /** Files that must exist but do not. */
  readonly missing: readonly string[];
  /** Notes on checks that could not run (e.g. no version manifest to check the version JSON). */
  readonly notes: readonly string[];
  /** size + mtime of every verified file, for the stamp. */
  readonly files: Readonly<Record<string, readonly [number, number]>>;
}

interface Expect {
  readonly rel: string;
  readonly algorithm: 'sha1' | 'sha256';
  readonly hash: string;
  readonly size?: number;
  readonly required: boolean;
}

async function mapLimit<T>(items: readonly T[], limit: number, fn: (item: T) => Promise<void>): Promise<void> {
  let i = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (i < items.length) {
      const item = items[i++] as T;
      await fn(item);
    }
  });
  await Promise.all(workers);
}

/**
 * Check the files HeadlessMC wrote for `fabric <mc> <loader>` against the publishers' hashes:
 * the version JSON (sha1 in Mojang's manifest URL, when HeadlessMC's cached manifest is given), the
 * client jar and logging config (version JSON sha1), every present library (vanilla `downloads`
 * sha1, Fabric `sha1`), the asset index (sha1) and every asset object (its own file name is its sha1).
 * Mismatches are deleted.
 */
export async function verifyGameFiles(
  mcDir: string,
  mc: string,
  loaderVersion: string,
  manifestFile?: string,
  onProgress?: (m: string) => void,
): Promise<GameFileCheck> {
  const notes: string[] = [];
  const missing: string[] = [];
  const expects: Expect[] = [];
  const fabricId = fabricVersionId(mc, loaderVersion);
  const readJson = async (rel: string): Promise<VersionJson | undefined> => {
    const text = await fs.readFile(path.join(mcDir, rel), 'utf8').catch(() => null);
    if (text === null) {
      missing.push(rel);
      return undefined;
    }
    return JSON.parse(text) as VersionJson;
  };
  const vanillaRel = `versions/${mc}/${mc}.json`;
  const fabricRel = `versions/${fabricId}/${fabricId}.json`;
  const vanilla = await readJson(vanillaRel);
  const fabric = await readJson(fabricRel);

  if (manifestFile) {
    const manifest = await fs.readFile(manifestFile, 'utf8').catch(() => null);
    const m = manifest === null ? null : new RegExp(`/packages/([0-9a-f]{40})/${mc.replace(/\./g, '\\.')}\\.json`).exec(manifest);
    if (m?.[1]) expects.push({ rel: vanillaRel, algorithm: 'sha1', hash: m[1], required: true });
    else notes.push(`version manifest not available; ${vanillaRel} not checked against it`);
  } else notes.push(`no version manifest given; ${vanillaRel} not checked against it`);

  if (vanilla) {
    const client = vanilla.downloads?.client;
    if (client?.sha1) {
      const candidates = [`versions/${mc}/${mc}.jar`, `versions/${fabricId}/${fabricId}.jar`];
      const present = [];
      for (const c of candidates) if (await exists(path.join(mcDir, c))) present.push(c);
      if (present.length === 0) missing.push(candidates[0] as string);
      for (const c of present) expects.push({ rel: c, algorithm: 'sha1', hash: client.sha1, size: client.size, required: true });
    } else notes.push('version JSON has no client sha1');
    const log = vanilla.logging?.client?.file;
    if (log?.id && log.sha1) expects.push({ rel: `assets/log_configs/${log.id}`, algorithm: 'sha1', hash: log.sha1, size: log.size, required: false });
    const ai = vanilla.assetIndex;
    if (ai?.id && ai.sha1) {
      const indexRel = `assets/indexes/${ai.id}.json`;
      expects.push({ rel: indexRel, algorithm: 'sha1', hash: ai.sha1, required: true });
      const indexText = await fs.readFile(path.join(mcDir, indexRel), 'utf8').catch(() => null);
      if (indexText !== null) {
        const index = JSON.parse(indexText) as { objects?: Record<string, { hash?: string; size?: number }> };
        const seen = new Set<string>();
        for (const o of Object.values(index.objects ?? {})) {
          if (!o.hash || !/^[0-9a-f]{40}$/.test(o.hash) || seen.has(o.hash)) continue;
          seen.add(o.hash);
          expects.push({ rel: `assets/objects/${o.hash.slice(0, 2)}/${o.hash}`, algorithm: 'sha1', hash: o.hash, size: o.size, required: true });
        }
      }
    }
  }
  for (const v of [vanilla, fabric]) {
    for (const lib of v?.libraries ?? []) {
      const art = lib.downloads?.artifact;
      if (art?.path && art.sha1) expects.push({ rel: `libraries/${art.path}`, algorithm: 'sha1', hash: art.sha1, size: art.size, required: false });
      for (const c of Object.values(lib.downloads?.classifiers ?? {})) {
        if (c.path && c.sha1) expects.push({ rel: `libraries/${c.path}`, algorithm: 'sha1', hash: c.sha1, size: c.size, required: false });
      }
      if (!art && lib.name && lib.sha1) {
        const p = mavenPath(lib.name);
        if (p) expects.push({ rel: `libraries/${p}`, algorithm: 'sha1', hash: lib.sha1, size: lib.size, required: false });
      }
    }
  }

  const mismatched: string[] = [];
  const files: Record<string, readonly [number, number]> = {};
  let checked = 0;
  onProgress?.(`Checking ${expects.length} game files against their published hashes…`);
  await mapLimit(expects, 8, async (e) => {
    const abs = path.join(mcDir, ...e.rel.split('/'));
    const st = await fs.stat(abs).catch(() => null);
    if (st === null || !st.isFile()) {
      // Libraries for other operating systems are listed but never downloaded.
      if (e.required) missing.push(e.rel);
      return;
    }
    const actual = await hashFile(abs, e.algorithm);
    checked += 1;
    if (actual !== e.hash.toLowerCase() || (e.size !== undefined && st.size !== e.size)) {
      mismatched.push(e.rel);
      await fs.rm(abs, { force: true });
      return;
    }
    files[e.rel] = [st.size, Math.trunc(st.mtimeMs)];
  });
  return { checked, mismatched: mismatched.sort(), missing: [...new Set(missing)].sort(), notes, files };
}

function stampFile(mcDir: string, mc: string, loader: string): string {
  return path.join(mcDir, '.mpa-verified', `${mc}-fabric-${loader}.json`);
}

/** True when every file recorded at verification still has the same size and mtime. */
export async function stampValid(mcDir: string, mc: string, loader: string): Promise<boolean> {
  const text = await fs.readFile(stampFile(mcDir, mc, loader), 'utf8').catch(() => null);
  if (text === null) return false;
  let stamp: { files?: Record<string, [number, number]> };
  try {
    stamp = JSON.parse(text) as typeof stamp;
  } catch {
    return false;
  }
  const entries = Object.entries(stamp.files ?? {});
  if (entries.length === 0) return false;
  let ok = true;
  await mapLimit(entries, 32, async ([rel, [size, mtime]]) => {
    if (!ok) return;
    const st = await fs.stat(path.join(mcDir, ...rel.split('/'))).catch(() => null);
    if (st === null || st.size !== size || Math.trunc(st.mtimeMs) !== mtime) ok = false;
  });
  return ok;
}

// ---------------------------------------------------------------------------------------------------
// Process control

/** PowerShell (no wmic) listing — and optionally killing — java processes whose command line names `needle`. */
const FIND_JAVA_PS1 = `param([Parameter(Mandatory=$true)][string]$Needle, [switch]$Kill)
$ErrorActionPreference = 'SilentlyContinue'
$procs = Get-CimInstance Win32_Process -Filter "Name='java.exe' OR Name='javaw.exe'" |
  Where-Object { $_.CommandLine -and $_.CommandLine.IndexOf($Needle, [System.StringComparison]::OrdinalIgnoreCase) -ge 0 }
foreach ($p in $procs) {
  if ($Kill) { Stop-Process -Id $p.ProcessId -Force }
  Write-Output $p.ProcessId
}
`;

function runQuiet(cmd: string, args: readonly string[], timeoutMs = 30_000): Promise<{ code: number | null; stdout: string }> {
  return new Promise((resolve) => {
    let stdout = '';
    const p = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
    const t = setTimeout(() => p.kill(), timeoutMs);
    p.stdout.on('data', (c: Buffer) => (stdout += c.toString('utf8')));
    p.on('error', () => {
      clearTimeout(t);
      resolve({ code: null, stdout });
    });
    p.on('close', (code) => {
      clearTimeout(t);
      resolve({ code, stdout });
    });
  });
}

async function killTree(pid: number, platform: string): Promise<void> {
  if (platform === 'win32') {
    await runQuiet('taskkill', ['/T', '/F', '/PID', String(pid)]);
  } else {
    try {
      process.kill(-pid, 'SIGKILL');
    } catch {
      try {
        process.kill(pid, 'SIGKILL');
      } catch {
        /* already gone */
      }
    }
  }
}

function killTreeSync(pid: number, platform: string): void {
  try {
    if (platform === 'win32') spawnSync('taskkill', ['/T', '/F', '/PID', String(pid)], { stdio: 'ignore', windowsHide: true });
    else process.kill(-pid, 'SIGKILL');
  } catch {
    /* best effort while exiting */
  }
}

export interface SuperviseInput {
  readonly command: string;
  readonly args: readonly string[];
  readonly cwd: string;
  readonly env: NodeJS.ProcessEnv;
  readonly logFile: string;
  readonly timeLimitMs: number;
  readonly fatalPatterns: readonly string[];
  readonly signal?: AbortSignal;
  readonly platform: string;
  readonly onLine?: (text: string) => void;
}

export interface SuperviseResult {
  readonly kind: 'exited' | 'timed-out' | 'fatal-line' | 'cancelled';
  readonly exitCode: number | null;
  readonly worldEntered: boolean;
  readonly fatalLine?: string;
  readonly logTail: string;
  readonly durationMs: number;
  readonly spawnError?: string;
}

/** Start the command, stream its output to `logFile`, enforce limits, kill the whole tree when stopping. */
export async function supervise(input: SuperviseInput): Promise<SuperviseResult> {
  const watcher = new LogWatcher(input.fatalPatterns);
  const log = createWriteStream(input.logFile, { flags: 'a' });
  const started = Date.now();
  let stopReason: 'timed-out' | 'fatal-line' | 'cancelled' | undefined;
  let child: ChildProcess;
  try {
    child = spawn(input.command, [...input.args], {
      cwd: input.cwd,
      env: input.env,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
      detached: input.platform !== 'win32',
    });
  } catch (e) {
    log.end();
    return { kind: 'exited', exitCode: null, worldEntered: false, logTail: '', durationMs: 0, spawnError: String(e) };
  }
  const pid = child.pid;
  const onExit = (): void => {
    if (pid !== undefined) killTreeSync(pid, input.platform);
  };
  const onSignal = (sig: NodeJS.Signals): void => {
    onExit();
    // Only end the process ourselves when nobody else handles the signal.
    if (process.listenerCount(sig) <= 1) process.exit(sig === 'SIGINT' ? 130 : 143);
  };
  process.on('exit', onExit);
  process.on('SIGINT', onSignal);
  process.on('SIGTERM', onSignal);

  let fatalTimer: NodeJS.Timeout | undefined;
  const stop = (reason: 'timed-out' | 'fatal-line' | 'cancelled'): void => {
    if (stopReason !== undefined) return;
    stopReason = reason;
    if (pid !== undefined) void killTree(pid, input.platform);
  };
  const limitTimer = setTimeout(() => stop('timed-out'), input.timeLimitMs);
  const onAbort = (): void => stop('cancelled');
  if (input.signal?.aborted) stop('cancelled');
  input.signal?.addEventListener('abort', onAbort);

  const handle = (stream: string, decoder: StringDecoder) => (chunk: Buffer) => {
    log.write(chunk);
    const text = decoder.write(chunk);
    input.onLine?.(text);
    const fatal = watcher.push(text, stream);
    if (fatal !== undefined && fatalTimer === undefined) fatalTimer = setTimeout(() => stop('fatal-line'), FATAL_GRACE_MS);
  };
  child.stdout?.on('data', handle('out', new StringDecoder('utf8')));
  child.stderr?.on('data', handle('err', new StringDecoder('utf8')));

  let spawnError: string | undefined;
  const exitCode = await new Promise<number | null>((resolve) => {
    child.on('error', (e) => {
      spawnError = String(e);
      resolve(null);
    });
    child.on('close', (code) => resolve(code));
  });
  clearTimeout(limitTimer);
  if (fatalTimer) clearTimeout(fatalTimer);
  input.signal?.removeEventListener('abort', onAbort);
  process.off('exit', onExit);
  process.off('SIGINT', onSignal);
  process.off('SIGTERM', onSignal);
  watcher.end();
  log.end();
  await once(log, 'close').catch(() => undefined);

  const durationMs = Date.now() - started;
  const fatalLine = watcher.fatalLine;
  const kind = stopReason ?? (fatalLine !== undefined ? 'fatal-line' : 'exited');
  return {
    kind,
    // Exit code only when the process ended by itself.
    exitCode: stopReason === undefined ? exitCode : null,
    worldEntered: watcher.worldEntered,
    ...(fatalLine !== undefined && kind === 'fatal-line' ? { fatalLine } : {}),
    logTail: watcher.tail,
    durationMs,
    ...(spawnError ? { spawnError } : {}),
  };
}

// ---------------------------------------------------------------------------------------------------
// Small fs helpers

async function exists(p: string): Promise<boolean> {
  return fs.stat(p).then(
    () => true,
    () => false,
  );
}

async function rmrf(p: string): Promise<void> {
  // Java may still hold handles for a moment after a kill on Windows.
  await fs.rm(p, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
}

async function dirSize(p: string): Promise<number> {
  let total = 0;
  const entries = await fs.readdir(p, { withFileTypes: true }).catch(() => []);
  for (const e of entries) {
    const full = path.join(p, e.name);
    if (e.isDirectory()) total += await dirSize(full);
    else if (e.isFile()) total += (await fs.stat(full).catch(() => ({ size: 0 }))).size;
  }
  return total;
}

async function newestFile(dir: string, ext: string): Promise<string | undefined> {
  const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
  let best: { file: string; mtime: number } | undefined;
  for (const e of entries) {
    if (!e.isFile() || !e.name.toLowerCase().endsWith(ext)) continue;
    const file = path.join(dir, e.name);
    const st = await fs.stat(file);
    if (!best || st.mtimeMs > best.mtime) best = { file, mtime: st.mtimeMs };
  }
  return best?.file;
}

// ---------------------------------------------------------------------------------------------------
// The adapter

type PrepareResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly reason: NotAvailableReason; readonly detail: string };

export interface HeadlessMcRunnerOptions {
  /** Overrides `MPA_TESTBOOT_CACHE` and the platform default. */
  readonly cacheDir?: string;
  /** Base environment for child processes (default `process.env`); isolation is applied on top. */
  readonly env?: NodeJS.ProcessEnv;
  readonly platform?: string;
  readonly arch?: string;
  readonly fetch?: typeof fetch;
  /**
   * JDK `java` used by `prepare` for HeadlessMC's Fabric install step (the Fabric installer is a jar).
   * Used only when `prepare` is called without a Java path (the gate always passes the pack's JDK);
   * then `MPA_TESTBOOT_JAVA`, then `JAVA_HOME`.
   */
  readonly javaPath?: string;
  readonly runnerPins?: readonly RunnerPin[];
  readonly helperPins?: readonly HelperPin[];
  readonly evidenceKeep?: number;
  /** The settings file, spared by {@link HeadlessMcRunner.clearCache} (default as the settings store). */
  readonly settingsFile?: string;
}

export class HeadlessMcRunner implements TestBootRunner {
  readonly cacheDir: string;
  readonly #env: NodeJS.ProcessEnv;
  readonly #platform: string;
  readonly #arch: string;
  readonly #fetch: typeof fetch;
  readonly #javaPath: string | undefined;
  readonly #runnerPins: readonly RunnerPin[];
  readonly #helperPins: readonly HelperPin[];
  readonly #keep: number;
  readonly #settingsFile: string;

  constructor(options: HeadlessMcRunnerOptions = {}) {
    const env = options.env ?? process.env;
    this.#platform = options.platform ?? process.platform;
    this.#arch = options.arch ?? process.arch;
    this.cacheDir = path.resolve(options.cacheDir ?? defaultCacheDir(env, this.#platform));
    this.#env = env;
    this.#fetch = options.fetch ?? globalThis.fetch;
    const javaHomeJava = env.JAVA_HOME
      ? path.join(env.JAVA_HOME, 'bin', this.#platform === 'win32' ? 'java.exe' : 'java')
      : undefined;
    this.#javaPath = options.javaPath ?? env.MPA_TESTBOOT_JAVA ?? javaHomeJava;
    this.#runnerPins = options.runnerPins ?? RUNNER_PINS;
    this.#helperPins = options.helperPins ?? HELPER_PINS;
    this.#keep = options.evidenceKeep ?? EVIDENCE_KEEP;
    this.#settingsFile = options.settingsFile ?? defaultSettingsFile(env, this.#platform);
  }

  /** The resolved cache directory (no I/O). */
  cacheLocation(): string {
    return this.cacheDir;
  }

  get mcDir(): string {
    return path.join(this.cacheDir, 'mc');
  }

  #runnerFile(pin: RunnerPin): string {
    return path.join(this.cacheDir, 'runner', HEADLESSMC_VERSION, pin.asset);
  }

  #helperFile(pin: HelperPin): string {
    return path.join(this.cacheDir, 'helper', pin.minecraftVersion, pin.asset);
  }

  #instanceDir(instanceKey: string): string {
    return path.join(this.cacheDir, 'areas', instanceSlug(instanceKey));
  }

  /** Static checks shared by availability/prepare/run. */
  #pins(game: TestBootGame):
    | { ok: true; runner: RunnerPin; helper: HelperPin }
    | { ok: false; reason: NotAvailableReason; detail: string } {
    if (game.loader.family.toLowerCase() !== 'fabric') {
      return { ok: false, reason: 'loader', detail: `test boots are proven for Fabric only, not ${game.loader.family}` };
    }
    const runner = runnerPinFor(this.#platform, this.#arch, this.#runnerPins);
    if (!runner || !runner.proven) {
      return { ok: false, reason: 'platform', detail: `no proven test-boot runner for ${this.#platform}-${this.#arch}` };
    }
    const helper = helperPinFor(game.minecraftVersion, 'fabric', this.#helperPins);
    if (!helper) {
      return { ok: false, reason: 'no-helper-build', detail: `no pinned helper mod build for Minecraft ${game.minecraftVersion}` };
    }
    return { ok: true, runner, helper };
  }

  async availability(game: TestBootGame): Promise<RunnerAvailability> {
    const pins = this.#pins(game);
    if (!pins.ok) return { ok: false, reason: pins.reason, detail: pins.detail };
    await fs.mkdir(this.cacheDir, { recursive: true });
    const sizeOk = async (file: string, size: number): Promise<boolean> =>
      (await fs.stat(file).catch(() => null))?.size === size;
    let downloadBytes = 0;
    if (!(await sizeOk(this.#runnerFile(pins.runner), pins.runner.size))) downloadBytes += pins.runner.size;
    if (!(await sizeOk(this.#helperFile(pins.helper), pins.helper.size))) downloadBytes += pins.helper.size;
    const mc = game.minecraftVersion;
    const haveVersion =
      (await exists(path.join(this.mcDir, 'versions', mc, `${mc}.json`))) &&
      (await exists(path.join(this.mcDir, 'assets', 'indexes')));
    if (!haveVersion) downloadBytes += GAME_FILES_ESTIMATE_BYTES; // estimate, see the constant
    const sf = await fs.statfs(this.cacheDir);
    return {
      ok: true,
      downloadBytes,
      cacheDir: this.cacheDir,
      freeMemoryBytes: os.freemem(),
      freeDiskBytes: Number(sf.bavail) * Number(sf.bsize),
    };
  }

  /** Make `file` the pinned bytes: keep it when it matches, otherwise (re)download and verify. */
  async #ensurePinned(
    file: string,
    pin: { url: string; sha256: string; size: number },
    label: string,
    onProgress?: (m: string) => void,
  ): Promise<PrepareResult> {
    if (await exists(file)) {
      if ((await sha256File(file)) === pin.sha256) return { ok: true };
      await fs.rm(file, { force: true });
      onProgress?.(`${label}: cached copy did not match its checksum; deleted, downloading again`);
    }
    await fs.mkdir(path.dirname(file), { recursive: true });
    const part = `${file}.part`;
    onProgress?.(`Downloading ${label} (${Math.round(pin.size / 1e6)} MB)…`);
    try {
      const res = await this.#fetch(pin.url, { headers: { 'User-Agent': USER_AGENT }, redirect: 'follow' });
      if (!res.ok || !res.body) return { ok: false, reason: 'download-failed', detail: `${label}: HTTP ${res.status} from ${pin.url}` };
      const hash = createHash('sha256');
      const out = createWriteStream(part);
      let got = 0;
      let lastPct = 0;
      for await (const chunk of Readable.fromWeb(res.body as import('node:stream/web').ReadableStream<Uint8Array>)) {
        const buf = chunk as Buffer;
        hash.update(buf);
        got += buf.length;
        if (!out.write(buf)) await once(out, 'drain');
        const pct = Math.floor((got / pin.size) * 10) * 10;
        if (pct > lastPct && pct < 100) {
          lastPct = pct;
          onProgress?.(`${label}: ${pct}%`);
        }
      }
      out.end();
      await once(out, 'close');
      const actual = hash.digest('hex');
      if (actual !== pin.sha256) {
        await fs.rm(part, { force: true });
        return { ok: false, reason: 'verification-failed', detail: `${label}: sha256 ${actual} does not match the pin ${pin.sha256}; deleted` };
      }
      await fs.rename(part, file);
      if (this.#platform !== 'win32') await fs.chmod(file, 0o755);
      onProgress?.(`${label}: downloaded and verified`);
      return { ok: true };
    } catch (e) {
      await fs.rm(part, { force: true });
      return { ok: false, reason: 'download-failed', detail: `${label}: ${String(e)}` };
    }
  }

  async prepare(game: TestBootGame, onProgress?: (message: string) => void, javaPath?: string): Promise<PrepareResult> {
    const pins = this.#pins(game);
    if (!pins.ok) return pins;
    await fs.mkdir(this.cacheDir, { recursive: true });
    const lock = path.join(this.cacheDir, '.prepare.lock');
    const waitStart = Date.now();
    let told = false;
    while (!(await acquireLock(lock))) {
      if (Date.now() - waitStart > PREPARE_LOCK_WAIT_MS) {
        return { ok: false, reason: 'download-failed', detail: 'another download into the test-boot cache did not finish' };
      }
      if (!told) onProgress?.('Waiting for another test-boot download to finish…');
      told = true;
      await new Promise((r) => setTimeout(r, 1000));
    }
    try {
      const r1 = await this.#ensurePinned(this.#runnerFile(pins.runner), pins.runner, `HeadlessMC ${HEADLESSMC_VERSION}`, onProgress);
      if (!r1.ok) return r1;
      const r2 = await this.#ensurePinned(this.#helperFile(pins.helper), pins.helper, `test helper mod for ${pins.helper.minecraftVersion}`, onProgress);
      if (!r2.ok) return r2;

      const mc = game.minecraftVersion;
      const loader = game.loader.version;
      if (await stampValid(this.mcDir, mc, loader)) {
        onProgress?.(`Game files for Minecraft ${mc} with Fabric ${loader} already verified`);
        return { ok: true };
      }

      const prepDir = path.join(this.cacheDir, 'prepare');
      const hmcDir = path.join(prepDir, 'hmc');
      await fs.mkdir(hmcDir, { recursive: true });
      await fs.mkdir(path.join(prepDir, 'game'), { recursive: true });
      await fs.mkdir(this.mcDir, { recursive: true });
      const java = javaPath ?? this.#javaPath;
      const javaHome = java ? javaHomeOf(java) : undefined;
      await fs.writeFile(path.join(hmcDir, 'config.properties'), hmcConfig({ javaHome, gameDir: path.join(prepDir, 'game'), mcDir: this.mcDir }));
      const env = await isolatedEnv(this.#env, path.join(prepDir, 'home'), hmcDir);
      const args = ['launch', '--dry-run', '--offline', '-lwjgl', 'fabric', mc, loader];
      onProgress?.(`Downloading game files for Minecraft ${mc} with Fabric ${loader} (first time only)…`);
      let lastNote = 0;
      const res = await supervise({
        command: this.#runnerFile(pins.runner),
        args,
        cwd: prepDir,
        env,
        logFile: path.join(prepDir, 'prepare.log'),
        timeLimitMs: PREPARE_TIMEOUT_MS,
        fatalPatterns: [],
        platform: this.#platform,
        onLine: (text) => {
          const now = Date.now();
          if (now - lastNote < 2000) return;
          const line = text.split(/[\r\n]+/).map((l) => l.trim()).filter(Boolean).pop();
          if (line) {
            lastNote = now;
            onProgress?.(line.slice(0, 160));
          }
        },
      });
      if (res.kind !== 'exited' || res.exitCode !== 0) {
        const tail = res.logTail.split(/\r?\n/).filter(Boolean).slice(-5).join(' | ');
        return {
          ok: false,
          reason: 'download-failed',
          detail: `game file download ${res.kind} (exit ${String(res.exitCode)})${res.spawnError ? `: ${res.spawnError}` : ''}${javaHome ? '' : ' — no Java configured for the Fabric install step'}: ${tail}`,
        };
      }
      const check = await verifyGameFiles(this.mcDir, mc, loader, path.join(hmcDir, 'cache', 'vanilla-versions.json'), onProgress);
      for (const n of check.notes) onProgress?.(n);
      if (check.mismatched.length > 0) {
        return {
          ok: false,
          reason: 'verification-failed',
          detail: `${check.mismatched.length} game file(s) did not match their published hash and were deleted: ${check.mismatched.slice(0, 5).join(', ')}`,
        };
      }
      if (check.missing.length > 0) {
        return { ok: false, reason: 'download-failed', detail: `missing after download: ${check.missing.slice(0, 5).join(', ')}` };
      }
      await fs.mkdir(path.dirname(stampFile(this.mcDir, mc, loader)), { recursive: true });
      await fs.writeFile(
        stampFile(this.mcDir, mc, loader),
        JSON.stringify({ verifiedAt: new Date().toISOString(), checked: check.checked, files: check.files }),
      );
      onProgress?.(`Verified ${check.checked} game files`);
      return { ok: true };
    } finally {
      await releaseLock(lock);
    }
  }

  async run(request: TestBootRequest, signal?: AbortSignal): Promise<TestBootRun> {
    const t0 = Date.now();
    const setupFailed = (detail: string, extra: Partial<TestBootRun> = {}): TestBootRun => ({
      kind: 'setup-failed',
      exitCode: null,
      worldEntered: false,
      logText: '',
      durationMs: Date.now() - t0,
      detail,
      ...extra,
    });
    const { game } = request;
    const pins = this.#pins(game);
    if (!pins.ok) return setupFailed(pins.detail);
    const runnerFile = this.#runnerFile(pins.runner);
    const helperFile = this.#helperFile(pins.helper);
    // Never run anything unverified (FR-11): re-hash the runner and helper, check the game-file stamp.
    if (!(await exists(runnerFile)) || (await sha256File(runnerFile)) !== pins.runner.sha256) {
      return setupFailed('the test-boot runner is not downloaded or failed verification; prepare first');
    }
    if (!(await exists(helperFile)) || (await sha256File(helperFile)) !== pins.helper.sha256) {
      return setupFailed('the helper mod is not downloaded or failed verification; prepare first');
    }
    if (!(await stampValid(this.mcDir, game.minecraftVersion, game.loader.version))) {
      return setupFailed('game files are not verified for this version; prepare first');
    }

    const instanceDir = this.#instanceDir(request.instanceKey);
    await fs.mkdir(instanceDir, { recursive: true });
    const lock = path.join(instanceDir, '.lock');
    if (!(await acquireLock(lock))) {
      return { kind: 'busy', exitCode: null, worldEntered: false, logText: '', durationMs: Date.now() - t0, detail: 'a test boot is already running for this instance' };
    }
    try {
      await removeLeftoverAreas(instanceDir);
      const bootId = newBootId();
      const bootDir = path.join(instanceDir, bootId);
      const areaDir = path.join(bootDir, 'game');
      await fs.mkdir(bootDir, { recursive: true });

      let fingerprint: string;
      try {
        const built = await buildTestArea({
          gameDir: request.area.gameDir,
          changes: request.area.changes,
          exclude: request.area.exclude,
          areaDir,
          helper: { path: helperFile, fileName: pins.helper.asset },
        });
        fingerprint = await fingerprintArea(
          areaDir,
          { minecraftVersion: game.minecraftVersion, loader: game.loader, jvmArgs: request.jvmArgs, helperSha256: pins.helper.sha256 },
          built.helperRelPath ? [built.helperRelPath] : [],
        );
      } catch (e) {
        await rmrf(bootDir);
        return setupFailed(`could not build the test area: ${e instanceof Error ? e.message : String(e)}`);
      }

      if (request.reuseIdenticalPass) {
        const prev = await findReusablePass(instanceDir, fingerprint);
        if (prev) {
          await rmrf(bootDir);
          const logText = await fs.readFile(path.join(prev.dir, 'boot.log'), 'utf8').catch(() => '');
          return { ...prev.result.run, logText: logText.slice(-LOG_TAIL_CHARS), evidenceDir: prev.dir, fingerprint, reused: true };
        }
      }

      const hmcDir = path.join(bootDir, 'hmc');
      await fs.mkdir(hmcDir, { recursive: true });
      // Seed a private copy of HeadlessMC's own cache from prepare (patched LWJGL, natives, version
      // lists; ~23 MB for 1.21.1) so each boot does not redo that work. A copy, never shared.
      const prepCache = path.join(this.cacheDir, 'prepare', 'hmc', 'cache');
      if (await exists(prepCache)) await fs.cp(prepCache, path.join(hmcDir, 'cache'), { recursive: true });
      await fs.writeFile(
        path.join(hmcDir, 'config.properties'),
        hmcConfig({ javaHome: javaHomeOf(request.javaPath), gameDir: areaDir, mcDir: this.mcDir }),
      );
      const env = await isolatedEnv(this.#env, path.join(bootDir, 'home'), hmcDir);
      const jvm = [...request.jvmArgs, '-Dfabric.noGui=true', '-Djava.awt.headless=true']
        .map((a) => (/\s/.test(a) ? `"${a.replace(/"/g, '\\"')}"` : a))
        .join(' ');
      const args = ['launch', '--offline', '-lwjgl', '--jvm', jvm, 'fabric', game.minecraftVersion, game.loader.version];
      const command = [runnerFile, ...args].map((a) => (/[\s"]/.test(a) ? `"${a.replace(/"/g, '\\"')}"` : a)).join(' ');
      await fs.writeFile(path.join(bootDir, 'command.txt'), `${command}\n\ncwd: ${bootDir}\nHMC_FILES_LOCATION: ${hmcDir}\n`);
      const startedAt = new Date().toISOString();

      const sup = await supervise({
        command: runnerFile,
        args,
        cwd: bootDir,
        env,
        logFile: path.join(bootDir, 'boot.log'),
        timeLimitMs: request.timeLimitMs,
        fatalPatterns: request.fatalPatterns,
        signal,
        platform: this.#platform,
      });

      // Nothing left running (FR-10): any java still naming this boot is killed.
      const leftover = await this.#killLeftoverJava(bootId);

      const crashFile = await newestFile(path.join(areaDir, 'crash-reports'), '.txt');
      const crashReportText = crashFile ? await fs.readFile(crashFile, 'utf8').catch(() => undefined) : undefined;
      if (crashFile) await fs.copyFile(crashFile, path.join(bootDir, 'crash-report.txt')).catch(() => undefined);
      const latest = path.join(areaDir, 'logs', 'latest.log');
      if (await exists(latest)) await fs.copyFile(latest, path.join(bootDir, 'latest.log')).catch(() => undefined);

      const run: TestBootRun = {
        kind: sup.spawnError && sup.exitCode === null && sup.kind === 'exited' ? 'setup-failed' : sup.kind,
        exitCode: sup.exitCode,
        worldEntered: sup.worldEntered,
        logText: sup.logTail,
        ...(crashReportText !== undefined ? { crashReportText } : {}),
        ...(sup.fatalLine !== undefined ? { fatalLine: sup.fatalLine } : {}),
        durationMs: sup.durationMs,
        evidenceDir: bootDir,
        fingerprint,
        reused: false,
        command,
        ...(sup.spawnError ? { detail: `could not start the runner: ${sup.spawnError}` } : {}),
        ...(sup.kind === 'cancelled' ? { detail: 'the test boot was cancelled' } : {}),
      };
      const { logText: _l, crashReportText: _c, ...stored } = run;
      void _l;
      void _c;
      const result: StoredResult = {
        schema: RESULT_SCHEMA,
        bootId,
        instanceKey: request.instanceKey,
        fingerprint,
        startedAt,
        finishedAt: new Date().toISOString(),
        run: stored,
        leftoverJavaKilled: leftover,
      };
      await fs.writeFile(path.join(bootDir, 'result.json'), JSON.stringify(result, null, 2));
      // Keep logs, command, result and crash report; drop the copied game folder and private homes.
      for (const sub of ['game', 'home', 'hmc']) await rmrf(path.join(bootDir, sub));
      await pruneEvidence(instanceDir, this.#keep);
      return run;
    } finally {
      await releaseLock(lock);
    }
  }

  /** Windows: find (and kill) java processes whose command line names this boot. */
  async #killLeftoverJava(needle: string): Promise<number[]> {
    if (this.#platform !== 'win32') return [];
    const ps1 = await this.ensureFindJavaScript();
    const r = await runQuiet('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', ps1, '-Needle', needle, '-Kill']);
    return r.stdout.split(/\r?\n/).map((s) => Number.parseInt(s.trim(), 10)).filter((n) => Number.isInteger(n));
  }

  /** Path of the PowerShell helper (written into the cache), also used by live checks. */
  async ensureFindJavaScript(): Promise<string> {
    const ps1 = path.join(this.cacheDir, 'bin', 'find-java.ps1');
    if ((await fs.readFile(ps1, 'utf8').catch(() => null)) !== FIND_JAVA_PS1) {
      await fs.mkdir(path.dirname(ps1), { recursive: true });
      await fs.writeFile(ps1, FIND_JAVA_PS1);
    }
    return ps1;
  }

  /** Delete every download and test area. The settings file is kept even when it lives in the cache. */
  async clearCache(): Promise<{ readonly freedBytes: number }> {
    const keep = path.resolve(this.#settingsFile);
    const clear = async (dir: string): Promise<number> => {
      let freed = 0;
      const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
      for (const e of entries) {
        const full = path.resolve(dir, e.name);
        if (full === keep) continue;
        if (e.isDirectory() && keep.startsWith(full + path.sep)) {
          freed += await clear(full);
          continue;
        }
        freed += e.isDirectory() ? await dirSize(full) : (await fs.stat(full).catch(() => ({ size: 0 }))).size;
        await rmrf(full);
      }
      return freed;
    };
    return { freedBytes: await clear(this.cacheDir) };
  }
}
