/**
 * Tests for the IPC boundary guard (spec 0022, FR-3). They run under `npm test` with no Electron:
 * the guard is pure, so malformed payloads and untrusted senders are exercised directly.
 *
 * What they prove: a renderer cannot (a) reach a channel that does not exist, (b) send a payload
 * whose types differ from the contract, (c) smuggle extra keys past the type-erased boundary,
 * (d) call at all from a sub-frame or a foreign origin, or (e) navigate the window elsewhere.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { IPC } from './shared/ipc-contract.ts';
import {
  GUARDED_CHANNELS,
  type RendererTrust,
  checkSender,
  isAllowedNavigation,
  isAllowedPermission,
  isExternalWebLink,
  isTrustedRendererUrl,
  rendererTrust,
  validateInvocation,
  validateReply,
} from './shared/ipc-guard.ts';

const ok = (channel: string, args: readonly unknown[]): readonly unknown[] => {
  const result = validateInvocation(channel, args);
  assert.ok(result.ok, `expected ${channel} to be accepted, got: ${result.ok ? '' : result.reason}`);
  return result.args;
};

const refused = (channel: string, args: readonly unknown[]): string => {
  const result = validateInvocation(channel, args);
  assert.ok(!result.ok, `expected ${channel} to be refused, but it was accepted`);
  return result.reason;
};

// --- Channel surface ---

test('every contract channel is guarded, and nothing else is reachable', () => {
  const contract = Object.values(IPC).sort();
  assert.deepEqual([...GUARDED_CHANNELS].sort(), contract);
  assert.match(refused('mpa:not-a-channel', [{}]), /unknown channel/);
  // A near-miss on a real channel name must not fall through to the real handler.
  assert.match(refused(`${IPC.build} `, [{}]), /unknown channel/);
});

// --- Payload validation ---

const BUILD_OK = {
  loader: 'neoforge',
  minecraft: '1.21.1',
  include: ['jei', 'create'],
  instancePath: 'C:/games/pack',
  apply: true,
};

test('a well-formed payload passes and is rebuilt, not forwarded by reference', () => {
  const original = { ...BUILD_OK };
  const [rebuilt] = ok(IPC.build, [original]);
  assert.deepEqual(rebuilt, original);
  assert.notEqual(rebuilt, original, 'the guard must hand the core its own object');
});

test('wrong runtime types are refused even though TypeScript would accept the call site', () => {
  assert.match(refused(IPC.build, [{ ...BUILD_OK, instancePath: 42 }]), /instancePath must be a string/);
  assert.match(refused(IPC.build, [{ ...BUILD_OK, apply: 'yes' }]), /apply must be a boolean/);
  assert.match(refused(IPC.build, [{ ...BUILD_OK, include: 'jei' }]), /include must be an array/);
  assert.match(refused(IPC.build, [{ ...BUILD_OK, include: [1] }]), /include\[0\] must be a string/);
  assert.match(refused(IPC.build, [{ ...BUILD_OK, recommendLimit: -1 }]), /non-negative safe integer/);
  assert.match(refused(IPC.build, [{ ...BUILD_OK, recommendLimit: 1.5 }]), /non-negative safe integer/);
  assert.match(refused(IPC.build, [{ ...BUILD_OK, loader: 'modloader' }]), /loader must be one of/);
});

test('required fields must be present and non-empty', () => {
  const noPath: Record<string, unknown> = { ...BUILD_OK };
  delete noPath.instancePath;
  assert.match(refused(IPC.build, [noPath]), /instancePath is required/);
  assert.match(refused(IPC.build, [{ ...BUILD_OK, instancePath: '' }]), /must not be empty/);
  assert.match(refused(IPC.build, []), /argument 0 is required/);
  assert.match(refused(IPC.build, [null]), /must be an object/);
  assert.match(refused(IPC.build, ['../../etc/passwd']), /must be an object/);
});

test('unknown keys are refused, never silently forwarded to the core', () => {
  // `defPath` reads a file the UI never offers — exactly the kind of option that must not be
  // reachable from the renderer just because the type was erased.
  assert.match(
    refused(IPC.quests, [{ chapters: [] }, { instancePath: 'C:/games/pack', defPath: 'C:/evil.json' }]),
    /unknown key "defPath"/,
  );
  assert.match(refused(IPC.build, [{ ...BUILD_OK, describe: 'x' }]), /unknown key "describe"/);
});

test('prototype-polluting keys are refused outright', () => {
  const payload = JSON.parse('{"loader":"fabric","minecraft":"1.21.1","include":[],"__proto__":{"apply":true}}');
  const result = validateInvocation(IPC.orchestrate, [payload]);
  // Either the own-key check or the unknown-key check catches it; both are refusals.
  assert.ok(!result.ok);
});

test('oversized payloads are bounded', () => {
  assert.match(refused(IPC.build, [{ ...BUILD_OK, instancePath: 'a'.repeat(8_193) }]), /exceeds 8192 characters/);
  assert.match(
    refused(IPC.build, [{ ...BUILD_OK, include: Array.from({ length: 1_001 }, () => 'jei') }]),
    /exceeds 1000 entries/,
  );
  assert.match(refused(IPC.questsDescribe, ['x'.repeat(64_001), { instancePath: 'p' }]), /exceeds 64000 characters/);
});

test('extra positional arguments are refused', () => {
  assert.match(refused(IPC.build, [BUILD_OK, { apply: true }]), /takes at most 1 argument/);
});

test('doctor accepts an omitted payload but still rejects a malformed one', () => {
  const [options] = ok(IPC.doctor, []);
  assert.equal(options, undefined);
  ok(IPC.doctor, [{}]);
  ok(IPC.doctor, [{ instancePath: 'C:/games/pack' }]);
  assert.match(refused(IPC.doctor, [{ instancePath: 7 }]), /must be a string/);
  assert.match(refused(IPC.doctor, [{ instanceDir: 'C:/games/pack' }]), /unknown key/);
});

test('definition-carrying channels require a structurally plausible definition', () => {
  ok(IPC.quests, [{ chapters: [{ id: 'c1' }] }, { instancePath: 'C:/games/pack' }]);
  ok(IPC.kubejs, [{ files: [{ name: 'a.js' }] }, { instancePath: 'C:/games/pack' }]);
  assert.match(refused(IPC.quests, ['{"chapters":[]}', { instancePath: 'p' }]), /must be an object/);
  assert.match(refused(IPC.quests, [{ chapters: 'all' }, { instancePath: 'p' }]), /chapters must be an array/);
  assert.match(refused(IPC.kubejs, [{ files: [42] }, { instancePath: 'p' }]), /files\[0\] must be an object/);
});

test('migrate and diagnose carry their own required fields', () => {
  ok(IPC.migrate, [{ loader: 'fabric', fromMinecraft: '1.20.1', toMinecraft: '1.21.1', include: [] }]);
  assert.match(
    refused(IPC.migrate, [{ loader: 'fabric', fromMinecraft: '1.20.1', include: [] }]),
    /toMinecraft is required/,
  );
  ok(IPC.diagnose, [{ instancePath: 'C:/games/pack', mclogs: true }]);
  assert.match(refused(IPC.diagnose, [{ instancePath: 'C:/games/pack', mclogs: 1 }]), /must be a boolean/);
});

// --- Interactive replies ---

test('an interactive reply must be a bounded (sessionId, answer) pair', () => {
  const good = validateReply(['3', 'fabric please']);
  assert.ok(good.ok);
  assert.deepEqual(good.args, ['3', 'fabric please']);
  assert.ok(!validateReply(['3']).ok);
  assert.ok(!validateReply(['3', 'a', 'b']).ok);
  assert.ok(!validateReply([3, 'a']).ok);
  assert.ok(!validateReply(['3', { toString: 'nope' }]).ok);
});

// --- Sender trust ---

const DEV: RendererTrust = { devUrl: 'http://localhost:5173' };
const PACKAGED: RendererTrust = { rendererFileUrl: 'file:///C:/app/out/renderer/index.html' };

test('only the app renderer is a trusted URL', () => {
  assert.ok(isTrustedRendererUrl('http://localhost:5173/index.html', DEV));
  assert.ok(!isTrustedRendererUrl('http://localhost:5174/index.html', DEV));
  assert.ok(!isTrustedRendererUrl('https://evil.example/index.html', DEV));
  assert.ok(isTrustedRendererUrl('file:///C:/app/out/renderer/index.html', PACKAGED));
  assert.ok(!isTrustedRendererUrl('file:///C:/app/out/renderer/other.html', PACKAGED));
  assert.ok(!isTrustedRendererUrl('file:///C:/evil/index.html', PACKAGED));
  assert.ok(!isTrustedRendererUrl('not a url', PACKAGED));
  assert.ok(!isTrustedRendererUrl(null, PACKAGED));
  assert.ok(!isTrustedRendererUrl(undefined, DEV));
  // No trust configured at all trusts nothing.
  assert.ok(!isTrustedRendererUrl('http://localhost:5173/', {}));
});

test('a percent-encoded file path still matches its decoded entry', () => {
  // Platform-absolute path with a space (C:\Program Files\... on Windows, /Program Files/... on
  // POSIX); a hardcoded drive letter is not absolute on Linux and would resolve against cwd.
  const entry = resolve('/Program Files/mpa/out/renderer/index.html');
  const trust = rendererTrust(undefined, entry);
  const encoded = pathToFileURL(entry).href;
  assert.match(encoded, /Program%20Files/);
  assert.ok(isTrustedRendererUrl(trust.rendererFileUrl, trust));
  assert.ok(isTrustedRendererUrl(encoded, trust));
  assert.ok(!isTrustedRendererUrl(encoded.replace(/index\.html$/, 'evil.html'), trust));
});

test('a sub-frame or foreign sender may not call, a top-level app frame may', () => {
  assert.ok(checkSender({ url: 'file:///C:/app/out/renderer/index.html', parent: null }, PACKAGED).ok);

  const iframe = checkSender({ url: 'file:///C:/app/out/renderer/index.html', parent: {} }, PACKAGED);
  assert.ok(!iframe.ok);
  assert.match(iframe.reason, /sub-frame/);

  const foreign = checkSender({ url: 'https://evil.example/', parent: null }, PACKAGED);
  assert.ok(!foreign.ok);
  assert.match(foreign.reason, /not the app renderer/);

  const gone = checkSender(null, PACKAGED);
  assert.ok(!gone.ok);
  assert.match(gone.reason, /gone/);
});

// --- Window policy ---

test('navigation is confined to the app renderer', () => {
  assert.ok(isAllowedNavigation('file:///C:/app/out/renderer/index.html', PACKAGED));
  assert.ok(!isAllowedNavigation('https://modrinth.com', PACKAGED));
  assert.ok(!isAllowedNavigation('file:///C:/Windows/System32/drivers/etc/hosts', PACKAGED));
  assert.ok(!isAllowedNavigation('javascript:alert(1)', PACKAGED));
});

test('no web permission is ever granted', () => {
  for (const permission of ['media', 'geolocation', 'notifications', 'clipboard-read', 'midi', 'openExternal']) {
    assert.equal(isAllowedPermission(permission), false, `${permission} must be denied`);
  }
});

test('only http(s) targets may be handed to the external browser', () => {
  assert.ok(isExternalWebLink('https://modrinth.com'));
  assert.ok(isExternalWebLink('http://localhost:5173'));
  assert.ok(!isExternalWebLink('file:///C:/Windows/System32/cmd.exe'));
  assert.ok(!isExternalWebLink('javascript:alert(1)'));
  assert.ok(!isExternalWebLink('ms-settings:'));
  assert.ok(!isExternalWebLink('nonsense'));
});

// --- Wiring drift guards -------------------------------------------------------------------
// The policy above is only worth anything if the Electron layer actually runs it. `src/desktop/
// main/**` is excluded from the root typecheck/lint (spec 0022 FR-9), so these source-level checks
// are what keeps `npm run check` honest about the wiring; the runtime proof is the smoke harness.

const read = (relative: string): Promise<string> =>
  readFile(resolve(dirname(fileURLToPath(import.meta.url)), '../..', relative), 'utf8');

test('every IPC handler is registered through the guard, never bare', async () => {
  const source = await read('src/desktop/main/ipc.ts');
  assert.match(source, /guardInvocation/, 'main/ipc.ts must validate payloads at the boundary');
  // A bare `ipcMain.handle(` outside the single guarded `handle()` helper would bypass validation.
  const bare = source.match(/ipcMain\.handle\(/g) ?? [];
  assert.equal(bare.length, 1, 'exactly one ipcMain.handle call — inside the guarded helper');
});

test('the interactive reply path is guarded too', async () => {
  const source = await read('src/desktop/main/interactive.ts');
  assert.match(source, /guardReply/, 'interactive.ts must validate REPLY_EVENT payloads');
});

test('the main process installs the navigation, window-open and permission policies', async () => {
  const source = await read('src/desktop/main/index.ts');
  assert.match(source, /will-navigate/);
  assert.match(source, /will-frame-navigate/);
  assert.match(source, /setWindowOpenHandler/);
  assert.match(source, /will-attach-webview/);
  assert.match(source, /setPermissionRequestHandler/);
  assert.match(source, /setPermissionCheckHandler/);
  assert.match(source, /isAllowedNavigation/);
  assert.match(source, /isAllowedPermission/);
  assert.match(source, /webviewTag:\s*false/);
});

// --- spec 0028: history & undo ---

test('history/undo accept their documented options and refuse anything else', () => {
  assert.ok(validateInvocation(IPC.history, [{ instancePath: 'C:/games/pack' }]).ok);
  assert.ok(
    validateInvocation(IPC.undo, [{ instancePath: 'C:/games/pack', id: '2026-12-04T10-00-00-000Z', apply: true, force: true }]).ok,
  );
  assert.match(refused(IPC.undo, [{ apply: true }]), /instancePath/);
  assert.match(refused(IPC.undo, [{ instancePath: 'C:/p', apply: 'yes' }]), /apply/);
  assert.match(refused(IPC.undo, [{ instancePath: 'C:/p', changePlan: { changes: [] } }]), /changePlan/);
});

// --- spec 0029: test boot before keep ---

test('build/install/kubejs accept the three test-boot choices and refuse wrong types', () => {
  const flags = { noTestBoot: true, keepAnyway: false, testTimeLimitSec: 300 };
  const [build] = ok(IPC.build, [{ ...BUILD_OK, ...flags }]);
  assert.deepEqual(build, { ...BUILD_OK, ...flags });
  assert.ok(validateInvocation(IPC.install, [{ instancePath: 'C:/p', apply: true, ...flags }]).ok);
  assert.ok(validateInvocation(IPC.kubejs, [{ files: [] }, { instancePath: 'C:/p', apply: true, ...flags }]).ok);
  assert.ok(validateInvocation(IPC.kubejsDescribe, ['add a recipe', { instancePath: 'C:/p', keepAnyway: true }]).ok);

  assert.match(refused(IPC.install, [{ instancePath: 'C:/p', noTestBoot: 'yes' }]), /noTestBoot/);
  assert.match(refused(IPC.build, [{ ...BUILD_OK, keepAnyway: 1 }]), /keepAnyway/);
  assert.match(refused(IPC.kubejs, [{ files: [] }, { instancePath: 'C:/p', testTimeLimitSec: '60' }]), /testTimeLimitSec/);
  assert.match(refused(IPC.install, [{ instancePath: 'C:/p', testTimeLimitSec: -5 }]), /testTimeLimitSec/);
  assert.match(refused(IPC.install, [{ instancePath: 'C:/p', testTimeLimitSec: 1.5 }]), /testTimeLimitSec/);
  assert.match(refused(IPC.install, [{ instancePath: 'C:/p', testTimeLimitSec: Number.NaN }]), /testTimeLimitSec/);
  // The CLI's nested shape is not the wire shape: it is refused, never forwarded.
  assert.match(refused(IPC.install, [{ instancePath: 'C:/p', testBoot: { keepAnyway: true } }]), /unknown key "testBoot"/);
  // The flags are for gated writes only — quests (no game load change) does not take them.
  assert.match(refused(IPC.quests, [{ chapters: [] }, { instancePath: 'C:/p', noTestBoot: true }]), /unknown key "noTestBoot"/);
});

test('testboot accepts its documented options and refuses anything else', () => {
  for (const payload of [
    {},
    { status: true },
    { consent: true },
    { consent: true, yes: true },
    { withdraw: true },
    { timeLimitSec: 0 },
    { timeLimitSec: 600 },
    { clearCache: true },
    { instancePath: 'C:/games/pack' },
  ]) {
    assert.deepEqual(ok(IPC.testboot, [payload]), [payload]);
  }
  assert.match(refused(IPC.testboot, []), /required/);
  assert.match(refused(IPC.testboot, [{ consent: 'yes' }]), /consent/);
  assert.match(refused(IPC.testboot, [{ yes: 1 }]), /yes/);
  assert.match(refused(IPC.testboot, [{ timeLimitSec: -1 }]), /timeLimitSec/);
  assert.match(refused(IPC.testboot, [{ timeLimitSec: '300' }]), /timeLimitSec/);
  assert.match(refused(IPC.testboot, [{ instancePath: '' }]), /instancePath/);
  assert.match(refused(IPC.testboot, [{ instancePath: 42 }]), /instancePath/);
  // No way to point the settings or the cache somewhere else from the renderer.
  assert.match(refused(IPC.testboot, [{ settingsFile: 'C:/evil.json' }]), /unknown key "settingsFile"/);
  assert.match(refused(IPC.testboot, [{ cacheDir: 'C:/Windows' }]), /unknown key "cacheDir"/);
  assert.match(refused(IPC.testboot, [{ status: true }, { extra: true }]), /at most 1/);
});

// --- spec 0022 T-0022-10: conversations ---

test('discover/assistant accept a plain session id and their documented options only', () => {
  assert.deepEqual(ok(IPC.discover, [{ sessionId: 'discover-abc_1', audienceLevel: 'beginner' }]), [
    { sessionId: 'discover-abc_1', audienceLevel: 'beginner' },
  ]);
  ok(IPC.assistant, [{ sessionId: 'assistant-1', expert: true, instancePath: 'C:/games/pack', noLlm: false }]);
  ok(IPC.assistantInfo, []);
  ok(IPC.sessionCancel, [{ sessionId: 'assistant-1' }]);

  assert.match(refused(IPC.discover, [{}]), /sessionId is required/);
  assert.match(refused(IPC.discover, [{ sessionId: '../../etc' }]), /sessionId must be 1-64/);
  assert.match(refused(IPC.discover, [{ sessionId: 'x'.repeat(65) }]), /sessionId must be 1-64/);
  assert.match(refused(IPC.discover, [{ sessionId: 'd1', audienceLevel: 'god' }]), /audienceLevel/);
  // The model choice is the main process's: a renderer cannot hand it a key or a provider.
  assert.match(refused(IPC.assistant, [{ sessionId: 'a1', apiKey: 'k' }]), /unknown key "apiKey"/);
  assert.match(refused(IPC.assistant, [{ sessionId: 'a1', provider: 'google' }]), /unknown key "provider"/);
  assert.match(refused(IPC.assistant, [{ sessionId: 'a1', noLlm: 'yes' }]), /must be a boolean/);
  assert.match(refused(IPC.assistantInfo, [{}]), /at most 0 argument/);
  assert.match(refused(IPC.sessionCancel, [{ sessionId: 'a1', all: true }]), /unknown key "all"/);
});

test('conversations run through the guarded handler and clean up when the window goes', async () => {
  const source = await read('src/desktop/main/ipc.ts');
  for (const channel of ['IPC.discover', 'IPC.assistant', 'IPC.assistantInfo', 'IPC.sessionCancel']) {
    assert.match(source, new RegExp(`handle\\(${channel.replace('.', '\\.')},`), `${channel} must use handle()`);
  }
  assert.match(source, /once\('destroyed'/, 'a closed window must cancel its conversations');
  assert.match(source, /conversation\.cancel\(\)/, 'a finished conversation must be cancelled (listener removed)');
  const interactive = await read('src/desktop/main/interactive.ts');
  assert.match(interactive, /bus: ipcMain/, 'the real session binds the tested session logic to ipcMain');
});

test('diagnoseFix (spec 0030) accepts its documented options and refuses anything else', () => {
  for (const payload of [
    { instancePath: 'C:/games/pack' },
    { instancePath: 'C:/games/pack', pick: '1,3' },
    { instancePath: 'C:/games/pack', pick: 'all', apply: true, noTestBoot: true },
    { instancePath: 'C:/games/pack', pick: '2', apply: true, keepAnyway: true, testTimeLimitSec: 600 },
    { instancePath: 'C:/games/pack', crashPath: 'crash-reports/c.txt', loader: 'fabric', minecraft: '1.21.1' },
  ]) {
    assert.deepEqual(ok(IPC.diagnoseFix, [payload]), [payload]);
  }
  assert.match(refused(IPC.diagnoseFix, [{}]), /instancePath is required/);
  assert.match(refused(IPC.diagnoseFix, [{ instancePath: 'C:/p', apply: 'yes' }]), /apply must be a boolean/);
  assert.match(refused(IPC.diagnoseFix, [{ instancePath: 'C:/p', pick: 1 }]), /pick must be a string/);
  // No second-opinion upload and no way to raise the memory cap from the renderer.
  assert.match(refused(IPC.diagnoseFix, [{ instancePath: 'C:/p', mclogs: true }]), /unknown key "mclogs"/);
  assert.match(refused(IPC.diagnoseFix, [{ instancePath: 'C:/p', maxXmxMb: 99999 }]), /unknown key "maxXmxMb"/);
});

// --- spec 0027: machine fit & tuning ---

test('fit/tune accept their documented options and refuse anything else', () => {
  assert.ok(validateInvocation(IPC.fit, [{ instancePath: 'C:/games/pack', xmxMb: 8192, javaPath: 'C:/Java/bin/javaw.exe', shaders: true }]).ok);
  assert.ok(validateInvocation(IPC.fit, [{}]).ok, 'a machine-only check needs no folder');
  assert.ok(validateInvocation(IPC.fitAfterSession, [{ instancePath: 'C:/games/pack' }]).ok);
  assert.ok(validateInvocation(IPC.tune, [{ instancePath: 'C:/games/pack', gpu: true, apply: true }]).ok);
  assert.ok(validateInvocation(IPC.tuneUndoGpu, [{ apply: true, force: false }]).ok);
  assert.match(refused(IPC.tune, [{ apply: true }]), /instancePath/);
  assert.match(refused(IPC.fit, [{ xmxMb: -1 }]), /xmxMb/);
  assert.match(refused(IPC.fit, [{ pack: { loader: 'fabric' } }]), /pack/, 'catalog sizing is not offered over IPC');
  assert.match(refused(IPC.tune, [{ instancePath: 'C:/p', fileChanges: [] }]), /fileChanges/);
  assert.match(refused(IPC.tuneUndoGpu, [{ location: 'HKLM\\SYSTEM' }]), /location/, 'the registry key is never taken from the renderer');
  assert.match(refused(IPC.fitAfterSession, [{}]), /instancePath/);
});
