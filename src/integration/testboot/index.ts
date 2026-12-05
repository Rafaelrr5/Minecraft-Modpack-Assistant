/**
 * The test-boot integration (spec 0029, ADR 0011) — the HeadlessMC adapter for the
 * {@link TestBootRunner} port and the file-backed {@link TestBootSettingsStore}.
 */
import type { TestBootRunner } from '../../core/ports/test-boot-runner.ts';
import { HeadlessMcRunner, type HeadlessMcRunnerOptions } from './headlessmc-runner.ts';

export { HeadlessMcRunner, defaultCacheDir, type HeadlessMcRunnerOptions } from './headlessmc-runner.ts';
export { FileTestBootSettingsStore, defaultSettingsFile, type FileTestBootSettingsStoreOptions } from './settings-store.ts';
export { HEADLESSMC_VERSION, HELPER_PINS, RUNNER_PINS, type HelperPin, type RunnerPin } from './pins.ts';

/** The real test-boot runner for this machine (cache from options, `MPA_TESTBOOT_CACHE`, or the platform default). */
export function createTestBootRunner(options: HeadlessMcRunnerOptions = {}): TestBootRunner {
  return new HeadlessMcRunner(options);
}
