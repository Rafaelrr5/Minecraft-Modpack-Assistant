/**
 * Spec 0028 contract tests — change history & undo through the REAL guarded seam on a temp dir.
 * One test per acceptance criterion (AC-1 … AC-16).
 */
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import * as path from 'node:path';

import { applyUndo, listHistory, parseChangeEntry, planUndo, renderHistory, renderUndoPlan } from '../../core/history/index.ts';
import type { ChangeEntry, FileChange } from '../../core/ports/instance-fs.ts';
import { GuardedInstanceFs } from './guarded-instance-fs.ts';

async function instance(t: TestContext): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), 'mpa-hist-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

/** A fresh seam whose ids are predictable and strictly increasing. */
function seam(): GuardedInstanceFs {
  let n = 0;
  return new GuardedInstanceFs({ now: () => `2026-12-04T10-00-00-${String(++n).padStart(3, '0')}Z` });
}

const sha = (bytes: string | Uint8Array): string => createHash('sha256').update(bytes).digest('hex');

async function apply(fs: GuardedInstanceFs, dir: string, changes: FileChange[], label = 'test') {
  return fs.apply(fs.plan(dir, changes), { confirm: true, label });
}

/** Every file under `dir` except the history folder, with contents — the user-visible state. */
async function snapshot(dir: string): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  const walk = async (rel: string): Promise<void> => {
    for (const e of await readdir(path.join(dir, rel), { withFileTypes: true })) {
      const child = rel ? `${rel}/${e.name}` : e.name;
      if (child === '.mpa-backups') continue;
      if (e.isDirectory()) {
        out[`${child}/`] = '<dir>';
        await walk(child);
      } else out[child] = await readFile(path.join(dir, child), 'latin1');
    }
  };
  await walk('');
  return out;
}

async function undo(fs: GuardedInstanceFs, dir: string, opts: { id?: string; force?: boolean } = {}) {
  const plan = await planUndo(fs, dir, opts);
  return { plan, result: await applyUndo(fs, plan, { confirm: true }) };
}

async function readEntry(dir: string, id: string): Promise<ChangeEntry> {
  const parsed = parseChangeEntry(await readFile(path.join(dir, '.mpa-backups', id, '.mpa-change.json'), 'utf8'));
  assert.ok(parsed.ok, parsed.ok ? '' : parsed.reason);
  return parsed.entry;
}

test('FR-1: the entry records label, before/after hashes and created folders, matching disk', async (t) => {
  const dir = await instance(t);
  const fs = seam();
  await writeFile(path.join(dir, 'pack.toml'), 'old');
  const r = await apply(fs, dir, [
    { kind: 'write', relPath: 'pack.toml', contents: 'new ✓' },
    { kind: 'write-bytes', relPath: 'mods/a.jar', contents: new Uint8Array([1, 2, 3]) },
  ], 'build');
  assert.ok(r.changeId);
  const entry = await readEntry(dir, r.changeId);
  assert.equal(entry.label, 'build');
  assert.equal(entry.status, 'applied');
  assert.deepEqual(entry.createdDirs, ['mods']);
  const pack = entry.files.find((f) => f.relPath === 'pack.toml');
  assert.deepEqual(pack?.before, { present: true, sha256: sha('old') });
  assert.deepEqual(pack?.after, { present: true, sha256: sha(await readFile(path.join(dir, 'pack.toml'))) });
  const jar = entry.files.find((f) => f.relPath === 'mods/a.jar');
  assert.deepEqual(jar?.before, { present: false });
  assert.equal(await readFile(path.join(dir, '.mpa-backups', r.changeId, 'pack.toml'), 'utf8'), 'old');
});

test('AC-1: undoing a build into an empty folder leaves only the history', async (t) => {
  const dir = await instance(t);
  const fs = seam();
  await apply(fs, dir, [
    { kind: 'write', relPath: 'pack.toml', contents: 'p' },
    { kind: 'write', relPath: 'index.toml', contents: 'i' },
    { kind: 'write', relPath: 'mods/sodium.pw.toml', contents: 's' },
    { kind: 'write', relPath: 'config/deep/x.toml', contents: 'x' },
  ], 'build');
  const { plan, result } = await undo(fs, dir);
  assert.equal(plan.refusal, undefined);
  assert.equal(result.applied, true);
  assert.deepEqual(await readdir(dir), ['.mpa-backups']);
});

