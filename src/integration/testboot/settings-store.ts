/**
 * File-backed {@link TestBootSettingsStore} (spec 0029 FR-8, FR-17). The settings file is the
 * assistant's general settings file, so test-boot settings live under the `testBoot` key and every
 * other key — at the top level and inside `testBoot` — is preserved. Writes are atomic (temp file in
 * the same folder, then rename), so a crash never leaves a half-written file.
 */
import { randomBytes } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import type { TestBootSettings, TestBootSettingsStore } from '../../core/ports/test-boot-runner.ts';

/** Default settings file: `%APPDATA%/mpa/settings.json` on Windows, XDG config elsewhere. */
export function defaultSettingsFile(env: NodeJS.ProcessEnv = process.env, platform: string = process.platform): string {
  if (env.MPA_SETTINGS_FILE) return env.MPA_SETTINGS_FILE;
  if (platform === 'win32') {
    const appData = env.APPDATA ?? path.join(os.homedir(), 'AppData', 'Roaming');
    return path.join(appData, 'mpa', 'settings.json');
  }
  const config = env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config');
  return path.join(config, 'mpa', 'settings.json');
}

type Json = Record<string, unknown>;

function isObject(v: unknown): v is Json {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

export interface FileTestBootSettingsStoreOptions {
  /** Overrides `MPA_SETTINGS_FILE` and the platform default. */
  readonly file?: string;
}

export class FileTestBootSettingsStore implements TestBootSettingsStore {
  readonly file: string;

  constructor(options: FileTestBootSettingsStoreOptions = {}) {
    this.file = options.file ?? defaultSettingsFile();
  }

  async #readRaw(): Promise<Json> {
    let text: string;
    try {
      text = await readFile(this.file, 'utf8');
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return {};
      throw e;
    }
    const parsed: unknown = JSON.parse(text);
    if (!isObject(parsed)) throw new Error(`settings file ${this.file} is not a JSON object`);
    return parsed;
  }

  async read(): Promise<TestBootSettings> {
    const raw = await this.#readRaw();
    const tb = isObject(raw.testBoot) ? raw.testBoot : {};
    const out: { consent?: { givenAt: string }; timeLimitSec?: number } = {};
    if (isObject(tb.consent) && typeof tb.consent.givenAt === 'string') out.consent = { givenAt: tb.consent.givenAt };
    if (typeof tb.timeLimitSec === 'number' && Number.isFinite(tb.timeLimitSec) && tb.timeLimitSec > 0) {
      out.timeLimitSec = tb.timeLimitSec;
    }
    return out;
  }

  /** Replaces the known test-boot fields (absent = removed, e.g. withdrawn consent); keeps the rest. */
  async write(settings: TestBootSettings): Promise<void> {
    const raw = await this.#readRaw();
    const tb: Json = isObject(raw.testBoot) ? { ...raw.testBoot } : {};
    if (settings.consent) tb.consent = { givenAt: settings.consent.givenAt };
    else delete tb.consent;
    if (settings.timeLimitSec !== undefined) tb.timeLimitSec = settings.timeLimitSec;
    else delete tb.timeLimitSec;
    const next: Json = { ...raw, testBoot: tb };

    await mkdir(path.dirname(this.file), { recursive: true });
    const tmp = path.join(path.dirname(this.file), `.${path.basename(this.file)}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`);
    try {
      await writeFile(tmp, JSON.stringify(next, null, 2) + '\n', 'utf8');
      await rename(tmp, this.file);
    } catch (e) {
      await rm(tmp, { force: true });
      throw e;
    }
  }
}
