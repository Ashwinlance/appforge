// End-to-end test of the real Android app (#40) on an emulator or a USB device:
//   build a TEST apk first:  APPFORGE_ALLOW_HTTP=true npm run android:debug
//   then:                    npm run test:android
// It installs the APK, starts it, and drives the app's own WebView through Chrome's debugging protocol (TEST builds
// only enable WebView debugging). An AppForge server with test data runs on this computer; the emulator reaches it
// at http://10.0.2.2:<port>. Nothing is sent anywhere else.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { execFileSync } = require('node:child_process');
const { startServer, seed } = require('../../tests/helpers');

const PKG = 'app.appforge.client';
const APK = path.join(__dirname, '..', 'android', 'app', 'build', 'outputs', 'apk', 'debug', 'app-debug.apk');
const SDK = process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT || (process.platform === 'win32' ? path.join(process.env.LOCALAPPDATA || '', 'Android', 'Sdk') : path.join(os.homedir(), 'Android', 'Sdk'));
const ADB = path.join(SDK, 'platform-tools', process.platform === 'win32' ? 'adb.exe' : 'adb');
const adb = (...a) => execFileSync(ADB, a, { encoding: 'utf8', timeout: 120000 }).trim();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const device = (() => { try { return adb('devices').split('\n').slice(1).some((l) => /\tdevice$/.test(l.trim())); } catch { return false; } })();
const skip = !fs.existsSync(APK) ? 'build the test APK first (APPFORGE_ALLOW_HTTP=true npm run android:debug)' : !device ? 'no emulator or device connected (adb devices)' : false;
const shots = path.join(__dirname, 'screenshots');

let srv, S, notAppforge, cdp;
const base = () => `http://10.0.2.2:${srv.port}`;

// ---------- a tiny Chrome-debugging-protocol client for the app's WebView ----------
async function connect(timeout = 30000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeout) {
    const sock = (adb('shell', 'cat', '/proc/net/unix').match(/webview_devtools_remote_\d+/g) || []).pop();
    if (sock) {
      adb('forward', 'tcp:9339', `localabstract:${sock}`);
      try {
        const pages = await (await fetch('http://127.0.0.1:9339/json')).json();
        const page = pages.find((p) => p.type === 'page');
        if (page) {
          const ws = new WebSocket(page.webSocketDebuggerUrl); let id = 0; const wait = new Map();
          await new Promise((ok, fail) => { ws.onopen = ok; ws.onerror = fail; });
          ws.onmessage = (m) => { const d = JSON.parse(m.data); if (wait.has(d.id)) { wait.get(d.id)(d); wait.delete(d.id); } };
          const send = (method, params = {}) => new Promise((ok) => { const i = ++id; wait.set(i, ok); ws.send(JSON.stringify({ id: i, method, params })); });
          return {
            ws, send,
            async eval(expr) { const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true }); if (r.result?.exceptionDetails) throw new Error(r.result.exceptionDetails.exception?.description || 'page error'); return r.result?.result?.value; },
            async waitFor(expr, ms = 20000) { const t = Date.now(); for (;;) { try { if (await this.eval(expr)) return; } catch { /* navigating */ } if (Date.now() - t > ms) throw new Error('timed out waiting for ' + expr); await sleep(250); } },
            close() { try { ws.close(); } catch {} },
          };
        }
      } catch { /* the WebView is still starting */ }
    }
    await sleep(500);
  }
  throw new Error('could not reach the app WebView (is this a TEST build with WebView debugging?)');
}
async function launch(clear) {
  cdp?.close();
  if (!clear) { adb('shell', 'input', 'keyevent', 'KEYCODE_HOME'); await sleep(1500); }   // leave the app, as a person would
  adb('shell', 'am', 'force-stop', PKG);
  if (clear) adb('shell', 'pm', 'clear', PKG);
  adb('shell', 'am', 'start', '-n', `${PKG}/.MainActivity`);
  await sleep(1500);
  cdp = await connect();
}
async function screenshot(name) {
  await sleep(2500);   // let the page paint before capturing (the emulator draws its first frame slowly)
  fs.mkdirSync(shots, { recursive: true });
  const png = execFileSync(ADB, ['exec-out', 'screencap', '-p'], { maxBuffer: 64 * 1024 * 1024, timeout: 60000 });
  fs.writeFileSync(path.join(shots, name + '.png'), png);
}
const typeUrl = (u) => cdp.eval(`(()=>{const i=document.getElementById('url');i.value=${JSON.stringify(u)};document.getElementById('f').requestSubmit();return true})()`);
const errText = () => cdp.eval(`document.getElementById('err')?.textContent||''`);