test('AC-2: undoing an install removes its jars and leaves the build byte-identical', async (t) => {
  const dir = await instance(t);
  const fs = seam();
  await apply(fs, dir, [
    { kind: 'write', relPath: 'pack.toml', contents: 'p' },
    { kind: 'write', relPath: 'mods/sodium.pw.toml', contents: 's' },
  ], 'build');
  const afterBuild = await snapshot(dir);
  await apply(fs, dir, [
    { kind: 'write-bytes', relPath: 'mods/sodium.jar', contents: new Uint8Array([9, 9]) },
    { kind: 'write-bytes', relPath: 'mods/lithium.jar', contents: new Uint8Array([8]) },
  ], 'install');
  const { result, plan } = await undo(fs, dir);
  assert.equal(plan.entry?.label, 'install');
  assert.equal(result.applied, true);
  assert.deepEqual(await snapshot(dir), afterBuild);
});

test('AC-3: overwritten and deleted files come back with their original bytes', async (t) => {
  const dir = await instance(t);
  const fs = seam();
  const original = new Uint8Array([0, 255, 13, 10, 0, 7]);
  await mkdir(path.join(dir, 'config'));
  await writeFile(path.join(dir, 'config', 'a.bin'), original);
  await writeFile(path.join(dir, 'config', 'b.txt'), 'line1\r\nline2\n');
  const before = await snapshot(dir);
  await apply(fs, dir, [
    { kind: 'write', relPath: 'config/a.bin', contents: 'replaced' },
    { kind: 'delete', relPath: 'config/b.txt' },
  ]);
  await undo(fs, dir);
  assert.deepEqual(await snapshot(dir), before);
  assert.equal(sha(await readFile(path.join(dir, 'config', 'a.bin'))), sha(original));
});

test('AC-4: an edit made after the change blocks undo; --force proceeds and keeps the edit in a backup', async (t) => {
  const dir = await instance(t);
  const fs = seam();
  await writeFile(path.join(dir, 'options.txt'), 'v1');
  await apply(fs, dir, [{ kind: 'write', relPath: 'options.txt', contents: 'v2' }]);
  await writeFile(path.join(dir, 'options.txt'), 'my own edit');

  const blocked = await planUndo(fs, dir);
  assert.deepEqual(blocked.drift, ['options.txt']);
  assert.match(blocked.refusal ?? '', /changed after this change/);
  assert.equal((await applyUndo(fs, blocked, { confirm: true })).applied, false);
  assert.equal(await readFile(path.join(dir, 'options.txt'), 'utf8'), 'my own edit');

  const { result } = await undo(fs, dir, { force: true });
  assert.equal(result.applied, true);
  assert.equal(await readFile(path.join(dir, 'options.txt'), 'utf8'), 'v1');
  assert.equal(
    await readFile(path.join(dir, '.mpa-backups', result.changeId ?? '', 'options.txt'), 'utf8'),
    'my own edit',
  );
});

test('AC-5: undo without confirmation writes nothing', async (t) => {
  const dir = await instance(t);
  const fs = seam();
  await apply(fs, dir, [{ kind: 'write', relPath: 'a.txt', contents: 'a' }]);
  const before = await snapshot(dir);
  const historyBefore = await readdir(path.join(dir, '.mpa-backups'));
  const plan = await planUndo(fs, dir);
  const result = await applyUndo(fs, plan, { confirm: false });
  assert.equal(result.applied, false);
  assert.deepEqual(await snapshot(dir), before);
  assert.deepEqual(await readdir(path.join(dir, '.mpa-backups')), historyBefore);
});

