import { writeFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';

export const port = Number(process.env.CDP_PORT || 9333);
export const out = process.env.SHOTS || '/private/tmp/nod-1610-kit/shots';
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

export async function targets() {
  try {
    const response = await fetch(`http://127.0.0.1:${port}/json/list`);
    return (await response.json()).filter((t) => t.type === 'page');
  } catch {
    return [];
  }
}

export async function page(match, timeout = 120_000) {
  const started = Date.now();
  for (;;) {
    const found = (await targets()).find((t) => match(t.url));
    if (found) return connect(found);
    if (Date.now() - started > timeout)
      throw new Error(
        `No page matched within ${timeout} ms: ${(await targets()).map((t) => t.url).join(', ')}`,
      );
    await wait(1000);
  }
}

export async function connect(target) {
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.onopen = resolve;
    ws.onerror = reject;
  });
  let id = 0;
  const pending = new Map();
  ws.onmessage = (event) => {
    const message = JSON.parse(event.data);
    if (message.id && pending.has(message.id)) {
      const { resolve, reject } = pending.get(message.id);
      pending.delete(message.id);
      if (message.error) reject(new Error(JSON.stringify(message.error)));
      else resolve(message.result);
    }
  };
  const send = (method, params = {}, timeout = 45_000) =>
    new Promise((resolve, reject) => {
      const key = ++id;
      const timer = setTimeout(() => {
        pending.delete(key);
        reject(new Error(`${method} did not answer within ${timeout} ms`));
      }, timeout);
      pending.set(key, {
        resolve: (value) => (clearTimeout(timer), resolve(value)),
        reject: (error) => (clearTimeout(timer), reject(error)),
      });
      ws.send(JSON.stringify({ id: key, method, params }));
    });
  async function evaluate(expression) {
    const result = await send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
      userGesture: true,
    });
    if (result.exceptionDetails)
      throw new Error(
        `${result.exceptionDetails.text} ${result.exceptionDetails.exception?.description ?? ''}`,
      );
    return result.result.value;
  }
  async function state() {
    return evaluate(`(() => {
      const visible = (el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== 'hidden'; };
      return {
        url: location.href,
        step: document.querySelector('[data-step]')?.getAttribute('data-step') ?? null,
        progress: document.querySelector('.ob-progress, [class*=progress]')?.textContent?.trim() ?? null,
        buttons: [...document.querySelectorAll('button')].filter(visible).map((b) => (b.textContent.trim() || b.getAttribute('aria-label') || '?') + (b.disabled ? ' [disabled]' : '')),
        text: document.body.innerText.slice(0, 900),
      };
    })()`);
  }
  async function waitFor(expression, timeout = 60_000, label = expression) {
    const started = Date.now();
    for (;;) {
      try {
        if (await evaluate(expression)) return;
      } catch {}
      if (Date.now() - started > timeout)
        throw new Error(
          `Timed out waiting for ${label}. State: ${JSON.stringify(await state().catch(() => null))}`,
        );
      await wait(250);
    }
  }
  async function click(text, { timeout = 30_000 } = {}) {
    const source =
      text instanceof RegExp ? text.source : text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const flags = text instanceof RegExp ? text.flags : '';
    const finder = `[...document.querySelectorAll('button, a, [role=button], [role=radio], [role=checkbox], label')].find((b) => { const r = b.getBoundingClientRect(); return r.width > 0 && !b.disabled && new RegExp(${JSON.stringify(text instanceof RegExp ? source : '^\\s*' + source + '\\s*$')}, ${JSON.stringify(flags)}).test(b.textContent || b.getAttribute('aria-label') || ''); })`;
    await waitFor(`Boolean(${finder})`, timeout, `clickable ${text}`);
    const box = await evaluate(
      `(() => { const b = ${finder}; b.scrollIntoView({ block: 'center' }); const r = b.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`,
    );
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: box.x, y: box.y });
    await send('Input.dispatchMouseEvent', {
      type: 'mousePressed',
      x: box.x,
      y: box.y,
      button: 'left',
      clickCount: 1,
    });
    await send('Input.dispatchMouseEvent', {
      type: 'mouseReleased',
      x: box.x,
      y: box.y,
      button: 'left',
      clickCount: 1,
    });
  }
  async function type(selector, value) {
    await waitFor(`Boolean(document.querySelector(${JSON.stringify(selector)}))`, 30_000, selector);
    await evaluate(`document.querySelector(${JSON.stringify(selector)}).focus()`);
    await send('Input.insertText', { text: value });
  }
  async function shot(name) {
    await mkdir(out, { recursive: true });
    const { data } = await send('Page.captureScreenshot', { format: 'png' });
    await writeFile(join(out, `${name}.png`), Buffer.from(data, 'base64'));
    return join(out, `${name}.png`);
  }
  return { send, evaluate, state, waitFor, click, type, shot, close: () => ws.close(), target };
}
