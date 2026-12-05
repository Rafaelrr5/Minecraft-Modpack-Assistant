/**
 * Parse-back validation of a change entry (spec 0028, Constitution P3). A malformed entry is
 * reported, never thrown, so one damaged file cannot break the history listing (AC-9).
 */
import {
  CHANGE_ENTRY_SCHEMA,
  type ChangeEntry,
  type ChangeFileRecord,
  type ChangeTestResult,
  type FileState,
} from '../ports/instance-fs.ts';

export type ParsedEntry = { readonly ok: true; readonly entry: ChangeEntry } | { readonly ok: false; readonly reason: string };

const SHA256 = /^[0-9a-f]{64}$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** A safe instance-relative path: forward slashes, no absolute path, no `..` segment. */
function isSafeRelPath(value: unknown): value is string {
  if (typeof value !== 'string' || value.length === 0) return false;
  if (value.startsWith('/') || /^[a-zA-Z]:/.test(value) || value.includes('\\')) return false;
  return value.split('/').every((part) => part.length > 0 && part !== '..' && part !== '.');
}

function parseState(value: unknown): FileState | null {
  if (!isRecord(value)) return null;
  if (value.present === false) return { present: false };
  if (value.present === true && typeof value.sha256 === 'string' && SHA256.test(value.sha256)) {
    return { present: true, sha256: value.sha256 };
  }
  return null;
}

const TEST_OUTCOMES: readonly ChangeTestResult['outcome'][] = [
  'passed',
  'partial',
  'untestable',
  'not-available',
  'skipped',
  'failed',
  'timed-out',
];

/** The optional test-boot result (spec 0029 FR-14); an unreadable one is dropped, not fatal. */
function parseTestBoot(value: unknown): ChangeTestResult | undefined {
  if (!isRecord(value) || !TEST_OUTCOMES.includes(value.outcome as ChangeTestResult['outcome'])) return undefined;
  return {
    outcome: value.outcome as ChangeTestResult['outcome'],
    ...(value.keptDespiteFailure === true ? { keptDespiteFailure: true } : {}),
    ...(typeof value.durationMs === 'number' && value.durationMs >= 0 ? { durationMs: value.durationMs } : {}),
    ...(Array.isArray(value.excluded) && value.excluded.every((e) => typeof e === 'string')
      ? { excluded: value.excluded as string[] }
      : {}),
  };
}

/** Validate an entry's JSON text field by field. */
export function parseChangeEntry(text: string): ParsedEntry {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { ok: false, reason: 'the change record is not valid JSON' };
  }
  if (!isRecord(raw)) return { ok: false, reason: 'the change record is not an object' };
  if (raw.schema !== CHANGE_ENTRY_SCHEMA) return { ok: false, reason: `unknown record format: ${String(raw.schema)}` };
  if (typeof raw.id !== 'string' || raw.id.length === 0 || raw.id.includes('/') || raw.id.includes('\\')) {
    return { ok: false, reason: 'the change record has no valid id' };
  }
  if (typeof raw.createdAt !== 'string' || Number.isNaN(Date.parse(raw.createdAt))) {
    return { ok: false, reason: 'the change record has no valid time' };
  }
  if (typeof raw.label !== 'string') return { ok: false, reason: 'the change record has no label' };
  if (raw.status !== 'applying' && raw.status !== 'applied') {
    return { ok: false, reason: 'the change record has no valid status' };
  }
  if (!Array.isArray(raw.files)) return { ok: false, reason: 'the change record lists no files' };
  const files: ChangeFileRecord[] = [];
  for (const file of raw.files) {
    if (!isRecord(file) || !isSafeRelPath(file.relPath)) {
      return { ok: false, reason: 'the change record has an invalid file path' };
    }
    const before = parseState(file.before);
    const after = parseState(file.after);
    if (!before || !after) return { ok: false, reason: `the change record has an invalid state for ${file.relPath}` };
    files.push({ relPath: file.relPath, before, after });
  }
  if (!Array.isArray(raw.createdDirs) || !raw.createdDirs.every(isSafeRelPath)) {
    return { ok: false, reason: 'the change record has an invalid folder list' };
  }
  const testBoot = parseTestBoot(raw.testBoot);
  return {
    ok: true,
    entry: {
      schema: CHANGE_ENTRY_SCHEMA,
      id: raw.id,
      createdAt: raw.createdAt,
      label: raw.label,
      status: raw.status,
      files,
      createdDirs: [...raw.createdDirs],
      ...(testBoot ? { testBoot } : {}),
    },
  };
}