test('AC-6: undoing the undo restores the state after the original change (redo)', async (t) => {
  const dir = await instance(t);
  const fs = seam();
  await writeFile(path.join(dir, 'a.txt'), 'orig');
  await apply(fs, dir, [
    { kind: 'write', relPath: 'a.txt', contents: 'changed' },
    { kind: 'write', relPath: 'new/b.txt', contents: 'b' },
  ]);
  const afterChange = await snapshot(dir);
  await undo(fs, dir);
  assert.equal(await readFile(path.join(dir, 'a.txt'), 'utf8'), 'orig');
  const listed = await listHistory(fs, dir);
  const original = listed.items.find((i) => i.kind === 'change' && i.entry.label === 'test');
  assert.ok(original?.kind === 'change' && original.undoneBy === listed.items[0]?.id, 'the list says it was undone');
  const { plan } = await undo(fs, dir); // the newest entry is now the undo itself
  assert.match(plan.entry?.label ?? '', /^undo /);
  assert.deepEqual(await snapshot(dir), afterChange);
});

test('AC-7: a missing or tampered backup copy refuses before any write', async (t) => {
  const dir = await instance(t);
  const fs = seam();
  await writeFile(path.join(dir, 'a.txt'), 'orig');
  await writeFile(path.join(dir, 'b.txt'), 'orig-b');
  const r = await apply(fs, dir, [
    { kind: 'write', relPath: 'a.txt', contents: 'x' },
    { kind: 'write', relPath: 'b.txt', contents: 'y' },
  ]);
  const before = await snapshot(dir);
  await writeFile(path.join(dir, '.mpa-backups', r.changeId ?? '', 'b.txt'), 'tampered');
  const tampered = await planUndo(fs, dir);
  assert.match(tampered.refusal ?? '', /not the original/);
  assert.equal((await applyUndo(fs, tampered, { confirm: true })).applied, false);
  await rm(path.join(dir, '.mpa-backups', r.changeId ?? '', 'b.txt'));
  const missing = await planUndo(fs, dir);
  assert.match(missing.refusal ?? '', /missing/);
  assert.deepEqual(await snapshot(dir), before);
});

test('AC-8: an old backup folder without a record is listed as not undoable', async (t) => {
  const dir = await instance(t);
  const fs = seam();
  await mkdir(path.join(dir, '.mpa-backups', '2026-09-01T00-00-00-000Z', 'mods'), { recursive: true });
  await writeFile(path.join(dir, '.mpa-backups', '2026-09-01T00-00-00-000Z', 'mods', 'x.pw.toml'), 'x');
  await mkdir(path.join(dir, '.mpa-backups', '2026-09-02T00-00-00-000Z')); // empty: skipped
  const history = await listHistory(fs, dir);
  assert.deepEqual(history.items.map((i) => [i.kind, i.id]), [['legacy', '2026-09-01T00-00-00-000Z']]);
  const plan = await planUndo(fs, dir, { id: '2026-09-01T00-00-00-000Z' });
  assert.match(plan.refusal ?? '', /before change history existed/);
  assert.match(renderHistory(history), /old backup/);
});

test('AC-9: a malformed record does not break the listing', async (t) => {
  const dir = await instance(t);
  const fs = seam();
  const good = await apply(fs, dir, [{ kind: 'write', relPath: 'a.txt', contents: 'a' }]);
  await mkdir(path.join(dir, '.mpa-backups', '2026-12-04T09-00-00-000Z'));
  await writeFile(path.join(dir, '.mpa-backups', '2026-12-04T09-00-00-000Z', '.mpa-change.json'), '{"schema": broken');
  const history = await listHistory(fs, dir);
  assert.deepEqual(history.items.map((i) => i.kind), ['change', 'unreadable']);
  assert.equal(history.items[0]?.id, good.changeId);
  assert.equal(parseChangeEntry('{"schema":"mpa-change/1","id":"x","createdAt":"nope"}').ok, false);
  assert.equal(
    parseChangeEntry(JSON.stringify({
      schema: 'mpa-change/1', id: 'x', createdAt: '2026-12-04T00:00:00Z', label: 'l', status: 'applied',
      files: [{ relPath: '../escape', before: { present: false }, after: { present: false } }], createdDirs: [],
    })).ok,
    false,
    'a record may never point outside the instance',
  );
});

