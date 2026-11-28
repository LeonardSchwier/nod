import { spawn } from 'node:child_process';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { connect } from './cdp.mjs';
import {
  advance,
  check,
  desktopShot,
  enginePage,
  facts,
  finish,
  launch,
  log,
  phase,
  ps,
  quit,
  startFakeModel,
  toastRows,
  wait,
} from './lib.mjs';

const chromePath = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const chromePort = 9333;
const fake = startFakeModel();
log('do not disturb', await ps('dnd', 'off'));
const instrument = `(() => {
  const Native = window.Notification;
  if (!Native) return;
  window.__nodNotes = [];
  class Recorded extends Native {
    constructor(title, options) {
      super(title, options);
      const record = { title, body: options && options.body, created: performance.now(), shown: null, closed: null, closedBy: null };
      window.__nodNotes.push(record);
      this.addEventListener('show', () => (record.shown = performance.now()));
      this.addEventListener('close', () => (record.closedEvent = performance.now()));
      const close = this.close.bind(this);
      this.close = () => {
        record.closed = performance.now();
        record.closedBy = new Error().stack.split('\\n').slice(2, 5).join(' | ');
        close();
      };
    }
  }
  window.Notification = Recorded;
})()`;

async function chromeTargets() {
  try {
    return await (await fetch(`http://127.0.0.1:${chromePort}/json/list`)).json();
  } catch {
    return [];
  }
}

let desktopPage;
let origin;
let cookies = [];
await phase('read the owner session from the desktop app', async () => {
  launch();
  desktopPage = await enginePage();
  origin = await desktopPage.evaluate('location.origin');
  ({ cookies } = await desktopPage.send('Network.getCookies', { urls: [origin] }));
  check(
    'read the owner session from the desktop app',
    cookies.length > 0,
    `${cookies.length} cookies for the engine origin`,
  );
});

const profile = await mkdtemp(join(tmpdir(), 'chrome-'));
const chrome = spawn(
  chromePath,
  [
    `--remote-debugging-port=${chromePort}`,
    `--user-data-dir=${profile}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--window-size=1000,720',
    'about:blank',
  ],
  { detached: true, stdio: 'ignore' },
);
chrome.unref();
let page;
let browser;
await phase('Chrome opens the web app as the owner', async () => {
  for (let i = 0; i < 30 && !(await chromeTargets()).some((t) => t.type === 'page'); i++)
    await wait(1000);
  const version = await (await fetch(`http://127.0.0.1:${chromePort}/json/version`)).json();
  facts.chrome = version.Browser;
  browser = await connect({ webSocketDebuggerUrl: version.webSocketDebuggerUrl });
  await browser.send('Browser.grantPermissions', { origin, permissions: ['notifications'] });
  page = await connect((await chromeTargets()).find((t) => t.type === 'page'));
  await page.send('Page.enable');
  await page.send('Network.enable');
  for (const cookie of cookies)
    await page.send('Network.setCookie', {
      name: cookie.name,
      value: cookie.value,
      url: origin,
      path: cookie.path,
      httpOnly: cookie.httpOnly,
      sameSite: cookie.sameSite,
    });
  await page.send('Page.addScriptToEvaluateOnNewDocument', { source: instrument });
  await page.send('Page.navigate', { url: `${origin}/onboarding?replay=1` });
  await wait(4000);
  await page.waitFor(
    `document.readyState === 'complete' && Boolean(document.querySelector('[data-step]'))`,
    60_000,
    'web onboarding',
  );
  const desktopBridge = await page.evaluate(`typeof window.nodDesktop`);
  const permission = await page.evaluate('Notification.permission');
  check(
    'Chrome opens the web app as the owner',
    desktopBridge === 'undefined' && permission === 'granted',
    JSON.stringify({ desktopBridge, permission, chrome: facts.chrome }),
  );
});

await phase('browser step shows the Windows banner', async () => {
  const seen = await advance(page, (s) => s.step === 'notifications');
  await page.waitFor(
    `[...document.querySelectorAll('button')].some((b) => /Turn on notifications/.test(b.textContent))`,
    30_000,
    'Turn on',
  );
  await wait(1500);
  const platform = await page.evaluate(
    `document.querySelector('.ob-notify-banner')?.getAttribute('data-platform') ?? null`,
  );
  await page.shot('c10-browser-step');
  check(
    'browser step shows the Windows banner',
    platform === 'windows',
    `${seen.join(' > ')}; banner ${platform}`,
  );
});

await phase('browser Turn on keeps its confirmation on screen', async () => {
  const before = await toastRows();
  await page.click('Turn on notifications');
  await wait(600);
  await desktopShot('c11-after-turn-on-0.6s');
  await wait(1400);
  await desktopShot('c11-after-turn-on-2s');
  await wait(2000);
  const notes = await page.evaluate('window.__nodNotes');
  const state = await page.state();
  const fresh = (await toastRows()).slice(before.length);
  facts.browserNotes = notes;
  facts.browserToastRows = fresh;
  const confirmation = notes.find((note) => note.body === 'Notifications are on.');
  const lifetime =
    confirmation && confirmation.closed !== null
      ? Math.round(confirmation.closed - confirmation.created)
      : null;
  log('confirmation', JSON.stringify(confirmation), 'step now', state.step);
  check('browser Turn on creates the confirmation', Boolean(confirmation), JSON.stringify(notes));
  check(
    'browser Turn on keeps its confirmation on screen',
    confirmation && confirmation.closed === null,
    `closed after ${lifetime} ms by ${confirmation?.closedBy}; step now ${state.step}; Windows rows ${fresh.length}`,
  );
});

await phase('browser step is skipped when notifications are blocked', async () => {
  await browser.send('Browser.setPermission', {
    origin,
    permission: { name: 'notifications' },
    setting: 'denied',
  });
  await page.send('Page.navigate', { url: `${origin}/onboarding?replay=1` });
  await wait(4000);
  const seen = await advance(page, (s) => !s.url.includes('/onboarding'));
  check(
    'browser step is skipped when notifications are blocked',
    !seen.includes('notifications'),
    seen.join(' > '),
  );
});

await finish('browser');
page?.close();
browser?.close();
desktopPage?.close();
await quit();
fake.kill();
process.exit(0);
