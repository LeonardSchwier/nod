import { execFile, spawn } from 'node:child_process';
import { appendFileSync, mkdirSync } from 'node:fs';
import { copyFile, mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { connect, out, targets } from './cdp.mjs';

const here = dirname(fileURLToPath(import.meta.url));
export const run = promisify(execFile);
export const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
export const exe = join(process.env.LOCALAPPDATA ?? tmpdir(), 'Programs/nod/nod.exe');
export const results = [];
export const facts = {};
const started = Date.now();
export const log = (...parts) =>
  console.log(`[${((Date.now() - started) / 1000).toFixed(1)}s]`, ...parts);

export function check(name, ok, detail = '') {
  results.push({ name, ok: Boolean(ok), detail: String(detail).slice(0, 1500) });
  mkdirSync(out, { recursive: true });
  appendFileSync(
    join(out, 'progress.jsonl'),
    `${JSON.stringify({ ...results.at(-1), at: new Date().toISOString() })}\n`,
  );
  log(ok ? 'PASS' : 'FAIL', name, detail ? `— ${String(detail).slice(0, 700)}` : '');
}

export async function ps(command, arg = '') {
  try {
    const { stdout } = await run(
      'powershell.exe',
      [
        '-NoProfile',
        '-ExecutionPolicy',
        'Bypass',
        '-File',
        join(here, 'desktop.ps1'),
        '-Command',
        command,
        '-Arg',
        arg,
      ],
      { timeout: 90_000, maxBuffer: 16 * 1024 * 1024 },
    );
    return stdout.trim();
  } catch (error) {
    return `ERROR ${error.message.slice(0, 600)}`;
  }
}

export const desktopShot = (name) => ps('screenshot', join(out, `${name}.png`));

export async function toastRows() {
  const base = join(process.env.LOCALAPPDATA ?? tmpdir(), 'Microsoft/Windows/Notifications');
  const copy = await mkdtemp(join(tmpdir(), 'wpn-'));
  for (const suffix of ['', '-wal', '-shm'])
    await copyFile(
      join(base, `wpndatabase.db${suffix}`),
      join(copy, `wpndatabase.db${suffix}`),
    ).catch(() => {});
  try {
    const { DatabaseSync } = await import('node:sqlite');
    const db = new DatabaseSync(join(copy, 'wpndatabase.db'), { readOnly: true });
    const rows = db
      .prepare(
        'SELECT CAST(n.Id AS TEXT) AS id, h.PrimaryId AS handler, n.Payload AS payload, CAST(n.ArrivalTime AS TEXT) AS arrival FROM Notification n JOIN NotificationHandler h ON h.RecordId = n.HandlerId ORDER BY n.Id',
      )
      .all()
      .map((row) => ({
        id: row.id,
        handler: row.handler,
        arrival: row.arrival,
        payload: Buffer.from(row.payload ?? '')
          .toString('utf8')
          .slice(0, 700),
      }));
    db.close();
    return rows;
  } catch (error) {
    return [{ id: 'error', error: error.message }];
  }
}

export function launch(args = []) {
  log('Launching', exe, args.join(' '));
  spawn(exe, ['--remote-debugging-port=9222', ...args], {
    detached: true,
    stdio: 'ignore',
  }).unref();
}

export async function quit() {
  await run(exe, ['--quit'], { timeout: 120_000 }).catch((error) =>
    log('quit', error.message.slice(0, 200)),
  );
  for (let i = 0; i < 60; i++) {
    const { stdout } = await run('tasklist.exe', [
      '/FI',
      'IMAGENAME eq nod.exe',
      '/FO',
      'CSV',
      '/NH',
    ]).catch(() => ({ stdout: '' }));
    if (!stdout.includes('nod.exe')) return true;
    await wait(1000);
  }
  return false;
}

export async function install(installer) {
  log('Installing', installer);
  await run(installer, ['/S'], { timeout: 600_000 });
}

export async function enginePage({
  path = '',
  timeout = 20 * 60_000,
  clickGetStarted = true,
} = {}) {
  const begin = Date.now();
  let clicked = false;
  let last = '';
  while (Date.now() - begin < timeout) {
    const all = await targets();
    const engine = all.find(
      (t) => /^http:\/\/(127\.0\.0\.1|localhost)/.test(t.url) && t.url.includes(path),
    );
    if (engine) {
      const page = await connect(engine);
      await page.waitFor(
        `location.protocol === 'http:' && document.readyState === 'complete'`,
        120_000,
        'engine page ready',
      );
      return page;
    }
    const setup = all.find((t) => t.url.startsWith('nod-setup:'));
    if (setup) {
      const p = await connect(setup);
      const state = await p.state().catch(() => null);
      const summary = state ? `${state.step} | ${state.buttons.join(' · ')}` : 'no state';
      if (summary !== last) {
        last = summary;
        log('setup', summary);
      }
      if (state && clickGetStarted && !clicked && state.buttons.includes('Get started')) {
        await p.click('Get started');
        clicked = true;
        log('clicked Get started');
      }
      p.close();
    }
    await ps('close-wsl-welcome');
    await wait(3000);
  }
  throw new Error(
    `No engine page. Last setup state: ${last}. Targets: ${(await targets()).map((t) => t.url).join(', ')}`,
  );
}

export async function connectModel(page) {
  await page.waitFor(
    `location.protocol === 'http:' && document.readyState === 'complete'`,
    120_000,
    'engine page ready',
  );
  let status = 0;
  for (let attempt = 0; attempt < 5 && status !== 200; attempt++) {
    status = await page
      .evaluate(
        `fetch(location.origin + '/api/models/endpoints', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ url: 'http://127.0.0.1:11999/v1' }) }).then((r) => r.status)`,
      )
      .catch((error) => (log('model connect', error.message.slice(0, 200)), 0));
    if (status !== 200) await wait(3000);
  }
  await page
    .evaluate(
      `fetch(location.origin + '/api/preferences', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ quietHoursEnabled: false }) }).then((r) => r.status)`,
    )
    .catch(() => 0);
  return status;
}

const skip = new Set([
  'Back',
  'Report bug',
  'How Nod uses your data',
  'Connect via Composio',
  'Use a different provider',
  'Edit answer',
  'synthetic-model',
  'Connect to a server',
  'Choose Runtime pack',
  'More providers',
  'Connect',
  'All providers',
  'Show value',
]);
const prefer = [
  'Get started',
  'Not now',
  'Continue without email',
  'Continue',
  'Finish',
  'Done',
  'Start chatting',
  'Continue to chat',
];

export async function advance(page, until, { notNowOnNotifications = false, turnOn = false } = {}) {
  const seen = [];
  let stuck = 0;
  for (let i = 0; i < 80; i++) {
    const state = await page.state().catch(() => null);
    if (!state) {
      await wait(1000);
      continue;
    }
    const label = state.step ?? (state.url.includes('/onboarding') ? 'onboarding?' : 'left');
    if (seen.at(-1) !== label) {
      seen.push(label);
      log('step', label, '|', state.buttons.join(' · '));
    }
    if (until(state)) return seen;
    if (!state.url.includes('/onboarding')) return seen;
    const enabled = state.buttons.filter((b) => !b.endsWith('[disabled]'));
    if (state.step === 'brain' && !enabled.includes('Continue')) {
      if (++stuck > 60)
        throw new Error(
          `AI provider step never enabled Continue: ${JSON.stringify(state).slice(0, 900)}`,
        );
      if (stuck % 20 === 0) log('model connect retry', await connectModel(page));
      await wait(1000);
      continue;
    }
    let choice;
    if (state.step === 'notifications') {
      if (turnOn && enabled.includes('Turn on notifications')) choice = 'Turn on notifications';
      else if (notNowOnNotifications && enabled.includes('Not now')) choice = 'Not now';
      else if (enabled.includes('Continue')) choice = 'Continue';
      else {
        if (++stuck > 40)
          throw new Error(
            `Notifications step without an allowed action: ${state.buttons.join(' · ')}`,
          );
        await wait(1000);
        continue;
      }
    }
    if (!choice) choice = prefer.find((name) => enabled.includes(name));
    if (!choice) choice = enabled.filter((b) => !skip.has(b)).at(-1);
    if (!choice) {
      if (++stuck > 40)
        throw new Error(`Stuck at ${label}: ${JSON.stringify(state).slice(0, 900)}`);
      await wait(1000);
      continue;
    }
    stuck = 0;
    await page
      .click(choice)
      .catch((error) => log('click failed', choice, error.message.slice(0, 200)));
    await wait(1500);
  }
  throw new Error(`Did not finish advancing. Seen: ${seen.join(' > ')}`);
}

export const desktopSettings = (page) =>
  page.evaluate(
    'window.nodDesktop.getSettings().then((s) => ({ notifications: s.notifications, notificationSound: s.notificationSound, theme: s.theme }))',
  );

export const switches = (page) =>
  page.evaluate(
    `Object.fromEntries([...document.querySelectorAll('[role=switch]')].map((s) => [(s.closest('label,div')?.textContent || s.getAttribute('aria-label') || '').trim().slice(0, 40), s.getAttribute('aria-checked')]))`,
  );

export async function phase(name, fn) {
  try {
    await fn();
  } catch (error) {
    check(name, false, error.message);
    await desktopShot(`fail-${name.replace(/[^a-z0-9]+/gi, '-')}`);
  }
}

export function startFakeModel() {
  const fake = spawn(process.execPath, [join(here, 'fake-model.mjs')], {
    env: { ...process.env, FAKE_MODEL_DELAY: '9000' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  fake.stdout.on('data', () => {});
  return fake;
}

export async function finish(name) {
  await mkdir(out, { recursive: true });
  await writeFile(join(out, `${name}-results.json`), JSON.stringify({ results, facts }, null, 2));
  log('SUMMARY', name);
  for (const result of results)
    console.log(
      `${result.ok ? 'PASS' : 'FAIL'}  ${result.name}${result.ok ? '' : ` — ${result.detail.slice(0, 300)}`}`,
    );
  console.log(JSON.stringify(facts, null, 1).slice(0, 5000));
}
