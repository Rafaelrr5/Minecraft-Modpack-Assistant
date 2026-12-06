/**
 * Spec 0027 adapter tests — the Windows graphics query parser, the machine probe, the running-program
 * check, the registry preference store and the change record. All with fake command runners: nothing
 * here runs PowerShell, tasklist or reg.exe, and nothing touches the real registry.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import * as path from 'node:path';

import {
  DIRECTX_GPU_PREFERENCES_KEY,
  FileGpuRoutingJournal,
  NodeMachineProbe,
  OsProcessProbe,
  PRISM_PROCESS_NAMES,
  RegistryGpuPreferenceStore,
  type RunResult,
  isAllowedPreferenceKey,
  parseRegistryReadAnswer,
  parseWindowsGpuQuery,
} from './index.ts';

/** The shape the real query returned on the development laptop (spec 0027 evidencias). */
const LAPTOP_QUERY = JSON.stringify({
  controllers: [
    { Name: 'NVIDIA GeForce RTX 3050 Laptop GPU', PNPDeviceID: 'PCI\\VEN_10DE&DEV_25E2&SUBSYS_0B641028&REV_A1\\4&1&0&0008', AdapterRAM: 4293918720 },
    { Name: 'Intel(R) Iris(R) Xe Graphics', PNPDeviceID: 'PCI\\VEN_8086&DEV_46A6&SUBSYS_0B641028&REV_0C\\3&1&1&10', AdapterRAM: 2147479552 },
  ],
  registry: [
    { DriverDesc: 'Intel(R) Iris(R) Xe Graphics', MatchingDeviceId: 'PCI\\VEN_8086&DEV_46A6&SUBSYS_0B641028', 'HardwareInformation.qwMemorySize': null },
    { DriverDesc: 'NVIDIA GeForce RTX 3050 Laptop GPU', MatchingDeviceId: 'pci\\ven_10de&dev_25e2&subsys_0b641028', 'HardwareInformation.qwMemorySize': 4294967296 },
  ],
});

test('FR-1: the 64-bit driver value wins; the capped 32-bit AdapterRAM is never used as a size', () => {
  const gpus = parseWindowsGpuQuery(LAPTOP_QUERY);
  assert.deepEqual(gpus[0], { name: 'NVIDIA GeForce RTX 3050 Laptop GPU', vendor: 'nvidia', kind: 'dedicated', vramMb: 4096, vramSource: 'qword' });
  assert.deepEqual(gpus[1], { name: 'Intel(R) Iris(R) Xe Graphics', vendor: 'intel', kind: 'integrated', vramMb: 2048, vramSource: 'adapter-ram' });
  // A big card with no 64-bit value: AdapterRAM sits at the 32-bit ceiling → unknown, not "4 GB".
  const capped = parseWindowsGpuQuery(JSON.stringify({ controllers: { Name: 'NVIDIA GeForce RTX 4090', PNPDeviceID: 'PCI\\VEN_10DE&DEV_2684', AdapterRAM: 4293918720 }, registry: [] }));
  assert.equal(capped[0]?.vramMb, undefined);
  assert.throws(() => parseWindowsGpuQuery('not json'));
});

const fixed = (result: Partial<RunResult>, calls: (readonly string[])[] = []) =>
  async (file: string, args: readonly string[]): Promise<RunResult> => {
    calls.push([file, ...args]);
    return { code: 0, stdout: '', stderr: '', ...result };
  };

test('FR-1: the probe reads memory/threads; graphics on Windows through one hidden query; elsewhere unknown', async () => {
  const calls: (readonly string[])[] = [];
  const memory = { total: () => 16 * 1024 ** 3, free: () => 3.5 * 1024 ** 3 };
  const win = new NodeMachineProbe({ platform: 'win32', run: fixed({ stdout: LAPTOP_QUERY }, calls), memory, threads: () => 8, release: () => '10.0' });
  const readout = await win.read();
  assert.equal(readout.totalRamMb, 16384);
  assert.equal(readout.freeRamMb, 3584);
  assert.equal(readout.cpuThreads, 8);
  assert.ok(Array.isArray(readout.gpus) && readout.gpus.length === 2);
  assert.equal(calls[0]?.[0], 'powershell.exe');
  assert.deepEqual(calls[0]?.slice(1, 4), ['-NoProfile', '-NonInteractive', '-Command']);

  const linux = await new NodeMachineProbe({ platform: 'linux', run: fixed({}), memory, threads: () => 4, release: () => '6' }).read();
  assert.equal(linux.gpus, 'unknown');
  assert.match(linux.gpuNote ?? '', /Windows only/);
  const failed = await new NodeMachineProbe({ platform: 'win32', run: fixed({ code: 1 }), memory, threads: () => 4, release: () => '10' }).read();
  assert.equal(failed.gpus, 'unknown');
});

