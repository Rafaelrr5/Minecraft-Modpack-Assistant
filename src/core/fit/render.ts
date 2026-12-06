/**
 * Human-readable rendering of the fit, tuning and after-session reports (spec 0027 FR-8, P8):
 * the one-line answer first, then the evidence. The machine-readable form is the report objects.
 */
import type { MachineReadout } from '../ports/machine.ts';
import type { AfterSessionReport, FitReport, GpuRoutingState, TuningPlan } from './types.ts';

const gb = (mb: number): string => `${(mb / 1024).toFixed(1)} GB`;

export function renderMachine(machine: MachineReadout): string[] {
  const lines = [
    `  Memory:     ${gb(machine.totalRamMb)} total, ${gb(machine.freeRamMb)} free now`,
    `  Processor:  ${machine.cpuThreads} threads`,
    `  System:     ${machine.os.platform} ${machine.os.release}`,
  ];
  if (machine.gpus === 'unknown') {
    lines.push(`  Graphics:   unknown${machine.gpuNote ? ` (${machine.gpuNote})` : ''}`);
  } else if (machine.gpus.length === 0) {
    lines.push('  Graphics:   none reported');
  } else {
    for (const [i, g] of machine.gpus.entries()) {
      const vram =
        g.vramMb === undefined
          ? 'video memory unknown'
          : g.kind === 'integrated'
            ? `${gb(g.vramMb)} video memory reported (shared with the system)`
            : `${gb(g.vramMb)} video memory`;
      lines.push(`  ${i === 0 ? 'Graphics:  ' : '           '} ${g.name} — ${g.kind}, ${vram}`);
    }
  }
  return lines;
}

function renderRouting(routing: GpuRoutingState): string[] {
  const lines = [`  Graphics card for the game: ${routing.message}`];
  if (routing.appPath !== undefined) lines.push(`    Java: ${routing.appPath}`);
  if (routing.rawPreference !== undefined) lines.push(`    Windows setting: ${routing.rawPreference}`);
  return lines;
}

export function renderFit(report: FitReport): string {
  const lines = [report.headline, '', 'This PC'];
  lines.push(...renderMachine(report.machine));
  lines.push('', 'How the memory was worked out');
  for (const step of report.steps) lines.push(`  • ${step}`);
  if (report.heavy.length > 0) {
    lines.push('', 'Heavy parts of this pack');
    for (const h of report.heavy) lines.push(`  • ${h.name}: ${h.note}.`);
  }
  if (report.gpuNotes.length > 0) {
    lines.push('', 'Graphics');
    for (const note of report.gpuNotes) lines.push(`  • ${note}`);
  }
  if (report.routing) lines.push('', ...renderRouting(report.routing));
  if (report.warnings.length > 0) {
    lines.push('', 'Watch out');
    for (const w of report.warnings) lines.push(`  ⚠ ${w}`);
  }
  return `${lines.join('\n')}\n`;
}

export function renderTuningPlan(plan: TuningPlan, options: { readonly applying: boolean }): string {
  const lines: string[] = [];
  const total = plan.changes.length + (plan.gpu ? 1 : 0);
  lines.push(total === 0 ? 'Nothing to change: the settings the assistant knows about are already fine.' : `${total} change(s) proposed:`);
  for (const c of plan.changes) {
    lines.push(`  • ${c.label}: ${c.before} → ${c.after}   (${c.file}, ${c.setting})`);
    lines.push(`      Why: ${c.reason} [${c.source}]`);
  }
  if (plan.gpu) {
    lines.push(`  • Graphics card for Java: ${plan.gpu.before ?? '(no setting)'} → ${plan.gpu.after}`);
    lines.push(`      Program: ${plan.gpu.appPath}`);
    lines.push(`      Where: ${plan.gpu.location} (outside the pack; recorded so it can be undone with 'mpa tune --undo-gpu')`);
    lines.push(`      Why: ${plan.gpu.reason} [DOMAIN-KNOWLEDGE §11.3]`);
  }
  if (plan.gpuSkip !== undefined) lines.push(`  Graphics card: ${plan.gpuSkip}`);
  if (plan.skipped.length > 0) {
    lines.push('', 'Left as they are:');
    for (const s of plan.skipped) lines.push(`  - ${s.file}${s.setting ? ` (${s.setting})` : ''}: ${s.why}`);
  }
  if (!options.applying && total > 0) {
    lines.push('', 'Preview only — nothing changed. Re-run with --apply to make these changes (a backup is taken first; undo with \'mpa undo\').');
  }
  return `${lines.join('\n')}\n`;
}

export function renderAfterSession(report: AfterSessionReport): string {
  const lines = [report.message];
  // The comparison rows carry the card when there are any; say it once (live finding: it printed twice).
  if (report.rendererUse && !report.rows.some((r) => r.what.startsWith('Graphics card'))) {
    lines.push(`  Graphics card used: ${report.rendererUse.renderer} (${report.rendererUse.kind})`);
  }
  if (report.rows.length > 0) {
    lines.push('');
    for (const r of report.rows) {
      const mark = r.trend === 'better' ? '↑ better' : r.trend === 'worse' ? '↓ worse' : r.trend === 'same' ? '= same' : '';
      lines.push(`  ${r.what}: ${r.before === '—' ? r.after : `${r.before} → ${r.after}`}  ${mark}`.trimEnd());
    }
  }
  if (report.routing) lines.push('', ...renderRouting(report.routing));
  return `${lines.join('\n')}\n`;
}
