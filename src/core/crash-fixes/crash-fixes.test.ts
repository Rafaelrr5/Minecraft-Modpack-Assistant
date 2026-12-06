import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { runDiagnosis } from '../crash-diagnosis/diagnose.ts';
import { parseMinecraftVersion, type PackState, type PackStateMod } from '../domain/index.ts';
import type { LaunchProfile } from '../build/types.ts';
import { planCrashFixes, type PlanCrashFixesDeps } from './plan.ts';
import { nextLaunchProfile, nextPackState, selectFixes } from './request.ts';
import type { CrashFixPlan, PackSnapshot } from './types.ts';
import { FakeCatalog, standardCatalog } from './__fixtures__/fake-catalog.ts';

function fixture(name: string): string {
  return readFileSync(fileURLToPath(new URL(`../crash-diagnosis/__fixtures__/${name}`, import.meta.url)), 'utf8');
}

function pack(mods: readonly PackStateMod[], minecraft = '1.21.1'): PackState {
  return {
    name: 'Fix Test',
    packVersion: '0.1.0',
    minecraft: parseMinecraftVersion(minecraft),
    loader: { family: 'fabric', version: '0.16.5' },
    mods,
  };
}

function profile(java: 8 | 16 | 17 | 21, xmxMb: number, minecraft = '1.21.1'): LaunchProfile {
  return {
    name: 'Fix Test',
    minecraftVersion: minecraft,
    loader: { family: 'fabric', version: '0.16.5' },
    java: { majorVersion: java, rationale: 'test' },
    memory: { xmxMb, jvmArgs: [`-Xmx${xmxMb}m`], rationale: 'test' },
    source: 'packwiz',
    generatedBy: 'test',
  };
}

async function plan(log: string, snapshot: PackSnapshot, deps: Partial<PlanCrashFixesDeps> & { provider: PlanCrashFixesDeps['provider'] }): Promise<CrashFixPlan> {
  const report = runDiagnosis({ logText: log, context: { minecraftVersion: snapshot.state.minecraft.raw, loader: 'fabric' } });
  return planCrashFixes(report, snapshot, deps);
}

test('AC-1: a mod built for another Minecraft version is replaced by its newest release for the pack', async () => {
  const catalog = standardCatalog();
  const state = pack([catalog.pinned('fabric-api', 'fapi-old')]);
  const result = await plan(fixture('wrong-game-version.log'), { state, profile: profile(21, 4096) }, { provider: catalog });

  assert.equal(result.proposals.length, 1);
  const fix = result.proposals[0]!;
  assert.equal(fix.number, 1);
  assert.equal(fix.kind, 'update-mod');
  assert.equal(fix.label, 'Fix: replace fabric-api with its 1.21.1 build');
  assert.match(fix.summary, /0\.92\.13\+1\.20\.1/);
  assert.match(fix.summary, /0\.116\.7\+1\.21\.1/, 'the newest release, not the newer beta (spec 0006 FR-11)');
  assert.equal(fix.removesMod, false);
  const change = fix.modChanges[0]!;
  assert.equal(change.action, 'replace');
  assert.equal(change.after?.versionId, 'fapi-new');
  assert.equal(change.after?.slug, 'fabric-api', 'the pack keeps its own slug');
});

test('AC-2: with no build for the pack\'s version, removal is proposed, needs its own choice and warns about worlds', async () => {
  const catalog = new FakeCatalog([
    {
      slug: 'fabric-api',
      projectId: 'P7dR8mSH',
      name: 'Fabric API',
      builds: [{ versionId: 'fapi-old', versionNumber: '0.92.13+1.20.1', gameVersions: ['1.20.1'], published: '2025-01-01' }],
    },
  ]);
  const state = pack([catalog.pinned('fabric-api', 'fapi-old')]);
  const result = await plan(fixture('wrong-game-version.log'), { state, profile: null }, { provider: catalog });
  const fix = result.proposals[0]!;
  assert.equal(fix.kind, 'remove-mod');
  assert.equal(fix.removesMod, true);
  assert.ok(fix.warnings.some((w) => /blocks and items/.test(w)));
  assert.deepEqual(nextPackState(state, [fix]).mods, []);
});