test('FR-6: the running-program check reads tasklist; a failed check is "unknown"', async () => {
  const csv = '"System Idle Process","0","Services","0","8 K"\r\n"prismlauncher.exe","4242","Console","1","180,000 K"\r\n';
  assert.equal(await new OsProcessProbe({ platform: 'win32', run: fixed({ stdout: csv }) }).isRunning(PRISM_PROCESS_NAMES), true);
  assert.equal(await new OsProcessProbe({ platform: 'win32', run: fixed({ stdout: '"explorer.exe","1"\r\n' }) }).isRunning(PRISM_PROCESS_NAMES), false);
  assert.equal(await new OsProcessProbe({ platform: 'win32', run: fixed({ code: 1 }) }).isRunning(PRISM_PROCESS_NAMES), 'unknown');
  assert.equal(await new OsProcessProbe({ platform: 'linux', run: fixed({ stdout: '/usr/bin/prismlauncher\nbash\n' }) }).isRunning(PRISM_PROCESS_NAMES), true);
});

test('FR-4: the registry store reads with one query (inputs in the environment), writes with reg.exe argument arrays, and only under HKCU\\Software', async () => {
  assert.equal(DIRECTX_GPU_PREFERENCES_KEY, 'HKCU\\Software\\Microsoft\\DirectX\\UserGpuPreferences');
  assert.ok(isAllowedPreferenceKey('HKCU\\Software\\MinecraftModpackAssistantTest\\UserGpuPreferences'));
  assert.ok(!isAllowedPreferenceKey('HKLM\\SOFTWARE\\Microsoft'));
  assert.throws(() => new RegistryGpuPreferenceStore({ key: 'HKLM\\SYSTEM\\x', platform: 'win32' }));

  const name = 'C:\\Program Files\\Java\\bin\\javaw.exe';
  const answer = '{"key":true,"present":true,"kind":"String","data":"AppStatus=4096;GpuPreference=2;"}\r\n';
  assert.deepEqual(parseRegistryReadAnswer(answer), { present: true, data: 'AppStatus=4096;GpuPreference=2;' });
  assert.deepEqual(parseRegistryReadAnswer('{"key":false,"present":false}'), { present: false });
  assert.throws(() => parseRegistryReadAnswer('{"key":true,"present":true,"kind":"DWord","data":"2"}'), /not stored as plain text/);

  const calls: { args: readonly string[]; env?: Readonly<Record<string, string>> }[] = [];
  const store = new RegistryGpuPreferenceStore({
    key: 'HKCU\\Software\\Test',
    platform: 'win32',
    run: async (file, args, options) => {
      calls.push({ args: [file, ...args], ...(options?.env ? { env: options.env } : {}) });
      return { code: 0, stdout: file === 'powershell.exe' ? answer : '', stderr: '' };
    },
  });
  assert.deepEqual(await store.read(name), { present: true, data: 'AppStatus=4096;GpuPreference=2;' });
  // The key and the value name travel as environment variables, never inside the command text.
  assert.deepEqual(calls[0]?.env, { MPA_REG_KEY: 'HKCU\\Software\\Test', MPA_REG_NAME: name });
  assert.ok(!(calls[0]?.args.join(' ') ?? '').includes(name));
  await store.write(name, { present: true, data: 'GpuPreference=2;' });
  await store.write(name, { present: false });
  assert.deepEqual(calls[1]?.args, ['reg.exe', 'add', 'HKCU\\Software\\Test', '/v', name, '/t', 'REG_SZ', '/d', 'GpuPreference=2;', '/f']);
  assert.deepEqual(calls[3]?.args, ['reg.exe', 'delete', 'HKCU\\Software\\Test', '/v', name, '/f']);

  // A missing key reads as absent, whatever language Windows answers in; removing it is a no-op.
  const absent = new RegistryGpuPreferenceStore({ key: 'HKCU\\Software\\Test', platform: 'win32', run: fixed({ stdout: '{"key":false,"present":false}' }) });
  assert.deepEqual(await absent.read(name), { present: false });
  await absent.write(name, { present: false });
  await assert.rejects(new RegistryGpuPreferenceStore({ key: 'HKCU\\Software\\Test', platform: 'win32', run: fixed({ code: 1 }) }).read(name));
  const other = new RegistryGpuPreferenceStore({ platform: 'linux', run: fixed({}) });
  assert.equal(other.supported, false);
});

test('ADR 0012: the change record round-trips and keeps the exact before/after values', async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), 'mpa-gpu-journal-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const journal = new FileGpuRoutingJournal(path.join(dir, 'gpu-routing.json'));
  assert.deepEqual(await journal.list(), []);
  await journal.append({
    id: 'gpu-1',
    at: '2026-12-06T20:00:00.000Z',
    location: 'HKCU\\Software\\Test',
    appPath: 'C:\\Java\\bin\\javaw.exe',
    before: { present: true, data: 'AppStatus=0;' },
    after: { present: true, data: 'AppStatus=0;GpuPreference=2;' },
  });
  await journal.markUndone('gpu-1', '2026-12-06T21:00:00.000Z');
  const [record] = await journal.list();
  assert.equal(record?.before.present && record.before.data, 'AppStatus=0;');
  assert.equal(record?.undoneAt, '2026-12-06T21:00:00.000Z');
  assert.match(await readFile(path.join(dir, 'gpu-routing.json'), 'utf8'), /"schema": "mpa-gpu-routing\/1"/);
});
