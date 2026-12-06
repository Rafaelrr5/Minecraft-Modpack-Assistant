/**
 * The after-session check (spec 0027 FR-7) — read one game log and compare it with the session
 * before a change. Pure: the log text comes in, a summary goes out. Every signal is a line the game
 * or a mod prints (DOMAIN-KNOWLEDGE §11.4):
 *
 * - renderer: Sodium's `OpenGL Renderer: …` [S39], or Forge/NeoForge's `GL info: … GL version …` [S42];
 * - startup: from the first log line's time to `Sound engine started` (§10), times as
 *   `[HH:mm:ss]` (vanilla/Fabric [S43]) or `[ddMMMyyyy HH:mm:ss.SSS]` (Forge/NeoForge);
 * - tick lag: `Can't keep up! Is the server overloaded? Running Nms or N ticks behind` [S44];
 * - out of memory: `java.lang.OutOfMemoryError`.
 */
import { rendererUse } from './gpu.ts';
import type { GpuInfo } from '../ports/machine.ts';
import type { AfterSessionReport, GpuRoutingState, SessionBaseline, SessionComparisonRow, SessionSummary, Trend } from './types.ts';

const TIME_RE = /^\[(?:[^\]]*?\s)?(\d{2}):(\d{2}):(\d{2})(?:\.(\d{3}))?\]/;
const SODIUM_RENDERER_RE = /OpenGL Renderer:\s*(.+?)\s*$/;
const FML_RENDERER_RE = /GL info:\s*(.+?)\s+GL version\b/;
const LAG_RE = /Can't keep up! Is the server overloaded\? Running (\d+)ms or (\d+) ticks behind/;
const OOM_RE = /java\.lang\.OutOfMemoryError/;
const READY_RE = /Sound engine started/;

function seconds(match: RegExpExecArray): number {
  const [, h, m, s, ms] = match;
  return Number(h) * 3600 + Number(m) * 60 + Number(s) + (ms !== undefined ? Number(ms) / 1000 : 0);
}

/** Summarise one `latest.log`. */
export function parseSessionLog(text: string): SessionSummary {
  const lines = text.split(/\r?\n/);
  let first: number | undefined;
  let ready: number | undefined;
  let renderer: string | undefined;
  let rendererLine: number | undefined;
  let tickLagEvents = 0;
  let maxBehindMs = 0;
  let outOfMemoryLine: number | undefined;

  for (const [index, line] of lines.entries()) {
    const time = TIME_RE.exec(line);
    if (time !== null) {
      const t = seconds(time);
      if (first === undefined) first = t;
      if (ready === undefined && READY_RE.test(line)) {
        // A session that crosses midnight wraps the clock once.
        ready = t < first ? t + 24 * 3600 : t;
      }
    }
    if (renderer === undefined) {
      const r = SODIUM_RENDERER_RE.exec(line) ?? FML_RENDERER_RE.exec(line);
      if (r?.[1] !== undefined) {
        renderer = r[1];
        rendererLine = index + 1;
      }
    }
    const lag = LAG_RE.exec(line);
    if (lag !== null) {
      tickLagEvents += 1;
      maxBehindMs = Math.max(maxBehindMs, Number(lag[1]));
    }
    if (outOfMemoryLine === undefined && OOM_RE.test(line)) outOfMemoryLine = index + 1;
  }

  return {
    ...(renderer !== undefined ? { renderer, rendererLine } : {}),
    ...(first !== undefined && ready !== undefined ? { startupSeconds: Math.round((ready - first) * 10) / 10 } : {}),
    tickLagEvents,
    maxBehindMs,
    outOfMemory: outOfMemoryLine !== undefined,
    ...(outOfMemoryLine !== undefined ? { outOfMemoryLine } : {}),
  };
}

function trendOf(before: number | undefined, after: number | undefined, lowerIsBetter = true): Trend {
  if (before === undefined || after === undefined) return 'unknown';
  if (before === after) return 'same';
  return (after < before) === lowerIsBetter ? 'better' : 'worse';
}

