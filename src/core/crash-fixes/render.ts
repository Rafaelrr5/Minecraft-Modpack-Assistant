/**
 * Plain-language rendering of crash fixes (spec 0030, Constitution P8): numbered proposals for
 * beginners, versions and files for experts. Pure.
 */
import type { CrashFixPlan, CrashFixProposal, CrashFixRequest } from './types.ts';

function proposalLines(p: CrashFixProposal, expert: boolean): string[] {
  const lines = [`  ${p.number}. ${p.summary}${p.suspected ? ' (likely cause, not proven by the log)' : ''}`];
  if (p.removesMod) lines.push('     Removes a mod: choose this fix by its number to apply it.');
  for (const w of p.warnings) lines.push(`     ⚠ ${w}`);
  if (expert && p.details) lines.push(`     ${p.details}`);
  return lines;
}

/** The answer for every finding, fixes numbered (FR-1, FR-16). */
export function renderFixPlan(plan: CrashFixPlan, options: { readonly instancePath: string; readonly expert?: boolean }): string {
  const expert = options.expert !== false;
  const out: string[] = ['', 'Fixes'];
  if (plan.items.length === 0) {
    out.push('  Nothing to fix: no crash cause was found.');
    return `${out.join('\n')}\n`;
  }
  for (const item of plan.items) {
    if (item.status === 'fixable') out.push(...proposalLines(item.proposal, expert));
    else if (item.status === 'already-fixed') out.push(`  ✓ Already fixed (${item.category}): ${item.message}`);
    else out.push(`  – Can't fix automatically (${item.category}): ${item.reason}`);
  }
  if (plan.proposals.length > 0) {
    const first = plan.proposals[0]!.number;
    out.push(
      '',
      `Nothing has been changed. To preview fix ${first}: mpa diagnose --instance ${options.instancePath} --fix ${first}`,
      `To apply it: add --apply (the pack is test-started first when test boots are on; undo with \`mpa undo\`).`,
      'To apply every fix that removes nothing: --fix all --apply.',
    );
  }
  return `${out.join('\n')}\n`;
}

/** The preview of the chosen fixes as one request (FR-10). */
export function renderFixRequest(request: CrashFixRequest, options: { readonly applying: boolean }): string {
  const out: string[] = ['', `Fix to apply: ${request.label.replace(/^Fix: /, '')}`];
  for (const p of request.proposals) out.push(...proposalLines(p, true));
  if (!request.ok) {
    out.push(`Can't apply: ${request.reason ?? 'unknown reason'}`);
    return `${out.join('\n')}\n`;
  }
  out.push('Files:');
  for (const f of request.files) out.push(`  ${f.action === 'delete' ? '- remove' : '+ write '} ${f.relPath}`);
  if (!request.jarsInstalled && request.proposals.some((p) => p.modChanges.some((c) => c.action !== 'set-side'))) {
    out.push("The pack's mods are not downloaded in this folder yet: only the pack description changes. Run `mpa install` afterwards.");
  }
  if (!options.applying) out.push('Dry-run — nothing written. Add --apply to apply this fix.');
  return `${out.join('\n')}\n`;
}

/** After the guarded apply (FR-13). */
export function renderFixApplied(result: {
  readonly applied: boolean;
  readonly written: readonly string[];
  readonly reason?: string;
  readonly changeId?: string;
  readonly instancePath: string;
}): string {
  if (!result.applied) return `Not applied: ${result.reason ?? 'unknown reason'}\n`;
  return (
    `Fix applied — changed ${result.written.length} file(s).` +
    `${result.changeId ? ` History entry ${result.changeId}.` : ''}` +
    ` To take it back: mpa undo --instance ${result.instancePath}\n`
  );
}
