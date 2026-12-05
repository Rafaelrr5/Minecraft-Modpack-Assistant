/**
 * Manual live driver for the HeadlessMC test-boot adapter (spec 0029). NOT run by CI: it downloads
 * the runner/helper (and game files when not cached) and starts Java.
 *
 *   MPA_TESTBOOT_CACHE=<dir> MPA_SETTINGS_FILE=<file> node scripts/testboot-live.ts <step> <instanceDir> <javaPath> [extraJar]
 *
 * Steps: prepare | good | reuse | broken <jar> | broken-replace <jar> | timeout (LIVE_LIMIT_S, default 20) | busy | settings | all <jar>
 */
import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';

import { FileTestBootSettingsStore, HeadlessMcRunner } from '../src/integration/testboot/index.ts';
import type { TestBootRequest, TestBootRun } from '../src/core/ports/test-boot-runner.ts';

const [step = 'all', instanceDir = '', javaPath = '', extraJar = ''] = process.argv.slice(2);
const runner = new HeadlessMcRunner({ javaPath });
const game = { minecraftVersion: '1.21.1', loader: { family: 'fabric', version: '0.20.1' } };
const FATAL = ['Incompatible mods? found!', 'A mod crashed on startup!'];

function request(over: Partial<TestBootRequest> = {}): TestBootRequest {
  return {
    area: { gameDir: instanceDir, changes: [], exclude: [] },
    game,
    javaPath,
    jvmArgs: ['-Xmx2048m'],
    timeLimitMs: 300_000,
    fatalPatterns: FATAL,
    instanceKey: 'live-good',
    reuseIdenticalPass: false,
    ...over,
  };
}

async function hashTree(root: string): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  const walk = async (rel: string): Promise<void> => {
    for (const e of await fs.readdir(path.join(root, rel), { withFileTypes: true })) {
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) await walk(r);
      else out[r] = createHash('sha256').update(await fs.readFile(path.join(root, r))).digest('hex');
    }
  };
  await walk('');
  return out;
}

function summary(label: string, r: TestBootRun, wallMs: number): void {
  const { logText, crashReportText, ...rest } = r;
  console.log(
    JSON.stringify({
      step: label,
      wallMs,
      ...rest,
      logLines: logText.split('\n').length,
      logTail: logText.split(/\r?\n/).filter(Boolean).slice(-3),
      crashReport: crashReportText ? crashReportText.split('\n').slice(0, 8).join(' | ') : undefined,
    }),
  );
}

async function timed(label: string, req: TestBootRequest): Promise<TestBootRun> {
  const t = Date.now();
  const r = await runner.run(req);
  summary(label, r, Date.now() - t);
  return r;
}

/** Uses the adapter's own PowerShell check (Get-CimInstance, -File, argv — no string interpolation). */
async function javaLeft(needle: string): Promise<string> {
  const ps1 = await runner.ensureFindJavaScript();
  const run = (args: string[]): Promise<string> =>
    new Promise((resolve) => {
      let out = '';
      const p = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', ...args], { windowsHide: true });
      p.stdout.on('data', (c: Buffer) => (out += c.toString()));
      p.on('close', () => resolve(out.trim().replace(/\s+/g, ',')));
    });
  const all = await run(['-Command', '@(Get-Process -Name java,javaw -ErrorAction SilentlyContinue).Count']);
  return `java pids whose command line names ${needle}: [${await run(['-File', ps1, '-Needle', needle])}] ; all java/javaw processes on the machine: ${all}`;
}

async function main(): Promise<void> {
  const steps = step === 'all' ? ['settings', 'prepare', 'good', 'reuse', 'broken', 'timeout'] : [step];
  for (const s of steps) {
    if (s === 'settings') {
      const store = new FileTestBootSettingsStore();
      await store.write({ consent: { givenAt: new Date().toISOString() }, timeLimitSec: 300 });
      console.log(JSON.stringify({ step: s, file: store.file, read: await store.read() }));
    } else if (s === 'prepare') {
      console.log(JSON.stringify({ step: 'availability-before', ...(await runner.availability(game)) }));
      const t = Date.now();
      const r = await runner.prepare(game, (m) => console.log(`  [prepare] ${m}`));
      console.log(JSON.stringify({ step: s, wallMs: Date.now() - t, ...r }));
      console.log(JSON.stringify({ step: 'availability-after', ...(await runner.availability(game)) }));
      const t2 = Date.now();
      const r2 = await runner.prepare(game, (m) => console.log(`  [prepare-2] ${m}`));
      console.log(JSON.stringify({ step: 'prepare-again', wallMs: Date.now() - t2, ...r2 }));
    } else if (s === 'good') {
      await timed(s, request());
    } else if (s === 'reuse') {
      await timed(s, request({ reuseIdenticalPass: true }));
    } else if (s === 'broken' || s === 'broken-replace') {
      // broken: add the wrong-version jar next to the right one; broken-replace: swap it in.
      const before = await hashTree(instanceDir);
      const bytes = new Uint8Array(await fs.readFile(extraJar));
      const changes: TestBootRequest['area']['changes'] = [
        ...(s === 'broken-replace' ? [{ kind: 'delete' as const, relPath: 'mods/fabric-api-0.116.19+1.21.1.jar' }] : []),
        { kind: 'write-bytes', relPath: `mods/${path.basename(extraJar)}`, contents: bytes },
      ];
      await timed(s, request({ area: { gameDir: instanceDir, exclude: [], changes } }));
      const after = await hashTree(instanceDir);
      console.log(JSON.stringify({ step: 'source-unchanged', files: Object.keys(before).length, identical: JSON.stringify(before) === JSON.stringify(after) }));
    } else if (s === 'timeout') {
      // While the 20 s boot runs, a second process asks for the same instance → busy.
      const p = runner.run(request({ timeLimitMs: Number(process.env.LIVE_LIMIT_S ?? 20) * 1000 }));
      await new Promise((r) => setTimeout(r, 6000));
      const child = spawn(process.execPath, [process.argv[1]!, 'busy', instanceDir, javaPath], { stdio: ['ignore', 'pipe', 'inherit'] });
      let out = '';
      child.stdout.on('data', (c: Buffer) => (out += c.toString()));
      await new Promise((r) => child.on('close', r));
      process.stdout.write(out);
      const t = Date.now();
      const r = await p;
      summary('timeout', r, Date.now() - t);
      const bootId = path.basename(r.evidenceDir ?? 'none');
      console.log(JSON.stringify({ step: 'java-left-after-timeout', check: await javaLeft(bootId) }));
    } else if (s === 'busy') {
      await timed('busy (second process)', request());
    }
  }
  console.log(JSON.stringify({ step: 'java-left-final', check: await javaLeft('tb-cache') }));
}

await main();