const sec = (v: number | undefined): string => (v === undefined ? 'unknown' : `${v} s`);

/** Before/after rows for the signals both sessions have (spec 0027 FR-7). */
export function compareSessions(
  before: SessionSummary,
  after: SessionSummary,
  gpus: readonly GpuInfo[] | 'unknown',
): SessionComparisonRow[] {
  const kindOf = (s: SessionSummary): string =>
    s.renderer === undefined ? 'unknown' : `${s.renderer} (${rendererUse(s.renderer, gpus).kind})`;
  const rank = (s: SessionSummary): number | undefined => {
    if (s.renderer === undefined) return undefined;
    const k = rendererUse(s.renderer, gpus).kind;
    return k === 'dedicated' ? 0 : k === 'integrated' ? 1 : undefined;
  };
  return [
    { what: 'Graphics card used', before: kindOf(before), after: kindOf(after), trend: trendOf(rank(before), rank(after)) },
    {
      what: 'Startup time',
      before: sec(before.startupSeconds),
      after: sec(after.startupSeconds),
      trend: trendOf(before.startupSeconds, after.startupSeconds),
    },
    {
      what: 'World fell behind ("Can\'t keep up")',
      before: `${before.tickLagEvents} time(s), worst ${before.maxBehindMs} ms`,
      after: `${after.tickLagEvents} time(s), worst ${after.maxBehindMs} ms`,
      trend: trendOf(before.tickLagEvents, after.tickLagEvents),
    },
    {
      what: 'Ran out of memory',
      before: before.outOfMemory ? 'yes' : 'no',
      after: after.outOfMemory ? 'yes' : 'no',
      trend: trendOf(before.outOfMemory ? 1 : 0, after.outOfMemory ? 1 : 0),
    },
  ];
}

export interface AfterSessionInput {
  /** The current `latest.log`, `null` when there is none. */
  readonly logText: string | null;
  readonly logSha256?: string | null;
  readonly baseline?: SessionBaseline;
  readonly gpus: readonly GpuInfo[] | 'unknown';
  readonly routing?: GpuRoutingState;
}

/** Build the after-session report (spec 0027 FR-7). */
export function afterSession(input: AfterSessionInput): AfterSessionReport {
  const routing = input.routing ? { routing: input.routing } : {};
  if (input.logText === null) {
    return { status: 'no-log', rows: [], ...routing, message: 'No game log yet: start the game once, play a little, close it, then check again.' };
  }
  if (input.baseline?.logSha256 !== undefined && input.logSha256 !== undefined && input.baseline.logSha256 === input.logSha256) {
    return {
      status: 'no-new-session',
      rows: [],
      ...routing,
      message: 'This is still the game session from before the change: play once, close the game, then check again.',
    };
  }
  const after = parseSessionLog(input.logText);
  const use = after.renderer !== undefined ? { rendererUse: rendererUse(after.renderer, input.gpus) } : {};
  if (input.baseline?.before === undefined) {
    return {
      status: 'no-baseline',
      after,
      rows: compareSessions({ tickLagEvents: 0, maxBehindMs: 0, outOfMemory: false }, after, input.gpus).map((r) => ({
        ...r,
        before: '—',
        trend: 'unknown' as const,
      })),
      ...use,
      ...routing,
      message: 'Read the last game session. There is no earlier session recorded by a tuning change to compare it with.',
    };
  }
  const rows = compareSessions(input.baseline.before, after, input.gpus);
  const better = rows.filter((r) => r.trend === 'better').length;
  const worse = rows.filter((r) => r.trend === 'worse').length;
  return {
    status: 'compared',
    after,
    before: input.baseline.before,
    rows,
    ...use,
    ...routing,
    message: `Compared with the session before the change: ${better} better, ${worse} worse.`,
  };
}
