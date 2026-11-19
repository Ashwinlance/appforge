// Minimal headless-browser driver for UI tests, using the Chrome DevTools Protocol directly (no extra packages).
// Finds Chrome or Edge (or CHROME_PATH). Tests that need it call `findBrowser()` and skip when it returns null.
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const CANDIDATES = [
  process.env.CHROME_PATH,
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
  path.join(process.env.LOCALAPPDATA || '', 'Google/Chrome/Application/chrome.exe'),
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/microsoft-edge',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
].filter(Boolean);
const findBrowser = () => CANDIDATES.find((p) => { try { return fs.statSync(p).isFile(); } catch { return false; } }) || null;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function launch() {
  const exe = findBrowser();
  if (!exe) throw new Error('No Chrome/Edge found (set CHROME_PATH)');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'appforge-chrome-'));
  const proc = spawn(exe, ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${dir}`, '--no-first-run', '--no-default-browser-check',
    '--disable-extensions', '--disable-gpu', '--disable-background-networking', '--disable-sync', 'about:blank'], { stdio: 'ignore' });
  let port;
  for (let i = 0; i < 100 && !port; i++) { await sleep(100); try { port = fs.readFileSync(path.join(dir, 'DevToolsActivePort'), 'utf8').split('\n')[0]; } catch {} }
  if (!port) { proc.kill(); throw new Error('Browser did not start'); }
  const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  const ws = new WebSocket(list.find((t) => t.type === 'page').webSocketDebuggerUrl);
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
  let seq = 0; const waiting = new Map(), listeners = [];
  ws.onmessage = (m) => {
    const d = JSON.parse(m.data);
    if (d.id && waiting.has(d.id)) { const { res, rej } = waiting.get(d.id); waiting.delete(d.id); d.error ? rej(new Error(d.error.message)) : res(d.result); }
    else if (d.method) for (const l of listeners) l(d);
  };
  const send = (method, params = {}) => new Promise((res, rej) => { const id = ++seq; waiting.set(id, { res, rej }); ws.send(JSON.stringify({ id, method, params })); });
  const errors = [];
  listeners.push((d) => {
    if (d.method === 'Runtime.exceptionThrown') errors.push(d.params.exceptionDetails.exception?.description || d.params.exceptionDetails.text);
  });
  await send('Page.enable'); await send('Runtime.enable');
  const page = {
    send, errors,
    // Evaluate an expression in the page (await-able); returns its JSON value.
    async eval(expr) {
      const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
      if (r.exceptionDetails) throw new Error('page: ' + (r.exceptionDetails.exception?.description || r.exceptionDetails.text));
      return r.result.value;
    },
    async goto(url) {
      const loaded = new Promise((r) => { const l = (d) => { if (d.method === 'Page.loadEventFired') { listeners.splice(listeners.indexOf(l), 1); r(); } }; listeners.push(l); });
      await send('Page.navigate', { url }); await loaded; await sleep(300);
    },
    async viewport(width, height, mobile) {
      await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: !!mobile });
      await send('Emulation.setTouchEmulationEnabled', { enabled: !!mobile, maxTouchPoints: 5 });
    },
    async tap(x, y) { await page.touch('touchStart', x, y); await sleep(40); await page.touch('touchEnd'); },
    touch: (type, x, y) => send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' || type === 'touchCancel' ? [] : [{ x, y }] }),
    // Press and hold, then drag along a path of points.
    async touchDrag(from, to, { hold = 450, steps = 12 } = {}) {
      await page.touch('touchStart', from.x, from.y); await sleep(hold);
      for (let i = 1; i <= steps; i++) { await page.touch('touchMove', from.x + ((to.x - from.x) * i) / steps, from.y + ((to.y - from.y) * i) / steps); await sleep(16); }
      await sleep(60); await page.touch('touchEnd');
    },
    // A fast swipe (no hold) – should scroll, not drag.
    async swipe(from, to, steps = 8) {
      await page.touch('touchStart', from.x, from.y);
      for (let i = 1; i <= steps; i++) { await page.touch('touchMove', from.x + ((to.x - from.x) * i) / steps, from.y + ((to.y - from.y) * i) / steps); await sleep(10); }
      await page.touch('touchEnd');
    },
    rect: (sel) => page.eval(`(()=>{const r=document.querySelector(${JSON.stringify(sel)})?.getBoundingClientRect();return r&&{x:r.x,y:r.y,w:r.width,h:r.height,cx:r.x+r.width/2,cy:r.y+r.height/2}})()`),
    waitFor: async (expr, ms = 5000) => { const t = Date.now(); while (Date.now() - t < ms) { if (await page.eval(expr).catch(() => false)) return true; await sleep(50); } throw new Error('timed out waiting for ' + expr); },
  };
  return {
    page,
    async close() { try { ws.close(); } catch {} proc.kill(); await sleep(300); try { fs.rmSync(dir, { recursive: true, force: true }); } catch {} },
  };
}

module.exports = { launch, findBrowser, sleep };