test('AC-10: an entry left "applying" with only some files written undoes back to before', async (t) => {
  const dir = await instance(t);
  const fs = seam();
  await writeFile(path.join(dir, 'a.txt'), 'A0');
  await writeFile(path.join(dir, 'b.txt'), 'B0');
  const r = await apply(fs, dir, [
    { kind: 'write', relPath: 'a.txt', contents: 'A1' },
    { kind: 'write', relPath: 'b.txt', contents: 'B1' },
    { kind: 'write', relPath: 'c.txt', contents: 'C1' },
  ]);
  // Simulate a crash after the first write: put b and c back to "before", mark the entry applying.
  await writeFile(path.join(dir, 'b.txt'), 'B0');
  await rm(path.join(dir, 'c.txt'));
  await writeFile(path.join(dir, 'c.txt.' + r.changeId + '.mpa-tmp'), 'half');
  const entryPath = path.join(dir, '.mpa-backups', r.changeId ?? '', '.mpa-change.json');
  const entry = JSON.parse(await readFile(entryPath, 'utf8'));
  await writeFile(entryPath, JSON.stringify({ ...entry, status: 'applying' }));

  assert.match(renderHistory(await listHistory(fs, dir)), /INTERRUPTED/);
  const { plan, result } = await undo(fs, dir);
  assert.deepEqual(plan.drift, [], 'a half-done change is not drift');
  assert.deepEqual(plan.leftoverTempFiles, [`c.txt.${r.changeId}.mpa-tmp`]);
  assert.equal(result.applied, true);
  assert.deepEqual(await snapshot(dir), { 'a.txt': 'A0', 'b.txt': 'B0' });
});

test('AC-11: a planned write into the history folder is refused before anything is written', async (t) => {
  const dir = await instance(t);
  const fs = seam();
  for (const relPath of ['.mpa-backups/x/evil.txt', '.MPA-BACKUPS/x.txt', '.mpa-change.json']) {
    await assert.rejects(
      apply(fs, dir, [{ kind: 'write', relPath: 'ok.txt', contents: 'ok' }, { kind: 'write', relPath, contents: 'x' }]),
      /change history/,
    );
  }
  assert.deepEqual(await readdir(dir), []);
});

test('AC-12: two applies started at the same instant get separate entries and folders', async (t) => {
  const dir = await instance(t);
  const fs = new GuardedInstanceFs({ now: () => '2026-12-04T10-00-00-000Z' });
  const [a, b] = await Promise.all([
    apply(fs, dir, [{ kind: 'write', relPath: 'a.txt', contents: 'a' }], 'first'),
    apply(fs, dir, [{ kind: 'write', relPath: 'b.txt', contents: 'b' }], 'second'),
  ]);
  assert.notEqual(a.changeId, b.changeId);
  const history = await listHistory(fs, dir);
  assert.deepEqual(
    history.items.map((i) => (i.kind === 'change' ? i.entry.label : i.kind)).sort(),
    ['first', 'second'],
  );
  assert.equal(history.items[0]?.id, '2026-12-04T10-00-00-000Z-2', 'the later claim is listed first');
});

test('AC-13: undo removes folders the change created once empty, never older or non-empty ones', async (t) => {
  const dir = await instance(t);
  const fs = seam();
  await mkdir(path.join(dir, 'config'));
  await apply(fs, dir, [
    { kind: 'write', relPath: 'config/new/deep/a.toml', contents: 'a' },
    { kind: 'write', relPath: 'kubejs/server_scripts/q.js', contents: 'q' },
  ]);
  await writeFile(path.join(dir, 'kubejs', 'mine.js'), 'user file'); // user adds a file in a created folder
  await undo(fs, dir);
  assert.ok((await stat(path.join(dir, 'config'))).isDirectory(), 'pre-existing folder kept');
  assert.deepEqual(await readdir(path.join(dir, 'config')), []);
  assert.deepEqual(await readdir(path.join(dir, 'kubejs')), ['mine.js'], 'non-empty created folder kept');
});

test('AC-14: a change naming one file twice in different letter case is refused', async (t) => {
  const dir = await instance(t);
  const fs = seam();
  await assert.rejects(
    apply(fs, dir, [
      { kind: 'write', relPath: 'mods/A.jar', contents: '1' },
      { kind: 'write', relPath: 'mods/a.jar', contents: '2' },
    ]),
    /twice/,
  );
  assert.deepEqual(await readdir(dir), []);
});

