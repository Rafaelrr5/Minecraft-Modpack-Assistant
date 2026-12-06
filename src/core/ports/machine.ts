/**
 * Ports for machine fit & tuning (spec 0027). Everything the operating system knows — memory, CPU,
 * graphics cards, running programs, the per-program graphics preference — is reached only through
 * these interfaces, so the fit verdict and the tuning plan stay pure and testable (Constitution P2).
 *
 * Anything an adapter cannot read is reported as unknown, never guessed (spec 0027 FR-1, P5).
 */

/** Integrated (shares system memory, low power) or dedicated (its own memory) graphics. */
export type GpuKind = 'integrated' | 'dedicated' | 'unknown';

/** One graphics adapter as the operating system reports it. */
export interface GpuInfo {
  readonly name: string;
  readonly kind: GpuKind;
  readonly vendor: 'nvidia' | 'amd' | 'intel' | 'other';
  /** Video memory in MB. Absent = unknown (never estimated). */
  readonly vramMb?: number;
  /**
   * Where `vramMb` came from: the 64-bit driver value (`qword`), or the 32-bit WMI field that tops
   * out near 4 GB (`adapter-ram`, used only below that limit). DOMAIN-KNOWLEDGE §11.2.
   */
  readonly vramSource?: 'qword' | 'adapter-ram';
}

/** What the machine has right now (spec 0027 FR-1). Read-only. */
export interface MachineReadout {
  readonly totalRamMb: number;
  /** Memory available to start a program now. */
  readonly freeRamMb: number;
  /** Logical processors (threads). */
  readonly cpuThreads: number;
  readonly os: { readonly platform: string; readonly release: string };
  /** `unknown` when the adapters could not be read, or this system is not supported yet. */
  readonly gpus: readonly GpuInfo[] | 'unknown';
  /** Plain-language reason when `gpus` is `unknown`. */
  readonly gpuNote?: string;
}

export interface MachineProbe {
  read(): Promise<MachineReadout>;
}

/** Is a program running? `unknown` when the check itself could not run. */
export interface ProcessProbe {
  isRunning(imageNames: readonly string[]): Promise<boolean | 'unknown'>;
}

/** A per-program graphics preference value: absent, or its raw text exactly as stored. */
export type GpuPreferenceValue = { readonly present: false } | { readonly present: true; readonly data: string };

/**
 * The operating system's per-program graphics preference (spec 0027 FR-4). It lives outside the
 * game instance, so it is written through this port and recorded in a {@link GpuRoutingJournal}
 * rather than through the guarded `InstanceFs` (ADR 0012).
 */
export interface GpuPreferenceStore {
  /** False on systems where this preference does not exist (the plan says "not supported"). */
  readonly supported: boolean;
  /** Where the preference lives, in words a user can find (e.g. the registry key). */
  readonly location: string;
  read(appPath: string): Promise<GpuPreferenceValue>;
  /** Write the exact value, or remove it when `present` is false. */
  write(appPath: string, value: GpuPreferenceValue): Promise<void>;
}

/** One recorded graphics-preference change, so it can be undone exactly (ADR 0012). */
export interface GpuRoutingRecord {
  readonly id: string;
  readonly at: string;
  readonly location: string;
  readonly appPath: string;
  readonly before: GpuPreferenceValue;
  readonly after: GpuPreferenceValue;
  /** Set once the change was undone. */
  readonly undoneAt?: string;
}

/** Where graphics-preference changes are recorded (the assistant's own settings folder). */
export interface GpuRoutingJournal {
  list(): Promise<readonly GpuRoutingRecord[]>;
  append(record: GpuRoutingRecord): Promise<void>;
  markUndone(id: string, at: string): Promise<void>;
}
