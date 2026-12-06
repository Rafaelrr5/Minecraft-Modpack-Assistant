/**
 * Real test-boot ports for terminal and desktop use (spec 0029): the HeadlessMC runner, the user's
 * settings file and the host's JDK discovery. Commands take `TestBootPorts` by injection; this is the
 * only place the concrete adapters are wired.
 */
import { createGameLauncher } from '../../integration/launcher/index.ts';
import { FileTestBootSettingsStore, createTestBootRunner } from '../../integration/testboot/index.ts';
import type { TestBootPorts } from './testboot-gate.ts';

export function realTestBootPorts(): TestBootPorts {
  return {
    runner: createTestBootRunner(),
    launcher: createGameLauncher(),
    settings: new FileTestBootSettingsStore(),
    // Free memory often recovers within seconds: three more checks, 10 s apart (about 30 s), before
    // the change is refused for low memory (spec 0029 FR-12, amended 2026-12-06).
    memoryWait: { checks: 3, intervalMs: 10_000 },
  };
}
