/**
 * End-to-end walkthrough of the guided lifecycle in the REAL built app (spec 0022, AC-1).
 *
 * `desktop:smoke` proves the bridge is intact and the screens mount. This goes one step further and
 * drives the flow the card is about: type a real instance path, run each read-only step, and assert
 * that the app answers and carries context forward. It is the difference between "the Install
 * screen exists" and "pressing Check on the Install screen produces an answer".
 *
 * Safety: every action it triggers is a dry-run/read-only path (Constitution P4). It never presses
 * a confirm button, so it cannot write to the throwaway instance it points at — and the harness
 * asserts afterwards that the folder is still untouched.
 *
 * Opt-in via `MPA_E2E=1`, driven by `scripts/desktop-e2e.mjs`; dynamically imported so it stays out
 * of the shipped boot path. Prints `MPA_E2E_RESULT <json>` for the harness.
 */
import type { BrowserWindow } from 'electron';

export const E2E_RESULT_PREFIX = 'MPA_E2E_RESULT ';

interface E2EReport {
  readonly ok: boolean;
  readonly checks: readonly { readonly name: string; readonly ok: boolean; readonly detail: string }[];
}

/**
 * Runs inside the renderer. Uses the native input setter so React's onChange actually fires —
 * assigning `input.value` directly does not notify React and the state would silently stay empty.
 */
