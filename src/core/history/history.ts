/**
 * `listHistory` (spec 0028 FR-2/FR-8) — read a pack's change history, newest first. Read-only and
 * cheap: it validates each entry and checks that the backup copies exist, but does not hash the
 * user's files (the undo preview does that).
 */
import { CHANGE_ENTRY_FILE, HISTORY_DIR, type InstanceFs } from '../ports/instance-fs.ts';
import { parseChangeEntry } from './entry.ts';
import type { ChangeHistory, HistoryItem } from './types.ts';

/** The port methods history and undo need; a clear error when an implementation lacks them. */
export interface HistoryCapableFs extends InstanceFs {
  listFiles(instanceDir: string, relDir?: string): Promise<string[]>;
  hashFile(instanceDir: string, relPath: string): Promise<string | null>;
}

export function requireHistoryFs(instanceFs: InstanceFs): HistoryCapableFs {
  if (typeof instanceFs.listFiles !== 'function' || typeof instanceFs.hashFile !== 'function') {
    throw new Error('This file system adapter cannot read change history (needs listFiles and hashFile).');
  }
  return instanceFs as HistoryCapableFs;
}

/** Newest first: ids are timestamps, a `-N` suffix marks a later claim in the same instant. */
function compareIdsNewestFirst(a: string, b: string): number {
  const split = (id: string): [string, number] => {
    const match = /^(.*?)-(\d+)$/.exec(id);
    return match && match[1]?.endsWith('Z') ? [match[1], Number(match[2])] : [id, 1];
  };
  const [baseA, nA] = split(a);
  const [baseB, nB] = split(b);
  return baseA === baseB ? nB - nA : baseB.localeCompare(baseA);
}

export async function listHistory(instanceFs: InstanceFs, instanceDir: string): Promise<ChangeHistory> {
  const fs = requireHistoryFs(instanceFs);
  const groups = new Map<string, Set<string>>();
  for (const file of await fs.listFiles(instanceDir, HISTORY_DIR)) {
    const [top, id, ...rest] = file.split('/');
    if (top !== HISTORY_DIR || id === undefined || rest.length === 0) continue;
    const inside = rest.join('/');
    if (!groups.has(id)) groups.set(id, new Set());
    groups.get(id)?.add(inside);
  }

  const items: HistoryItem[] = [];
  for (const id of [...groups.keys()].sort(compareIdsNewestFirst)) {
    const files = groups.get(id) ?? new Set<string>();
    if (!files.has(CHANGE_ENTRY_FILE)) {
      const copies = [...files].filter((f) => !f.endsWith('.tmp'));
      if (copies.length > 0) {
        items.push({ kind: 'legacy', id, path: `${HISTORY_DIR}/${id}`, fileCount: copies.length });
      }
      continue;
    }
    const text = await fs.readText(instanceDir, `${HISTORY_DIR}/${id}/${CHANGE_ENTRY_FILE}`);
    const parsed = parseChangeEntry(text ?? '');
    if (!parsed.ok) {
      items.push({ kind: 'unreadable', id, reason: parsed.reason });
      continue;
    }
    if (parsed.entry.id !== id) {
      items.push({ kind: 'unreadable', id, reason: 'the change record belongs to another folder' });
      continue;
    }
    const missing = parsed.entry.files.filter((f) => f.before.present && !files.has(f.relPath));
    items.push(
      missing.length === 0
        ? { kind: 'change', id, entry: parsed.entry, undoable: true }
        : {
            kind: 'change',
            id,
            entry: parsed.entry,
            undoable: false,
            reason: `backup copy missing for ${missing.map((f) => f.relPath).join(', ')}`,
          },
    );
  }
  // Mark entries a later undo already reversed, so the list says so instead of offering it again.
  const undoneBy = new Map<string, string>();
  for (const item of items) {
    const match = item.kind === 'change' ? /^undo (.+)$/.exec(item.entry.label) : null;
    if (match?.[1] !== undefined && !undoneBy.has(match[1])) undoneBy.set(match[1], item.id);
  }
  return {
    instanceDir,
    items: items.map((item) => {
      const by = undoneBy.get(item.id);
      return item.kind === 'change' && by !== undefined ? { ...item, undoneBy: by } : item;
    }),
  };
}
