/**
 * {@link GpuRoutingJournal}: the record of every graphics-preference change the assistant made, kept
 * in the assistant's own settings folder (next to `settings.json`, so `MPA_SETTINGS_FILE` moves it
 * too). Each record holds the exact value before and after, so undo puts the old value back exactly
 * (ADR 0012). Writes are atomic: a temp file in the same folder, then rename.
 */
import { randomBytes } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';

import type { GpuPreferenceValue, GpuRoutingJournal, GpuRoutingRecord } from '../../core/ports/machine.ts';
import { defaultSettingsFile } from '../testboot/settings-store.ts';

const SCHEMA = 'mpa-gpu-routing/1';

/** Default journal file: `gpu-routing.json` beside the settings file. */
export function defaultGpuJournalFile(env: NodeJS.ProcessEnv = process.env): string {
  return path.join(path.dirname(defaultSettingsFile(env)), 'gpu-routing.json');
}

function isValue(v: unknown): v is GpuPreferenceValue {
  if (typeof v !== 'object' || v === null) return false;
  const o = v as Record<string, unknown>;
  return o.present === false || (o.present === true && typeof o.data === 'string');
}

function isRecord(v: unknown): v is GpuRoutingRecord {
  if (typeof v !== 'object' || v === null) return false;
  const o = v as Record<string, unknown>;
  return (
    typeof o.id === 'string' &&
    typeof o.at === 'string' &&
    typeof o.location === 'string' &&
    typeof o.appPath === 'string' &&
    isValue(o.before) &&
    isValue(o.after) &&
    (o.undoneAt === undefined || typeof o.undoneAt === 'string')
  );
}

export class FileGpuRoutingJournal implements GpuRoutingJournal {
  readonly file: string;

  constructor(file: string = defaultGpuJournalFile()) {
    this.file = file;
  }

  async list(): Promise<readonly GpuRoutingRecord[]> {
    let text: string;
    try {
      text = await readFile(this.file, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw error;
    }
    const data = JSON.parse(text) as { schema?: unknown; records?: unknown };
    if (data.schema !== SCHEMA || !Array.isArray(data.records)) {
      throw new Error(`The graphics-change record ${this.file} is not readable; it is left as it is.`);
    }
    return data.records.filter(isRecord);
  }

  async append(record: GpuRoutingRecord): Promise<void> {
    await this.#save([...(await this.list()), record]);
  }

  async markUndone(id: string, at: string): Promise<void> {
    const records = await this.list();
    await this.#save(records.map((r) => (r.id === id ? { ...r, undoneAt: at } : r)));
  }

  async #save(records: readonly GpuRoutingRecord[]): Promise<void> {
    await mkdir(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.${randomBytes(6).toString('hex')}.tmp`;
    await writeFile(tmp, `${JSON.stringify({ schema: SCHEMA, records }, null, 2)}\n`, 'utf8');
    await rename(tmp, this.file);
  }
}