before(async () => {
  if (skip) return;
  // a server that answers /health but isn't AppForge
  notAppforge = http.createServer((q, r) => { r.setHeader('Content-Type', 'application/json'); r.end('{"hello":"world"}'); });
  await new Promise((r) => notAppforge.listen(0, '127.0.0.1', r));
  srv = await startServer(); S = await seed(srv);
  adb('wait-for-device');
  for (let i = 0; i < 180 && adb('shell', 'getprop', 'sys.boot_completed') !== '1'; i++) await sleep(1000);
  // A device with a screen lock keeps its storage locked after a restart, and apps can't start until it is unlocked.
  for (let i = 0; i < 60 && adb('shell', 'getprop', 'sys.user.0.ce_available') !== 'true'; i++) await sleep(1000);
  if (adb('shell', 'getprop', 'sys.user.0.ce_available') !== 'true') throw new Error('The device is locked (screen-lock PIN): unlock it, or use an emulator without a screen lock.');
  adb('install', '-r', '-g', APK);
  await launch(true);
});
after(async () => { cdp?.close(); notAppforge?.close(); await srv?.stop(); try { adb('forward', '--remove', 'tcp:9339'); } catch {} });

test('android: the app starts on the connect screen', { skip }, async () => {
  await cdp.waitFor(`!!document.getElementById('url')`);
  assert.match(await cdp.eval('document.body.innerText'), /Connect to your AppForge/);
  assert.equal(await cdp.eval('location.origin'), 'https://localhost', 'the bundled screen');
  assert.equal(await cdp.eval('!!window.Capacitor?.isNativePlatform?.()'), true, 'running inside the native app');
  await screenshot('1-connect');
});

test('android: wrong addresses are explained, not opened', { skip }, async () => {
  for (const [u, re] of [['', /Enter your AppForge address/], ['ftp://files.example.com', /Use an https:\/\/ address/], ['https://user:pw@example.com', /Don’t put a user name or password/],
    ['http://10.0.2.2:1', /Couldn’t reach that address/], [`http://10.0.2.2:${notAppforge.address().port}`, /isn’t an AppForge server/]]) {
    await typeUrl(u);
    await cdp.waitFor(`!!document.getElementById('err')?.textContent&&!document.getElementById('go').disabled`, 20000);
    assert.match(await errText(), re, u);
    assert.equal(await cdp.eval('location.origin'), 'https://localhost', 'still on the connect screen');
  }
});

test('android: connecting opens AppForge; sign in, add a record – it reaches the server', { skip }, async () => {
  await typeUrl(base());
  await cdp.waitFor(`location.origin===${JSON.stringify(base())}&&!!document.querySelector('main input[name=email]')`, 30000);
  await screenshot('2-signin');
  await cdp.eval(`(()=>{const f=document.querySelector('main form');f.email.value='user@t.local';f.password.value=${JSON.stringify(S.P.user)};f.requestSubmit();return true})()`);
  await cdp.waitFor(`typeof ME!=='undefined'&&!!ME&&S.apps.length>0`, 20000);
  await cdp.eval(`openApp(${JSON.stringify(S.appId)});go({sec:'entry',id:${JSON.stringify(S.ord.id)}});true`);
  await cdp.waitFor(`!!document.querySelector('main form input[name=Qty]')`);
  await cdp.eval(`(()=>{const f=document.querySelector('main form');f.Qty.value='7';f.requestSubmit();return true})()`);
  await cdp.waitFor(`/Record added/.test(document.getElementById('toast')?.textContent||'')`, 15000);
  const recs = (await S.admin('GET', `/api/apps/${S.appId}/forms/Orders/records`)).body.records;
  assert.ok(recs.some((r) => r.data.Qty === 7), 'saved on the server');
  assert.equal(await cdp.eval(`innerWidth<600`), true, 'phone layout');
  await screenshot('3-form');
});

test('android: reopening the app goes straight back to AppForge, still signed in', { skip }, async () => {
  await launch(false);
  await cdp.waitFor(`location.origin===${JSON.stringify(base())}&&typeof ME!=='undefined'&&!!ME`, 30000);
  assert.equal(await cdp.eval('ME.email'), 'user@t.local');
});

test('android: when the server can’t be reached, the app shows its own page with a way to change the address', { skip }, async () => {
  const port = srv.port; srv.proc.kill(); await sleep(800);
  await launch(false);
  await cdp.waitFor(`/Can’t reach AppForge/.test(document.body.innerText)`, 30000);
  await screenshot('4-offline');
  await cdp.eval(`[...document.querySelectorAll('button')].find(b=>/Change the address/.test(b.textContent)).click();true`);
  await cdp.waitFor(`!!document.getElementById('url')`);
  assert.equal(await cdp.eval(`document.getElementById('url').value`), `http://10.0.2.2:${port}`, 'the saved address, ready to change');
});
