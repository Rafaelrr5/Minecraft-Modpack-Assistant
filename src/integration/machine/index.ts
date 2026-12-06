/**
 * Machine-fit adapters (spec 0027): memory/processor/graphics readout, running-program check, the
 * Windows per-program graphics preference and its change record.
 */
import type { GpuPreferenceStore, GpuRoutingJournal, MachineProbe, ProcessProbe } from '../../core/ports/machine.ts';
import { FileGpuRoutingJournal } from './gpu-routing-journal.ts';
import { RegistryGpuPreferenceStore } from './gpu-preference-store.ts';
import { NodeMachineProbe } from './machine-probe.ts';
import { OsProcessProbe } from './process-probe.ts';

export * from './run.ts';
export * from './machine-probe.ts';
export * from './process-probe.ts';
export * from './gpu-preference-store.ts';
export * from './gpu-routing-journal.ts';

/** The ports `fit` and `tune` use. */
export interface MachinePorts {
  readonly machine: MachineProbe;
  readonly processes: ProcessProbe;
  readonly gpuPreferences: GpuPreferenceStore;
  readonly gpuJournal: GpuRoutingJournal;
}

/**
 * The real adapters. `MPA_GPU_PREFERENCE_KEY` points the graphics preference at another per-user key
 * (tests and live checks use a throwaway one); it must stay under `HKCU\Software\`.
 */
export function createMachinePorts(env: NodeJS.ProcessEnv = process.env): MachinePorts {
  const key = env.MPA_GPU_PREFERENCE_KEY;
  return {
    machine: new NodeMachineProbe(),
    processes: new OsProcessProbe(),
    gpuPreferences: new RegistryGpuPreferenceStore(key !== undefined && key.length > 0 ? { key } : {}),
    gpuJournal: new FileGpuRoutingJournal(),
  };
}
