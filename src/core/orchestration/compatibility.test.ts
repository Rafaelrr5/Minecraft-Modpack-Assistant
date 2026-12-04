import { test } from 'node:test';
import assert from 'node:assert/strict';

import type { Loader, ModFile, ReleaseChannel } from '../domain/index.ts';
import { pickCompatibleFile } from './compatibility.ts';

const fabric: Loader = { family: 'fabric', version: '0.16.14' };

function file(versionId: string, releaseChannel?: ReleaseChannel, gameVersion = '1.21.1'): ModFile {
  return {
    provider: 'test',
    projectId: 'p',
    versionId,
    versionNumber: versionId,
    displayName: versionId,
    fileName: `${versionId}.jar`,
    size: 1,
    hashes: { sha1: 'a'.repeat(40) },
    loaders: ['fabric'],
    gameVersions: [gameVersion],
    dependencies: [],
    side: 'both',
    downloadUrl: `https://example.invalid/${versionId}.jar`,
    ...(releaseChannel ? { releaseChannel } : {}),
  };
}

test('FR-11: a newer beta loses to an older compatible release', () => {
  const picked = pickCompatibleFile(
    [file('0.8.14-beta.3', 'beta'), file('0.8.14-beta.2', 'beta'), file('0.8.13', 'release')],
    fabric,
    '1.21.1',
  );
  assert.equal(picked?.versionId, '0.8.13');
});

test('FR-11: with no compatible release, the newest beta is pinned, then alpha', () => {
  assert.equal(
    pickCompatibleFile([file('2-alpha', 'alpha'), file('1-beta', 'beta')], fabric, '1.21.1')?.versionId,
    '1-beta',
  );
  assert.equal(pickCompatibleFile([file('2-alpha', 'alpha')], fabric, '1.21.1')?.versionId, '2-alpha');
});

test('FR-11: an incompatible release never beats a compatible beta', () => {
  const picked = pickCompatibleFile(
    [file('1-beta', 'beta'), file('old-release', 'release', '1.20.1')],
    fabric,
    '1.21.1',
  );
  assert.equal(picked?.versionId, '1-beta');
});

test('FR-11: an unlabelled file counts as a release (the catalog did not say)', () => {
  assert.equal(
    pickCompatibleFile([file('2-beta', 'beta'), file('1-unlabelled')], fabric, '1.21.1')?.versionId,
    '1-unlabelled',
  );
  // Among same-rank files the provider's newest-first order still wins.
  assert.equal(
    pickCompatibleFile([file('2-unlabelled'), file('1', 'release')], fabric, '1.21.1')?.versionId,
    '2-unlabelled',
  );
});
