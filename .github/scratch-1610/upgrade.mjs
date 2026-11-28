import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  advance,
  check,
  connectModel,
  desktopSettings,
  desktopShot,
  enginePage,
  facts,
  finish,
  install,
  launch,
  log,
  phase,
  ps,
  quit,
  startFakeModel,
  switches,
  toastRows,
  wait,
} from './lib.mjs';

const scenario = process.env.SCENARIO;
const base = process.env.BASE_INSTALLER;
const next = process.env.PR_INSTALLER;
const startupLog = join(process.env.APPDATA, 'nod/profiles/local/logs/startup.log');
const fake = startFakeModel();
log('do not disturb', await ps('dnd', 'off'));
let page;

await phase('base build installs and opens setup', async () => {
  await install(base);
  launch();
  page = await enginePage({ path: '/onboarding' });
  const status = await connectModel(page);
  check('base build installs and opens setup', status === 200, `model ${status}`);
});

if (scenario === 'finished') {
  await phase('base build finishes setup and shows the old card', async () => {
    const seen = await advance(page, (s) => !s.url.includes('/onboarding'));
    await page.waitFor(`/I’m Nod/.test(document.body.innerText)`, 120_000, 'greeting');
    await page.waitFor(
      `/Get notified by Nod/.test(document.body.innerText)`,
      30_000,
      'old notifications card',
    );
    await page.shot('u1-base-chat');
    const settings = await desktopSettings(page);
    facts.baseSteps = seen;
    check(
      'base build finishes setup and shows the old card',
      settings.notifications === false,
      JSON.stringify({ seen, settings }),
    );
  });
} else {
  await phase('base build stops mid-setup at Join', async () => {
    const seen = await advance(page, (s) => s.step === 'join');
    await page.shot('u2-base-join');
    const cookie = await page.evaluate(
      `document.cookie.split('; ').find((c) => c.startsWith('nod_onboarding_step=')) ?? ''`,
    );
    facts.baseSteps = seen;
    check(
      'base build stops mid-setup at Join',
      /join/.test(decodeURIComponent(cookie)),
      decodeURIComponent(cookie),
    );
  });
}

const linesBefore = (await readFile(startupLog, 'utf8').catch(() => '')).split(/\r?\n/).length;
page?.close();
await phase('update to the PR build', async () => {
  check('base build quits', await quit());
  await install(next);
  launch();
  page = await enginePage();
  await wait(4000);
  const fresh = (await readFile(startupLog, 'utf8').catch(() => ''))
    .split(/\r?\n/)
    .slice(linesBefore - 1);
  facts.startupAfterUpdate = fresh.filter((line) => /fail|error|refus/i.test(line)).slice(0, 10);
  const gone = await page.evaluate(
    `fetch(location.origin + '/api/onboarding/introduction').then((r) => r.status)`,
  );
  check(
    'update to the PR build',
    facts.startupAfterUpdate.length === 0 && gone === 404,
    JSON.stringify({
      introductionRoute: gone,
      failures: facts.startupAfterUpdate,
      url: await page.evaluate('location.href'),
    }),
  );
});

