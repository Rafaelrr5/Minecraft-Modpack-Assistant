/**
 * Plain-language rendering of a test-boot result (spec 0029 §3, P8): one line for beginners, then
 * the left-out mods, what was not checked, the diagnosis and the evidence for experts.
 */
import { renderDiagnosis } from '../crash-diagnosis/index.ts';
import type { TestBootResult } from './types.ts';

const ICON: Readonly<Record<TestBootResult['outcome'], string>> = {
  passed: '✔',
  partial: '◐',
  untestable: '○',
  failed: '✖',
  'timed-out': '✖',
  'not-available': '○',
  skipped: '○',
  'not-needed': '·',
  busy: '…',
  cancelled: '✖',
  'instance-changed': '!',
};

export function renderTestBoot(result: TestBootResult): string {
  if (result.outcome === 'not-needed') return '';
  const lines: string[] = [`\n${ICON[result.outcome]} Test boot: ${result.message}`];
  for (const e of result.excluded) lines.push(`  · left out: ${e.name} — ${e.reason} [${e.evidence}]`);
  for (const n of result.notChecked) lines.push(`  · ${n}`);
  for (const c of result.conflicts) {
    lines.push(
      c.verdict === 'confirmed'
        ? `  · suspected conflict confirmed: ${c.mods.join(' + ')}`
        : `  · suspected conflict not reproduced in this boot: ${c.mods.join(' + ')}`,
    );
  }
  if (result.diagnosis && result.diagnosis.findings.length > 0) {
    lines.push('', renderDiagnosis(result.diagnosis).trimEnd());
  }
  if (result.outcome === 'failed' || result.outcome === 'timed-out') {
    if (!result.keptDespiteFailure && !result.onDemand) {
      lines.push('  To keep it anyway (not recommended), re-run with --keep-anyway.');
    }
  }
  if (result.temporary && !result.onDemand) {
    lines.push(
      '  Two ways forward: run the same command again, or keep it without a test by adding --no-test-boot',
      '  (it is then recorded as not tested).',
    );
  }
  if (result.evidenceDir) lines.push(`  log: ${result.evidenceDir}`);
  if (result.command) lines.push(`  command: ${result.command}`);
  return `${lines.join('\n')}\n`;
}
