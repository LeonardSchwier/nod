import { execFile, spawn } from 'node:child_process';
import { appendFileSync, mkdirSync } from 'node:fs';
import { copyFile, mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { connect, out, targets } from './cdp.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const run = promisify(execFile);
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const exe = join(process.env.LOCALAPPDATA ?? tmpdir(), 'Programs/nod/nod.exe');
const results = [];
const facts = {};
const started = Date.now();
const log = (...parts) => console.log(`[${((Date.now() - started) / 1000).toFixed(1)}s]`, ...parts);

function check(name, ok, detail = '') {
  results.push({ name, ok: Boolean(ok), detail: String(detail).slice(0, 1500) });
  mkdirSync(out, { recursive: true });
  appendFileSync(
    join(out, 'progress.jsonl'),
    `${JSON.stringify({ ...results.at(-1), at: new Date().toISOString() })}\n`,
  );
  log(ok ? 'PASS' : 'FAIL', name, detail ? `— ${String(detail).slice(0, 600)}` : '');
}

async function ps(command, arg = '') {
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

const desktopShot = (name) => ps('screenshot', join(out, `${name}.png`));

async function toastRows() {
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
        'SELECT h.PrimaryId AS handler, n.Payload AS payload, CAST(n.ArrivalTime AS TEXT) AS arrival, n.Type AS type FROM Notification n JOIN NotificationHandler h ON h.RecordId = n.HandlerId ORDER BY n.Id',
      )
      .all()
      .map((row) => ({
        handler: row.handler,
        type: row.type,
        arrival: String(row.arrival),
        payload: Buffer.from(row.payload ?? '')
          .toString('utf8')
          .slice(0, 700),
      }));
    db.close();
    return rows;
  } catch (error) {
    return [{ error: error.message }];
  }
}

async function onboardingPage(timeout = 30_000) {
  const begin = Date.now();
  for (;;) {
    const target = (await targets()).find(
      (t) => t.url.startsWith('http://127.0.0.1') || t.url.startsWith('http://localhost'),
    );
    if (target) return connect(target);
    if (Date.now() - begin > timeout)
      throw new Error(`No engine page. Targets: ${(await targets()).map((t) => t.url).join(', ')}`);
    await wait(1000);
  }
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
]);
const prefer = [
  'Get started',
  'Not now',
  'Continue without email',
  'Continue',
  'Finish',
  'Done',
  'Start using Nod',
];