if (scenario === 'finished') {
  await phase('finished owner: chat has no card and nothing changed', async () => {
    await page.waitFor(`/I’m Nod/.test(document.body.innerText)`, 120_000, 'greeting');
    await wait(3000);
    const text = await page.evaluate('document.body.innerText');
    const url = await page.evaluate('location.href');
    const settings = await desktopSettings(page);
    await page.shot('u1-pr-chat');
    check(
      'finished owner: chat has no card and nothing changed',
      !/Get notified by Nod/.test(text) &&
        !url.includes('/onboarding') &&
        settings.notifications === false,
      JSON.stringify({ url, settings }),
    );
  });
  await phase('finished owner: chat turns work after the column drop', async () => {
    await page.waitFor(
      `Boolean(document.querySelector('[contenteditable="true"]'))`,
      60_000,
      'composer',
    );
    await page.evaluate(`document.querySelector('[contenteditable="true"]').focus()`);
    await page.send('Input.insertText', { text: 'Synthetic check after the update.' });
    await wait(300);
    await page.click('Send message');
    await page.waitFor(`/synthetic reply/.test(document.body.innerText)`, 90_000, 'model reply');
    await page.shot('u1-pr-reply');
    check('finished owner: chat turns work after the column drop', true);
  });
  await phase('finished owner: replay asks about notifications', async () => {
    await page.evaluate(`(location.assign('/onboarding?replay=1'), 1)`);
    await wait(3000);
    const seen = await advance(page, (s) => s.step === 'notifications');
    await page.waitFor(
      `[...document.querySelectorAll('button')].some((b) => /Turn on notifications/.test(b.textContent))`,
      30_000,
      'Turn on',
    );
    await wait(1200);
    await page.shot('u1-pr-replay-step');
    check('finished owner: replay asks about notifications', true, seen.join(' > '));
  });
} else {
  await phase('mid-setup owner: where setup resumes after the update', async () => {
    await page.waitFor(
      `Boolean(document.querySelector('[data-step]'))`,
      120_000,
      'onboarding step',
    );
    await wait(1500);
    const state = await page.state();
    facts.resumedAt = state.step;
    await page.shot('u2-pr-resumed');
    check(
      'mid-setup owner: where setup resumes after the update',
      true,
      `resumed at ${state.step}; buttons ${state.buttons.join(' · ')}`,
    );
    const order = ['welcome', 'email', 'about', 'brain', 'notifications', 'privacy', 'join'];
    const moves = [];
    if (order.indexOf(state.step) < order.indexOf('notifications'))
      moves.push(
        ...(await advance(page, (s) => ['notifications', 'privacy', 'join'].includes(s.step))),
      );
    for (let i = 0; i < 3 && (await page.state()).step !== 'notifications'; i++) {
      await page.click('Back');
      await wait(1500);
      moves.push(`back:${(await page.state()).step}`);
    }
    facts.movesToNotifications = moves;
    check(
      'mid-setup owner: the notifications step is reachable after the update',
      (await page.state()).step === 'notifications',
      moves.join(' > '),
    );
  });
  await phase('mid-setup owner: Turn on after the update', async () => {
    const before = await toastRows();
    await page.waitFor(
      `[...document.querySelectorAll('button')].some((b) => /Turn on notifications/.test(b.textContent))`,
      30_000,
      'Turn on',
    );
    await wait(1200);
    await page.click('Turn on notifications');
    await wait(1500);
    await desktopShot('u2-pr-toast');
    const settings = await desktopSettings(page);
    const fresh = (await toastRows())
      .slice(before.length)
      .filter((row) => /Notifications are on/.test(row.payload ?? ''));
    check(
      'mid-setup owner: Turn on after the update',
      settings.notifications === true && fresh.length > 0,
      JSON.stringify({ settings, toasts: fresh.length, handler: fresh[0]?.handler }),
    );
    const seen = await advance(page, (s) => !s.url.includes('/onboarding'));
    await page.waitFor(`/I’m Nod/.test(document.body.innerText)`, 120_000, 'greeting');
    const text = await page.evaluate('document.body.innerText');
    await page.shot('u2-pr-chat');
    check(
      'mid-setup owner: finishes setup without a card',
      !/Get notified by Nod/.test(text),
      seen.join(' > '),
    );
  });
}

await phase('Settings after the update', async () => {
  await page.evaluate(`(location.assign('/settings/notifications'), 1)`);
  await page.waitFor(`document.querySelectorAll('[role=switch]').length > 2`, 60_000, 'switches');
  await wait(800);
  facts.settingsSwitches = await switches(page);
  await page.shot(`u-${scenario}-settings`);
  check(
    'Settings after the update',
    facts.settingsSwitches['Play a sound'] === 'false',
    JSON.stringify(facts.settingsSwitches),
  );
});

await finish(`upgrade-${scenario}`);
await quit();
fake.kill();
process.exit(0);
