import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import * as path from 'node:path';

import { GuardedInstanceFs } from '../../integration/instance-fs/index.ts';
import { runHistory, runUndo } from './history.ts';

async function packWithOneChange(): Promise<{ dir: string; fs: GuardedInstanceFs }> {
  const dir = await mkdtemp(path.join(tmpdir(), 'mpa-cli-hist-'));
  const fs = new GuardedInstanceFs({ now: () => '2026-12-04T12-00-00-000Z' });
  await writeFile(path.join(dir, 'options.txt'), 'before');
  await fs.apply(
    fs.plan(dir, [
      { kind: 'write', relPath: 'options.txt', contents: 'after' },
      { kind: 'write', relPath: 'mods/new.pw.toml', contents: 'n' },
    ]),
    { confirm: true, label: 'build' },
  );
  return { dir, fs };
}

test('history lists the change with its label; JSON is valid', async (t) => {
  const { dir, fs } = await packWithOneChange();
  t.after(() => rm(dir, { recursive: true, force: true }));
  let text = '';
  assert.equal(await runHistory({ instancePath: dir }, fs, (s) => (text += s)), 0);
  assert.match(text, /2026-12-04T12-00-00-000Z\s+build/);
  let json = '';
  await runHistory({ instancePath: dir, json: true }, fs, (s) => (json += s));
  assert.equal(JSON.parse(json).items[0].entry.label, 'build');
});

test('undo previews by default (exit 0, nothing written) and applies with --apply', async (t) => {
  const { dir, fs } = await packWithOneChange();
  t.after(() => rm(dir, { recursive: true, force: true }));
  let preview = '';
  assert.equal(await runUndo({ instancePath: dir }, fs, (s) => (preview += s)), 0);
  assert.match(preview, /Puts back 1 file\(s\), removes 1 file\(s\)/);
  assert.match(preview, /Preview only/);
  assert.equal(await readFile(path.join(dir, 'options.txt'), 'utf8'), 'after');

  let applied = '';
  assert.equal(await runUndo({ instancePath: dir, apply: true }, fs, (s) => (applied += s)), 0);
  assert.match(applied, /Undone\. This undo is itself recorded/);
  assert.equal(await readFile(path.join(dir, 'options.txt'), 'utf8'), 'before');
  assert.deepEqual((await readdir(dir)).sort(), ['.mpa-backups', 'options.txt']);
});

test('undo refuses (exit 1) when files were edited since, and --force overrides', async (t) => {
  const { dir, fs } = await packWithOneChange();
  t.after(() => rm(dir, { recursive: true, force: true }));
  await writeFile(path.join(dir, 'options.txt'), 'edited by me');
  let out = '';
  assert.equal(await runUndo({ instancePath: dir, apply: true }, fs, (s) => (out += s)), 1);
  assert.match(out, /--force/);
  assert.equal(await readFile(path.join(dir, 'options.txt'), 'utf8'), 'edited by me');
  assert.equal(await runUndo({ instancePath: dir, apply: true, force: true }, fs, () => undefined), 0);
  assert.equal(await readFile(path.join(dir, 'options.txt'), 'utf8'), 'before');
});