async function advance(page, until, { notNowOnNotifications = false } = {}) {
  const seen = [];
  let stuck = 0;
  for (let i = 0; i < 60; i++) {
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
      if (stuck % 20 === 0) log('model connect retry', await connectModel());
      await wait(1000);
      continue;
    }
    let choice = prefer.find(
      (name) =>
        enabled.includes(name) &&
        !(name === 'Not now' && state.step === 'notifications' && !notNowOnNotifications),
    );
    if (
      !choice &&
      state.step === 'notifications' &&
      !notNowOnNotifications &&
      enabled.includes('Turn on notifications')
    )
      choice = 'Turn on notifications';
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

const settings = (page) =>
  page.evaluate(
    'window.nodDesktop.getSettings().then((s) => ({ notifications: s.notifications, notificationSound: s.notificationSound, theme: s.theme }))',
  );

async function phase(name, fn) {
  try {
    await fn();
  } catch (error) {
    check(name, false, error.message);
    await desktopShot(`fail-${name}`);
  }
}

await mkdir(out, { recursive: true });
setTimeout(() => {
  appendFileSync(
    join(out, 'progress.jsonl'),
    `${JSON.stringify({ name: 'watchdog', ok: false, detail: 'flow ran over 30 minutes' })}\n`,
  );
  process.exit(2);
}, 30 * 60_000).unref();
const fake = spawn(process.execPath, [join(here, 'fake-model.mjs')], {
  env: { ...process.env, FAKE_MODEL_DELAY: '9000' },
  stdio: ['ignore', 'pipe', 'pipe'],
});
fake.stdout.on('data', (data) => process.stdout.write(`[fake-model] ${data}`));

facts.shortcut = await ps('shortcut-info');
facts.dndAtStart = await ps('dnd', 'off');
log('do not disturb', facts.dndAtStart);
log('shortcut', facts.shortcut);
facts.toastRowsAtStart = (await toastRows()).length;

log('Launching', exe);
if (!process.env.SKIP_LAUNCH)
  spawn(exe, ['--remote-debugging-port=9222'], { detached: true, stdio: 'ignore' }).unref();

let page;
await phase('first launch reaches onboarding', async () => {
  const begin = Date.now();
  let clicked = false;
  let last = '';
  while (Date.now() - begin < 25 * 60_000) {
    const all = await targets();
    const engine = all.find(
      (t) => t.url.startsWith('http://127.0.0.1') && t.url.includes('/onboarding'),
    );
    if (engine) {
      page = await connect(engine);
      break;
    }
    const setup = all.find((t) => t.url.startsWith('nod-setup:'));
    if (setup) {
      const p = await connect(setup);
      const state = await p.state().catch(() => null);
      const summary = state ? `${state.step} | ${state.buttons.join(' · ')}` : 'no state';
      if (summary !== last) {
        last = summary;
        log('setup', summary);
        await p.shot(`a00-setup-${Date.now() - begin}`).catch(() => {});
      }
      if (state && !clicked && state.buttons.includes('Get started')) {
        await p.click('Get started');
        clicked = true;
        log('clicked Get started');
      }
      p.close();
    }
    await ps('close-wsl-welcome');
    await wait(3000);
  }
  if (!page) throw new Error(`Engine onboarding never opened. Last setup state: ${last}`);
  check('first launch reaches onboarding', true, `${Math.round((Date.now() - begin) / 1000)} s`);
});
if (!page) {
  await desktopShot('fail-no-onboarding');
  await writeFile(join(out, 'results.json'), JSON.stringify({ results, facts }, null, 2));
  process.exit(1);
}

async function connectModel() {
  await page.waitFor(
    `location.protocol === 'http:' && document.readyState === 'complete' && Boolean(document.querySelector('[data-step]'))`,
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
  return status;
}

await phase('connect synthetic model', async () => {
  const status = await connectModel();
  const quiet = await page.evaluate(
    `fetch(location.origin + '/api/preferences', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ quietHoursEnabled: false }) }).then(async (r) => r.status + ' ' + (await r.text()).slice(0, 200))`,
  );
  check('connect synthetic model', status === 200, `endpoint ${status}; quiet hours off: ${quiet}`);
});

await phase('Windows step appears in setup', async () => {
  log(await ps('close-wsl-welcome'));
  const seen = await advance(page, (s) => s.step === 'notifications');
  facts.stepsToNotifications = seen;
  await page.waitFor(
    `[...document.querySelectorAll('button')].some((b) => /Turn on notifications/.test(b.textContent))`,
    30_000,
    'Turn on button',
  );
  await wait(1500);
  const info = await page.evaluate(`(() => {
    const banner = document.querySelector('.ob-notify-banner');
    const progress = [...document.querySelectorAll('[aria-label],[aria-valuetext],[role=progressbar]')].map((e) => e.getAttribute('aria-label') || e.getAttribute('aria-valuetext')).filter((t) => /step/i.test(t || ''));
    return { platform: navigator.platform, bannerPlatform: banner?.getAttribute('data-platform') ?? null, font: banner ? getComputedStyle(banner).fontFamily : null, progress, note: document.querySelector('.ob-notify-note')?.textContent ?? null, text: document.querySelector('.ob-notifications')?.innerText ?? null };
  })()`);
  facts.stepInfo = info;
  log(await ps('close-wsl-welcome'));
  await wait(500);
  await page.shot('a10-step-light');
  await desktopShot('a10-desktop');
  check(
    'Windows step appears in setup',
    info.bannerPlatform === 'windows',
    JSON.stringify({ seen, ...info }),
  );
});

await phase('step in dark mode and narrow window', async () => {
  await page.evaluate(`window.nodDesktop.saveSettings({ theme: 'dark' }).then(() => 1)`);
  await wait(1000);
  await page.shot('a11-step-dark');
  await page.evaluate(`window.nodDesktop.saveSettings({ theme: 'system' }).then(() => 1)`);
  await page.send('Emulation.setDeviceMetricsOverride', {
    width: 420,
    height: 820,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await wait(800);
  await page.shot('a12-step-420');
  await page.send('Emulation.clearDeviceMetricsOverride');
  await wait(500);
  check('step in dark mode and narrow window', true, 'screenshots a11, a12');
});

await phase('runner can show a control toast', async () => {
  const before = (await toastRows()).length;
  facts.dndBeforeControl = await ps('dnd', 'off');
  log('control toast', await ps('control-toast'));
  await wait(2000);
  await desktopShot('a13-control-toast');
  const uia = await ps('toasts', 'Runner control toast');
  const rows = await toastRows();
  facts.controlToastUia = uia;
  check(
    'runner can show a control toast',
    rows.length > before || /control toast/i.test(uia),
    `rows ${before}->${rows.length}; uia ${uia.slice(0, 400)}`,
  );
  await wait(7000);
});

await phase('Turn on saves and shows a real Windows notification', async () => {
  const before = await settings(page);
  const rowsBefore = await toastRows();
  await page.click('Turn on notifications');
  const shots = [];
  for (const [ms, name] of [
    [900, 'a14-toast-1'],
    [2200, 'a14-toast-2'],
    [3800, 'a14-toast-3'],
  ]) {
    await wait(ms - (shots.at(-1)?.ms ?? 0));
    shots.push({ ms, result: await desktopShot(name) });
  }
  const uia = await ps('toasts', 'Notifications are on');
  facts.centerAfterTurnOn = await ps('dnd', join(out, 'a14-center.png'));
  const after = await settings(page);
  const state = await page.state();
  const rows = await toastRows();
  const fresh = rows.slice(rowsBefore.length);
  const nod = fresh.filter((row) => /Notifications are on/.test(row.payload ?? ''));
  facts.turnOn = { before, after, step: state.step, uia, fresh };
  check(
    'Turn on saves notifications on, sound off',
    after.notifications === true && after.notificationSound === false,
    JSON.stringify({ before, after }),
  );
  check('setup moves on after Turn on', state.step !== 'notifications', `now at ${state.step}`);
  check(
    'Windows records Nod’s “Notifications are on.” toast',
    nod.length > 0,
    JSON.stringify(nod.length ? nod : fresh).slice(0, 900),
  );
  check(
    'silent toast payload',
    nod.length > 0 && /silent="true"/.test(nod[0].payload),
    nod[0]?.payload ?? 'no payload',
  );
  facts.nodToastHandler = nod[0]?.handler ?? null;
  facts.turnOnUia = uia;
});

await phase('Back shows Continue and Notifications are on', async () => {
  await page.click('Back');
  await page.waitFor(
    `document.querySelector('[data-step]')?.getAttribute('data-step') === 'notifications'`,
    20_000,
    'back on step',
  );
  await wait(1500);
  const state = await page.state();
  await page.shot('a15-back');
  check(
    'Back shows Continue and Notifications are on',
    state.buttons.includes('Continue') && /Notifications are on\./.test(state.text),
    state.buttons.join(' · '),
  );
});

await phase('finish setup, first chat has no notifications card', async () => {
  await page.click('Continue');
  const seen = await advance(page, (s) => !s.url.includes('/onboarding'));
  facts.stepsToChat = seen;
  await page.waitFor(`/I’m Nod/.test(document.body.innerText)`, 120_000, 'greeting');
  await wait(3000);
  const text = await page.evaluate('document.body.innerText');
  await page.shot('a20-first-chat');
  check(
    'finish setup, first chat has no notifications card',
    !/Get notified by Nod/.test(text) && !document_has_card(text),
    `steps ${seen.join(' > ')}`,
  );
});

function document_has_card(text) {
  return /Enable notifications/.test(text);
}

await phase('Settings shows notifications on and sound off', async () => {
  await page.evaluate(`(location.assign('/settings/notifications'), 1)`);
  await page.waitFor(
    `document.querySelectorAll('[role=switch]').length > 2`,
    60_000,
    'settings switches',
  );
  await wait(1000);
  const switches = await page.evaluate(
    `Object.fromEntries([...document.querySelectorAll('[role=switch]')].map((s) => [(s.closest('label,div')?.textContent || s.getAttribute('aria-label') || '').trim().slice(0, 40), s.getAttribute('aria-checked')]))`,
  );
  await page.shot('a21-settings');
  check(
    'Settings shows notifications on and sound off',
    switches['Notifications'] === 'true' && switches['Play a sound'] === 'false',
    JSON.stringify(switches),
  );
});

await phase('reply notification while minimised, click opens Nod', async () => {
  await page.evaluate(`(location.assign('/'), 1)`);
  await page.waitFor(
    `Boolean(document.querySelector('[contenteditable="true"]'))`,
    60_000,
    'composer',
  );
  await wait(1500);
  const rowsBefore = await toastRows();
  await page.evaluate(`document.querySelector('[contenteditable="true"]').focus()`);
  await page.send('Input.insertText', {
    text: 'Give me a short synthetic summary of nothing in particular.',
  });
  await wait(300);
  await page.click('Send message');
  await wait(800);
  log(await ps('minimize'));
  log('window', await ps('window-state'));
  let nod = [];
  for (let i = 0; i < 12 && !nod.length; i++) {
    await wait(2500);
    const rows = (await toastRows()).slice(rowsBefore.length);
    nod = rows.filter((row) => /synthetic reply/.test(row.payload ?? ''));
    if (i % 3 === 0) await desktopShot(`a22-reply-wait-${i}`);
  }
  await desktopShot('a22-reply-toast');
  check(
    'reply notification arrives while minimised',
    nod.length > 0,
    JSON.stringify(nod).slice(0, 700),
  );
  check(
    'reply notification is silent',
    nod.length > 0 && /silent="true"/.test(nod[0].payload),
    nod[0]?.payload ?? '',
  );
  facts.toastsBeforeClick = await ps('toasts', 'synthetic reply');
  const clicked = await ps('click-toast', 'synthetic reply');
  log('click toast', clicked);
  await wait(3000);
  const windows = await ps('window-state');
  await desktopShot('a23-after-click');
  log(await ps('restore'));
  await wait(1500);
  const url = await page.evaluate('location.href').catch(() => '?');
  check(
    'clicking the notification opens Nod',
    /clicked/.test(clicked) && /"minimized":false/.test(windows),
    `${clicked}; ${windows}; ${url}`,
  );
  await page.shot('a23-page-after-click').catch(() => {});
});

await phase('Replay onboarding skips the step when notifications are on', async () => {
  page.close();
  page = await onboardingPage();
  await page.evaluate(`(location.assign('/onboarding?replay=1'), 1)`);
  await wait(3000);
  const seen = await advance(page, (s) => !s.url.includes('/onboarding'));
  facts.replaySteps = seen;
  check(
    'Replay onboarding skips the step when notifications are on',
    seen.length > 2 && !seen.includes('notifications'),
    seen.join(' > '),
  );
});

await phase('Not now saves nothing and shows no notification', async () => {
  await page.evaluate(`window.nodDesktop.saveSettings({ notifications: false }).then(() => 1)`);
  await page.evaluate(`(location.assign('/onboarding?replay=1'), 1)`);
  await wait(3000);
  const seen = await advance(page, (s) => s.step === 'notifications', {
    notNowOnNotifications: false,
  });
  await page.waitFor(
    `[...document.querySelectorAll('button')].some((b) => /Turn on notifications/.test(b.textContent))`,
    30_000,
    'Turn on button',
  );
  await wait(1500);
  await page.shot('b10-step');
  const rowsBefore = await toastRows();
  await page.click('Not now');
  await wait(4000);
  await desktopShot('b11-after-not-now');
  const after = await settings(page);
  const fresh = (await toastRows()).slice(rowsBefore.length);
  const state = await page.state();
  check(
    'Not now saves nothing and shows no notification',
    after.notifications === false && fresh.length === 0 && state.step !== 'notifications',
    JSON.stringify({ seen, after, fresh: fresh.length, step: state.step }),
  );
  await advance(page, (s) => !s.url.includes('/onboarding'));
  await page.evaluate(`(location.assign('/settings/notifications'), 1)`);
  await page.waitFor(
    `document.querySelectorAll('[role=switch]').length > 2`,
    60_000,
    'settings switches',
  );
  await wait(800);
  const switches = await page.evaluate(
    `Object.fromEntries([...document.querySelectorAll('[role=switch]')].map((s) => [(s.closest('label,div')?.textContent || s.getAttribute('aria-label') || '').trim().slice(0, 40), s.getAttribute('aria-checked')]))`,
  );
  await page.shot('b12-settings');
  check(
    'Settings switch is off after Not now',
    switches['Notifications'] === 'false',
    JSON.stringify(switches),
  );
});

facts.allNodToasts = (await toastRows())
  .filter((row) => !/Runner control toast/.test(row.payload ?? ''))
  .slice(-6);
await writeFile(join(out, 'results.json'), JSON.stringify({ results, facts }, null, 2));
log('SUMMARY');
for (const result of results) console.log(`${result.ok ? 'PASS' : 'FAIL'}  ${result.name}`);
console.log(JSON.stringify(facts, null, 1).slice(0, 6000));
if (!process.env.SKIP_LAUNCH) await run(exe, ['--quit'], { timeout: 60_000 }).catch(() => {});
fake.kill();
process.exit(results.every((result) => result.ok) ? 0 : 1);
