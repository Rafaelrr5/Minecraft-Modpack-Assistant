/**
 * {@link GpuPreferenceStore} on Windows (spec 0027 FR-4, ADR 0012): the per-program graphics
 * preference Windows keeps in `HKCU\Software\Microsoft\DirectX\UserGpuPreferences` — one text value
 * per program, named by the program's full path, holding pairs such as `GpuPreference=2;`
 * (DOMAIN-KNOWLEDGE §11.3 [S37]).
 *
 * - Read: one hidden PowerShell query that answers in JSON (`key` exists? value `present`? its
 *   `kind` and exact `data`). The key and value name travel as environment variables, never inside
 *   the command text, and the answer does not depend on the Windows display language.
 * - Write: `reg.exe add` / `reg.exe delete` with argument arrays (no shell), success by exit code.
 *
 * The key is injectable — tests and live checks point it at a throwaway key — and must stay under
 * `HKCU\Software\`, so this adapter can never reach machine-wide settings.
 */
import type { GpuPreferenceStore, GpuPreferenceValue } from '../../core/ports/machine.ts';
import { type CommandRunner, execCommand } from './run.ts';

export const DIRECTX_GPU_PREFERENCES_KEY = 'HKCU\\Software\\Microsoft\\DirectX\\UserGpuPreferences';

/** Only per-user software keys may be used. */
export function isAllowedPreferenceKey(key: string): boolean {
  return /^HKCU\\Software\\[^\\]/i.test(key) && !/[\r\n"]/.test(key);
}

/** The read query; inputs come from MPA_REG_KEY / MPA_REG_NAME. */
export const REGISTRY_READ_QUERY = [
  "$ErrorActionPreference='Stop'",
  "$k='Registry::HKEY_CURRENT_USER\\'+$env:MPA_REG_KEY.Substring(5)",
  '$n=$env:MPA_REG_NAME',
  "if (-not (Test-Path -LiteralPath $k)) { '{\"key\":false,\"present\":false}'; exit 0 }",
  '$i=Get-Item -LiteralPath $k',
  "if ($i.GetValueNames() -notcontains $n) { '{\"key\":true,\"present\":false}'; exit 0 }",
  "[pscustomobject]@{key=$true;present=$true;kind=[string]$i.GetValueKind($n);data=[string]$i.GetValue($n,$null,'DoNotExpandEnvironmentNames')} | ConvertTo-Json -Compress",
].join('; ');

interface ReadAnswer {
  readonly key?: unknown;
  readonly present?: unknown;
  readonly kind?: unknown;
  readonly data?: unknown;
}

/** Interpret the read query's JSON. Throws when the value is not plain text. */
export function parseRegistryReadAnswer(stdout: string): GpuPreferenceValue {
  const answer = JSON.parse(stdout.trim()) as ReadAnswer;
  if (answer.present !== true) return { present: false };
  if (answer.kind !== 'String' || typeof answer.data !== 'string') {
    throw new Error('The graphics setting is not stored as plain text, so it is left alone.');
  }
  return { present: true, data: answer.data };
}

export interface RegistryGpuPreferenceStoreOptions {
  readonly key?: string;
  readonly platform?: NodeJS.Platform;
  readonly run?: CommandRunner;
}

export class RegistryGpuPreferenceStore implements GpuPreferenceStore {
  readonly supported: boolean;
  readonly location: string;
  readonly #run: CommandRunner;

  constructor(options: RegistryGpuPreferenceStoreOptions = {}) {
    const key = options.key ?? DIRECTX_GPU_PREFERENCES_KEY;
    if (!isAllowedPreferenceKey(key)) throw new Error(`Refusing graphics-preference key outside HKCU\\Software: ${key}`);
    this.location = key;
    this.supported = (options.platform ?? process.platform) === 'win32';
    this.#run = options.run ?? execCommand;
  }

  async read(appPath: string): Promise<GpuPreferenceValue> {
    if (!this.supported) return { present: false };
    const result = await this.#run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', REGISTRY_READ_QUERY], {
      env: { MPA_REG_KEY: this.location, MPA_REG_NAME: appPath },
    });
    if (result.code !== 0) throw new Error(`Could not read the graphics setting (exit ${result.code}).`);
    return parseRegistryReadAnswer(result.stdout);
  }

  async write(appPath: string, value: GpuPreferenceValue): Promise<void> {
    if (!this.supported) throw new Error('Choosing the graphics card per program is not supported on this system.');
    if (!value.present && !(await this.read(appPath)).present) return; // already absent
    const args = value.present
      ? ['add', this.location, '/v', appPath, '/t', 'REG_SZ', '/d', value.data, '/f']
      : ['delete', this.location, '/v', appPath, '/f'];
    const result = await this.#run('reg.exe', args);
    if (result.code !== 0) throw new Error(`Could not change the graphics setting (exit ${result.code}).`);
  }
}
