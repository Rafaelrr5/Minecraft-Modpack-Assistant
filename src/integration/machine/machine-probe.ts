/**
 * {@link MachineProbe} on Node (spec 0027 FR-1). Memory and processor come from `node:os`
 * (DOMAIN-KNOWLEDGE §11.1 [S32]). Graphics cards are read on Windows only, with one hidden,
 * read-only PowerShell query (§11.2):
 *
 * - names and PCI ids from `Win32_VideoController` [S35];
 * - video memory from the display driver's 64-bit `HardwareInformation.qwMemorySize` [S36], because
 *   `Win32_VideoController.AdapterRAM` is a 32-bit number that tops out near 4 GB [S35]. AdapterRAM
 *   is used only when it is clearly below that limit; otherwise the memory is reported unknown.
 *
 * Other systems report the graphics cards as unknown ("not supported yet"), never guessed.
 */
import os from 'node:os';

import { classifyGpu, gpuVendor } from '../../core/fit/gpu.ts';
import type { GpuInfo, MachineProbe, MachineReadout } from '../../core/ports/machine.ts';
import { type CommandRunner, execCommand } from './run.ts';

const MB = 1024 * 1024;
/** AdapterRAM values at or above this are the 32-bit ceiling, not a real size. */
const ADAPTER_RAM_CEILING = 0xfff00000;

/** The read-only query (one PowerShell process, JSON out). */
export const WINDOWS_GPU_QUERY = [
  "$ErrorActionPreference='SilentlyContinue'",
  '$v=@(Get-CimInstance Win32_VideoController | Select-Object Name,PNPDeviceID,AdapterRAM)',
  "$r=@(Get-ItemProperty 'HKLM:\\SYSTEM\\CurrentControlSet\\Control\\Class\\{4d36e968-e325-11ce-bfc1-08002be10318}\\0*' | Select-Object DriverDesc,MatchingDeviceId,'HardwareInformation.qwMemorySize')",
  '[pscustomobject]@{controllers=$v;registry=$r} | ConvertTo-Json -Depth 4 -Compress',
].join('; ');

interface RawController {
  readonly Name?: unknown;
  readonly PNPDeviceID?: unknown;
  readonly AdapterRAM?: unknown;
}
interface RawRegistry {
  readonly DriverDesc?: unknown;
  readonly MatchingDeviceId?: unknown;
  readonly 'HardwareInformation.qwMemorySize'?: unknown;
}

const asArray = (v: unknown): unknown[] => (Array.isArray(v) ? v : v === undefined || v === null ? [] : [v]);
const str = (v: unknown): string | undefined => (typeof v === 'string' && v.trim().length > 0 ? v.trim() : undefined);
const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : undefined);

/** Turn the query's JSON into adapters. Throws on output that is not the expected JSON. */
export function parseWindowsGpuQuery(json: string): GpuInfo[] {
  const data = JSON.parse(json) as { controllers?: unknown; registry?: unknown };
  const registry = asArray(data.registry) as RawRegistry[];
  const out: GpuInfo[] = [];
  for (const c of asArray(data.controllers) as RawController[]) {
    const name = str(c.Name);
    if (name === undefined) continue;
    const pnp = str(c.PNPDeviceID) ?? '';
    const vendor = gpuVendor(name, pnp);
    // The driver key whose matching device id is the start of this controller's PCI id, else by name.
    const reg =
      registry.find((r) => {
        const id = str(r.MatchingDeviceId)?.toLowerCase();
        return id !== undefined && pnp.toLowerCase().startsWith(id);
      }) ?? registry.find((r) => str(r.DriverDesc) === name);
    const qword = num(reg?.['HardwareInformation.qwMemorySize']);
    const adapterRam = num(c.AdapterRAM);
    const vram =
      qword !== undefined
        ? { vramMb: Math.round(qword / MB), vramSource: 'qword' as const }
        : adapterRam !== undefined && adapterRam < ADAPTER_RAM_CEILING
          ? { vramMb: Math.round(adapterRam / MB), vramSource: 'adapter-ram' as const }
          : {};
    out.push({ name, vendor, kind: classifyGpu(name, vendor), ...vram });
  }
  return out;
}

export interface NodeMachineProbeOptions {
  readonly platform?: NodeJS.Platform;
  readonly run?: CommandRunner;
  readonly memory?: { readonly total: () => number; readonly free: () => number };
  readonly threads?: () => number;
  readonly release?: () => string;
  /** False skips the graphics query (memory-only callers such as the build's memory cap). */
  readonly readGpus?: boolean;
}

export class NodeMachineProbe implements MachineProbe {
  readonly #platform: NodeJS.Platform;
  readonly #run: CommandRunner;
  readonly #memory: { readonly total: () => number; readonly free: () => number };
  readonly #threads: () => number;
  readonly #release: () => string;
  readonly #readGpus: boolean;

  constructor(options: NodeMachineProbeOptions = {}) {
    this.#readGpus = options.readGpus ?? true;
    this.#platform = options.platform ?? process.platform;
    this.#run = options.run ?? execCommand;
    this.#memory = options.memory ?? { total: () => os.totalmem(), free: () => os.freemem() };
    this.#threads = options.threads ?? (() => os.availableParallelism());
    this.#release = options.release ?? (() => os.release());
  }

  async read(): Promise<MachineReadout> {
    const base = {
      totalRamMb: Math.round(this.#memory.total() / MB),
      freeRamMb: Math.round(this.#memory.free() / MB),
      cpuThreads: this.#threads(),
      os: { platform: this.#platform, release: this.#release() },
    };
    if (!this.#readGpus) return { ...base, gpus: 'unknown', gpuNote: 'not read for this step' };
    if (this.#platform !== 'win32') {
      return { ...base, gpus: 'unknown', gpuNote: 'reading graphics cards is supported on Windows only for now' };
    }
    const result = await this.#run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', WINDOWS_GPU_QUERY]);
    if (result.code !== 0) return { ...base, gpus: 'unknown', gpuNote: 'Windows did not answer the graphics query' };
    try {
      return { ...base, gpus: parseWindowsGpuQuery(result.stdout.trim()) };
    } catch {
      return { ...base, gpus: 'unknown', gpuNote: 'the graphics query answered in an unexpected form' };
    }
  }
}