const WALKTHROUGH = (instancePath: string): string => `(async () => {
  const checks = [];
  const add = (name, ok, detail) => checks.push({ name, ok, detail: String(detail) });
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const settle = async () => { await sleep(60); };

  const byText = (selector, text) =>
    [...document.querySelectorAll(selector)].find((el) => el.textContent.trim() === text);
  const nav = async (label) => {
    const b = byText('.nav-item', label);
    if (!b) return false;
    b.click();
    await settle();
    return true;
  };
  const setInput = async (labelText, value) => {
    const label = [...document.querySelectorAll('label')]
      .find((l) => l.textContent.trim().startsWith(labelText));
    const input = label?.querySelector('input, textarea');
    if (!input) return false;
    const proto = input instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await settle();
    return true;
  };
  /** Click a button by label and wait until it stops being busy (its text changes back). */
  const clickAndWait = async (label, timeoutMs) => {
    const button = byText('button', label);
    if (!button || button.disabled) return { clicked: false, reason: button ? 'disabled' : 'missing' };
    button.click();
    const deadline = Date.now() + (timeoutMs ?? 15000);
    // Busy state renders an ellipsis label ("Checking…"); wait for the original label to return.
    while (Date.now() < deadline) {
      await sleep(100);
      if (byText('button', label)) return { clicked: true, reason: 'settled' };
    }
    return { clicked: true, reason: 'timeout' };
  };

  // ── Step 1: Resolve ───────────────────────────────────────────────────────────────────────────
  add('navigate to Resolve', await nav('Resolve mods'), 'nav');
  add('the Resolve button is inert with no mods listed',
    byText('button', 'Resolve')?.disabled === true, 'guarded against an empty run');

  add('type the instance folder', await setInput('Instance folder', ${JSON.stringify(instancePath)}), 'input');

  // ── Context carries forward: the path typed on step 1 appears on every later step ─────────────
  for (const step of ['Build instance', 'Install jars', 'Launch', 'Diagnose crash', 'Quests', 'KubeJS scripts']) {
    await nav(step);
    const label = [...document.querySelectorAll('label')]
      .find((l) => l.textContent.trim().startsWith('Instance folder'));
    const value = label?.querySelector('input')?.value ?? '';
    add('the instance path carries to ' + step, value === ${JSON.stringify(instancePath)}, value || '(empty)');
  }

  // ── Out-of-order guidance: later steps warn instead of failing silently ───────────────────────
  await nav('Launch');
  add('Launch warns that nothing is installed yet',
    document.body.textContent.includes('do not look installed yet'), 'cross-step guidance');

  // ── Step 3: Install — dry-run only ("Check what is needed") ───────────────────────────────────
  await nav('Install jars');
  const installRun = await clickAndWait('Check what is needed', 20000);
  add('Install dry-run runs', installRun.clicked && installRun.reason === 'settled', installRun.reason);
  add('Install reports an outcome', document.querySelector('.outcome') !== null,
    document.querySelector('.outcome-headline')?.textContent ?? '(none)');
  add('Install never auto-applies',
    byText('button', 'Download and install…')?.disabled === true ||
      !document.body.textContent.includes('Files were written'),
    'no write without confirmation (P4)');

  // ── Step 4: Launch — dry-run only ("Show the launch command") ─────────────────────────────────
  await nav('Launch');
  const launchRun = await clickAndWait('Show the launch command', 20000);
  add('Launch dry-run runs', launchRun.clicked && launchRun.reason === 'settled', launchRun.reason);
  add('Launch reports an outcome', document.querySelector('.outcome') !== null,
    document.querySelector('.outcome-headline')?.textContent ?? '(none)');
  add('no confirmation dialog opened by itself', document.querySelector('.modal') === null, 'no modal');

  // ── Step 5: Diagnose — read-only ──────────────────────────────────────────────────────────────
  await nav('Diagnose crash');
  const diagRun = await clickAndWait('Diagnose', 20000);
  add('Diagnose runs', diagRun.clicked && diagRun.reason === 'settled', diagRun.reason);
  add('Diagnose answers even with no crash to read', document.querySelector('.outcome') !== null,
    document.querySelector('.outcome-headline')?.textContent ?? '(none)');

  // ── Doctor — read-only ────────────────────────────────────────────────────────────────────────
  await nav('Doctor');
  const doctorRun = await clickAndWait('Run the check', 20000);
  add('Doctor runs', doctorRun.clicked && doctorRun.reason === 'settled', doctorRun.reason);
  add('Doctor lists checks', document.querySelectorAll('.list li').length > 0,
    document.querySelectorAll('.list li').length + ' checks');

  // ── The screens added after the beginner loop ─────────────────────────────────────────────────
  // Their real runs need the catalog (updates/migrate/export/release) or a model (the authoring
  // describe path), neither of which this offline harness has. What IS asserted offline is the
  // property that protects the user's instance: every write screen refuses to offer its write
  // control until a preview has been run in this session, and the read-only screens offer no write
  // control at all (FR-4 / Constitution P4). A regression here is exactly the kind that ships a
  // one-click destructive button, so it is worth proving without the network.
  for (const [screen, writeLabel] of [
    ['Quests', 'Write into the instance…'],
    ['KubeJS scripts', 'Write into the instance…'],
    ['Export pack', 'Write the file…'],
    ['Release', 'Write the release…'],
  ]) {
    add('navigate to ' + screen, await nav(screen), 'nav');
    add(screen + ' mounted', document.querySelector('.screen-head h1') !== null,
      document.querySelector('.screen-head h1')?.textContent ?? '(none)');
    const writeButton = byText('button', writeLabel);
    add(screen + ' will not write before a preview', writeButton?.disabled === true,
      writeButton ? 'inert until previewed' : 'write control missing');
  }

  for (const screen of ['Updates', 'Migrate version']) {
    add('navigate to ' + screen, await nav(screen), 'nav');
    add(screen + ' mounted', document.querySelector('.screen-head h1') !== null,
      document.querySelector('.screen-head h1')?.textContent ?? '(none)');
    // Scope to the screen: the sidebar's own nav buttons ("Install jars") would match otherwise.
    const writeish = [...document.querySelectorAll('.screen button')]
      .filter((b) => /write|apply|install|download/i.test(b.textContent));
    add(screen + ' offers nothing that writes', writeish.length === 0,
      writeish.length + ' write control(s)');
  }

  // ── The two conversations (T-0022-10) ─────────────────────────────────────────────────────────
  // Discover needs no network and no model, so the harness holds a real conversation: answer each
  // question through the answer box, confirm the brief, carry it to Resolve. The Assistant is NOT
  // started — a configured key would make that a real model call; what is asserted is that it
  // explains what would leave the computer and sends nothing before Start (FR-7 / AC-5).
  const waitFor = async (predicate, ms) => {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      if (predicate()) return true;
      await sleep(50);
    }
    return false;
  };
  const askCount = () => document.querySelectorAll('.chat-ask').length;
  const answerTurn = async (text, nth) => {
    if (!(await waitFor(() => askCount() >= nth && byText('button', 'Send') !== undefined, 10000))) return false;
    if (!(await setInput('Your answer', text))) return false;
    byText('button', 'Send')?.click();
    await settle();
    return true;
  };

  add('navigate to Discover', await nav('Discover'), 'nav');
  add('Discover starts nothing by itself', document.querySelector('.chat') === null, 'no conversation before Start');
  byText('button', 'Start')?.click();
  add('Discover asks, and takes a typed answer',
    await answerTurn('fabric, 1.21.1, just me, 6gb, exploration, normal', 1), askCount() + ' question(s)');
  add('Discover asks a follow-up', await answerTurn('none', 2), askCount() + ' question(s)');
  add('Discover offers the brief for confirmation',
    await waitFor(() => byText('button', 'Yes, this brief is right') !== undefined, 10000), 'confirm button');
  byText('button', 'Yes, this brief is right')?.click();
  add('Discover shows the confirmed brief',
    await waitFor(() => document.body.textContent.includes('Your brief'), 10000), 'brief rendered');
  byText('button', 'Use this brief')?.click();
  await settle();
  await nav('Resolve mods');
  const mcLabel = [...document.querySelectorAll('label')].find((l) => l.textContent.trim().startsWith('Minecraft version'));
  const loaderLabel = [...document.querySelectorAll('label')].find((l) => l.textContent.trim().startsWith('Mod loader'));
  add('the brief carries its version to Resolve', mcLabel?.querySelector('input')?.value === '1.21.1',
    mcLabel?.querySelector('input')?.value ?? '(none)');
  add('the brief carries its loader to Resolve', loaderLabel?.querySelector('select')?.value === 'fabric',
    loaderLabel?.querySelector('select')?.value ?? '(none)');
  add('Resolve offers mods that fit the brief',
    document.body.textContent.includes('Also suggest mods that fit your brief'), 'suggestion option');

  add('navigate to Assistant', await nav('Assistant'), 'nav');
  const disclosed = await waitFor(() => document.body.textContent.includes('Before you start'), 10000);
  add('Assistant says what would leave the computer before anything is sent',
    disclosed && (document.body.textContent.includes('What leaves this computer') ||
      document.body.textContent.includes('No language model is set up')),
    disclosed ? 'disclosure shown' : 'no disclosure');
  add('Assistant sends nothing until Start', document.querySelector('.chat') === null, 'no conversation yet');
  const startWithModel = [...document.querySelectorAll('.screen button')]
    .find((b) => b.textContent.trim().startsWith('Start with '));
  if (startWithModel) {
    add('a model session needs the acknowledgement first', startWithModel.disabled === true, 'inert until ticked');
  }

  // ── The expert toggle reveals detail rather than changing behaviour ───────────────────────────
  // Checked on a screen that has actually produced a report — the toggle reveals detail *about a
  // result*, so an empty screen would compare two identical empty renders and prove nothing.
  await nav('Doctor');
  await clickAndWait('Run the check', 20000);
  const before = document.body.textContent.length;
  const toggle = document.querySelector('.topbar input[type=checkbox]');
  toggle?.click();
  await settle();
  add('the technical-detail toggle reveals more', document.body.textContent.length > before,
    before + ' → ' + document.body.textContent.length + ' chars');

  return { ok: checks.every((c) => c.ok), checks };
})()`;

/** Drive the walkthrough against a loaded window. Never throws. */
export async function runE2E(win: BrowserWindow, instancePath: string): Promise<E2EReport> {
  let report: E2EReport;
  try {
    // Wait for the shell before touching it — `did-finish-load` precedes React's first paint.
    await win.webContents.executeJavaScript(
      `(async () => {
        for (let i = 0; i < 100 && document.querySelector('.nav-item') === null; i++) {
          await new Promise((r) => setTimeout(r, 50));
        }
        return true;
      })()`,
      true,
    );
    report = (await win.webContents.executeJavaScript(WALKTHROUGH(instancePath), true)) as E2EReport;
  } catch (error) {
    report = { ok: false, checks: [{ name: 'walkthrough executed', ok: false, detail: String(error) }] };
  }
  process.stdout.write(`${E2E_RESULT_PREFIX}${JSON.stringify(report)}\n`);
  return report;
}