test('AC-15: a backup copy changed between preview and confirmation refuses before writing', async (t) => {
  const dir = await instance(t);
  const fs = seam();
  await writeFile(path.join(dir, 'a.txt'), 'orig');
  await writeFile(path.join(dir, 'b.txt'), 'orig-b');
  const r = await apply(fs, dir, [
    { kind: 'write', relPath: 'a.txt', contents: 'x' },
    { kind: 'write', relPath: 'b.txt', contents: 'y' },
  ]);
  const plan = await planUndo(fs, dir);
  assert.equal(plan.refusal, undefined);
  await writeFile(path.join(dir, '.mpa-backups', r.changeId ?? '', 'b.txt'), 'swapped after preview');
  const before = await snapshot(dir);
  await assert.rejects(applyUndo(fs, plan, { confirm: true }), /changed since this change was planned/);
  assert.deepEqual(await snapshot(dir), before);
});

test('AC-16: a write failing half-way says how to undo, and undo restores every file', async (t) => {
  const dir = await instance(t);
  const fs = new GuardedInstanceFs({ now: () => '2026-12-04T11-00-00-000Z' });
  await mkdir(path.join(dir, 'mods'));
  await writeFile(path.join(dir, 'mods', 'a.jar'), 'A0');
  const before = await snapshot(dir);
  // The second step needs a folder where the first step has just put a file, so pass 2 fails there.
  await assert.rejects(
    apply(fs, dir, [
      { kind: 'write', relPath: 'mods/a.jar', contents: 'A1' },
      { kind: 'write', relPath: 'extra', contents: 'a file' },
      { kind: 'write', relPath: 'extra/inside.txt', contents: 'cannot land' },
    ]),
    /interrupted after 2 of 3.*mpa undo --instance .* --id 2026-12-04T11-00-00-000Z/s,
  );
  assert.equal(await readFile(path.join(dir, 'mods', 'a.jar'), 'utf8'), 'A1', 'the first step did land');
  const entry = await readEntry(dir, '2026-12-04T11-00-00-000Z');
  assert.equal(entry.status, 'applying');

  const { plan, result } = await undo(fs, dir);
  assert.deepEqual(plan.drift, []);
  assert.match(renderUndoPlan(plan), /put back/);
  assert.equal(result.applied, true);
  assert.deepEqual(await snapshot(dir), before);
});

test('spec 0029 FR-14/AC-24: a change keeps its test result; older entries read "not tested" and still undo', async (t) => {
  const dir = await instance(t);
  const fs = seam();
  const old = await apply(fs, dir, [{ kind: 'write', relPath: 'mods/a.jar', contents: 'a' }], 'build');
  const tested = await fs.apply(fs.plan(dir, [{ kind: 'write', relPath: 'mods/b.jar', contents: 'b' }]), {
    confirm: true,
    label: 'install',
    testBoot: { outcome: 'partial', durationMs: 61_000, excluded: ['Sodium'] },
  });
  const entry = await readEntry(dir, tested.changeId!);
  assert.deepEqual(entry.testBoot, { outcome: 'partial', durationMs: 61_000, excluded: ['Sodium'] });
  assert.equal((await readEntry(dir, old.changeId!)).testBoot, undefined);
  const text = renderHistory(await listHistory(fs, dir));
  assert.match(text, /install .*partly tested \(left out: Sodium\)/);
  assert.match(text, /build .*not tested/);
  const { result } = await undo(fs, dir, { id: old.changeId! });
  assert.equal(result.applied, true, 'an entry written before spec 0029 still undoes');
});

test('spec 0029 FR-14: an unreadable test result is dropped, never fatal', () => {
  const parsed = parseChangeEntry(
    JSON.stringify({ schema: 'mpa-change/1', id: 'x', createdAt: '2026-12-04T10:00:00Z', label: 'l', status: 'applied', files: [], createdDirs: [], testBoot: { outcome: 'bogus' } }),
  );
  assert.equal(parsed.ok, true);
  assert.equal(parsed.ok && parsed.entry.testBoot, undefined);
});