test('AC-3: a missing dependency is added with the mods it needs; an unknown name is "can\'t fix"', async () => {
  const catalog = standardCatalog();
  const state = pack([catalog.pinned('createaddition', 'ca-1')]);
  const result = await plan(fixture('missing-dependency.log'), { state, profile: null }, { provider: catalog });
  const fix = result.proposals[0]!;
  assert.equal(fix.kind, 'add-dependency');
  assert.deepEqual(
    fix.modChanges.map((c) => [c.action, c.slug, c.requiredBy ?? null]),
    [
      ['add', 'create', null],
      ['add', 'flywheel', 'create'],
    ],
  );
  assert.match(fix.summary, /Create 6\.0\.0/);
  assert.match(fix.summary, /Flywheel/);

  const empty = new FakeCatalog([]);
  const unknown = await plan(fixture('missing-dependency.log'), { state, profile: null }, { provider: empty });
  assert.equal(unknown.proposals.length, 0);
  const item = unknown.items[0]!;
  assert.equal(item.status, 'not-fixable');
  assert.match(item.status === 'not-fixable' ? item.reason : '', /Couldn't find a mod called "create"/);
});

test('AC-4: a client mod on a server is marked client-only and its jar leaves this folder', async () => {
  const catalog = standardCatalog();
  const state = pack([catalog.pinned('clientmod', 'cm-1')]);
  const result = await plan(fixture('invalid-side.log'), { state, profile: null }, { provider: catalog, jarsPresent: ['clientmod-1.0.0.jar'] });
  const fix = result.proposals[0]!;
  assert.equal(fix.kind, 'set-side');
  assert.equal(fix.removeJarHere, true);
  assert.equal(fix.modChanges[0]!.after?.side, 'client');
  assert.match(fix.summary, /off the server/);

  // Once marked client-only and gone from the folder, the same log reads as already fixed (FR-14).
  const fixed = await plan(fixture('invalid-side.log'), { state: nextPackState(state, [fix]), profile: null }, { provider: catalog, jarsPresent: [] });
  assert.equal(fixed.items[0]!.status, 'already-fixed');
});

test('AC-5: a mixin failure updates the mod when a newer build exists, else proposes removal', async () => {
  const catalog = standardCatalog();
  const old = await plan(fixture('mixin-apply.log'), { state: pack([catalog.pinned('sodium', 'sod-1')]), profile: null }, { provider: catalog });
  assert.equal(old.proposals[0]!.kind, 'update-mod');
  assert.equal(old.proposals[0]!.modChanges[0]!.after?.versionId, 'sod-2');

  const newest = await plan(fixture('mixin-apply.log'), { state: pack([catalog.pinned('sodium', 'sod-2')]), profile: null }, { provider: catalog });
  assert.equal(newest.proposals[0]!.kind, 'remove-mod');
  assert.match(newest.proposals[0]!.details ?? '', /already the newest build/);
});

test('AC-6: wrong Java — fix the launch settings, or say which Java the launcher should use', async () => {
  const catalog = standardCatalog();
  const state = pack([]);
  const wrong = await plan(fixture('wrong-java.log'), { state, profile: profile(17, 4096) }, { provider: catalog });
  const fix = wrong.proposals[0]!;
  assert.equal(fix.kind, 'set-java');
  assert.deepEqual(fix.launchChange, { field: 'java', from: 17, to: 21 });
  const next = nextLaunchProfile(profile(17, 4096), [fix], '1.21.1');
  assert.equal(next?.java.majorVersion, 21);

  const launcher = { discoverJdks: async () => [{ majorVersion: 21, javaPath: 'C:/jdk-21/bin/java.exe' }] };
  const right = await plan(fixture('wrong-java.log'), { state, profile: profile(21, 4096) }, { provider: catalog, launcher });
  const item = right.items[0]!;
  assert.equal(item.status, 'already-fixed');
  assert.match(item.status === 'already-fixed' ? item.message : '', /choose Java 21 in your launcher.*C:\/jdk-21/);

  // A class built for Java 21 in a 1.20.1 pack (Java 17) is not "fixed" by changing the pack's Java.
  const older = await plan(fixture('wrong-java.log'), { state: pack([], '1.20.1'), profile: profile(17, 4096, '1.20.1') }, { provider: catalog });
  assert.equal(older.items[0]!.status, 'not-fixable');
});

test('AC-7: out of memory raises -Xmx to the 0002 figure, honours a cap, and reports when already there', async () => {
  const catalog = standardCatalog();
  const state = pack([catalog.pinned('heavymod', 'hm-1'), catalog.pinned('create', 'create-6')]);
  const raised = await plan(fixture('oom.log'), { state, profile: profile(21, 2048) }, { provider: catalog });
  const fix = raised.proposals[0]!;
  assert.equal(fix.kind, 'set-memory');
  assert.ok(fix.launchChange!.to > 2048, `raised above 2048 MB, got ${fix.launchChange!.to}`);
  const next = nextLaunchProfile(profile(21, 2048), [fix], '1.21.1');
  assert.deepEqual(next?.memory.jvmArgs, [`-Xmx${fix.launchChange!.to}m`]);

  const capped = await plan(fixture('oom.log'), { state, profile: profile(21, 2048) }, { provider: catalog, maxXmxMb: fix.launchChange!.to - 10 });
  assert.equal(capped.proposals[0]!.launchChange!.to, fix.launchChange!.to - 10);
  assert.match(capped.proposals[0]!.summary, /as much as this computer allows/);

  const already = await plan(fixture('oom.log'), { state, profile: profile(21, fix.launchChange!.to) }, { provider: catalog });
  assert.equal(already.items[0]!.status, 'already-fixed');
});

test('AC-8: an unreachable catalog means "can\'t fix", never a made-up fix', async () => {
  const catalog = standardCatalog();
  const state = pack([catalog.pinned('fabric-api', 'fapi-old')]);
  catalog.failing = true;
  const result = await plan(fixture('wrong-game-version.log'), { state, profile: null }, { provider: catalog });
  assert.equal(result.proposals.length, 0);
  const item = result.items[0]!;
  assert.equal(item.status, 'not-fixable');
  assert.match(item.status === 'not-fixable' ? item.reason : '', /Couldn't look up Fabric API/);
});

test('AC-14: "all" leaves removals out; two fixes changing one mod are refused together', async () => {
  const catalog = standardCatalog();
  const state = pack([catalog.pinned('sodium', 'sod-2'), catalog.pinned('createaddition', 'ca-1')]);
  const log = `${fixture('mixin-apply.log')}\n${fixture('missing-dependency.log')}`;
  const result = await plan(log, { state, profile: null }, { provider: catalog });
  const removal = result.proposals.find((p) => p.removesMod)!;
  const add = result.proposals.find((p) => p.kind === 'add-dependency')!;
  const all = selectFixes(result, 'all');
  assert.deepEqual(all.chosen.map((p) => p.number), [add.number]);
  assert.deepEqual(all.skippedRemovals.map((p) => p.number), [removal.number]);
  assert.deepEqual(selectFixes(result, [removal.number]).chosen.map((p) => p.kind), ['remove-mod']);
  assert.match(selectFixes(result, [9]).error ?? '', /no fix number 9/);

  const twice = { ...result, proposals: [...result.proposals, { ...removal, number: 99 }] };
  assert.match(selectFixes(twice, [removal.number, 99]).error ?? '', /both change sodium/);
});

test('a guessed mod name that matches nothing in the pack changes nothing (P5)', async () => {
  const catalog = standardCatalog();
  const result = await plan(fixture('generic.log'), { state: pack([catalog.pinned('sodium', 'sod-2')]), profile: null }, { provider: catalog });
  assert.equal(result.proposals.length, 0);
  assert.equal(result.items[0]!.status, 'not-fixable');
});
