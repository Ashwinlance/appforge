// The app's connect screen (www/) in headless Chrome – no emulator needed. Checks the address rules for a release build
// (https:// only) and a test build (http:// allowed), and that a saved address is opened.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { launch, findBrowser, sleep } = require('../../tests/browser');

const skip = findBrowser() ? false : 'no Chrome or Edge installed';
const WWW = path.join(__dirname, '..', 'www');
let srv, B, P, cfg = { defaultUrl: '', allowHttp: false };
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' };
before(async () => {
  if (skip) return;
  // serves www/, with config.js chosen by the test; /health answers like AppForge
  srv = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x');
    if (u.pathname === '/health') { res.setHeader('Content-Type', 'application/json'); res.setHeader('Access-Control-Allow-Origin', '*'); return res.end('{"status":"ok","checks":{"database":"ok"}}'); }
    if (u.pathname === '/config.js') { res.setHeader('Content-Type', 'text/javascript'); return res.end(`window.AF_CONFIG=${JSON.stringify(cfg)};`); }
    const f = path.join(WWW, u.pathname === '/' ? 'index.html' : path.normalize(u.pathname).replace(/^[\\/]+/, ''));
    if (!f.startsWith(WWW) || !fs.existsSync(f)) { res.statusCode = 404; return res.end(); }
    res.setHeader('Content-Type', TYPES[path.extname(f)] || 'application/octet-stream'); res.end(fs.readFileSync(f));
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  B = await launch(); P = B.page; await P.viewport(390, 800, true);
});
after(async () => { await B?.close(); srv?.close(); });
const base = () => `http://127.0.0.1:${srv.address().port}`;
const open = async (c) => { cfg = c; await P.goto(base() + '/index.html'); await P.eval('localStorage.clear()'); await P.goto(base() + '/index.html'); await P.waitFor(`!!document.getElementById('url')`); };
const norm = (u) => P.eval(`(()=>{try{return __afTest.normalize(${JSON.stringify(u)})}catch(e){return 'ERR '+e.message}})()`);

test('release build: only https:// addresses; bad ones are explained', { skip }, async () => {
  await open({ defaultUrl: '', allowHttp: false });
  assert.equal(await norm('apps.example.com'), 'https://apps.example.com', 'https:// is added');
  assert.equal(await norm('https://apps.example.com/some/page?x=1'), 'https://apps.example.com', 'only the site');
  assert.match(await norm('http://apps.example.com'), /^ERR Use an https:\/\/ address – the connection must be encrypted/);
  assert.match(await norm(''), /^ERR Enter your AppForge address/);
  assert.match(await norm('https://bob:secret@apps.example.com'), /^ERR Don’t put a user name or password/);
  assert.match(await norm('javascript:alert(1)'), /^ERR/);
  assert.match(await norm('file:///etc/passwd'), /^ERR Use an https:\/\/ address/);
  // the form shows the message and stays put
  await P.eval(`(()=>{document.getElementById('url').value='http://apps.example.com';document.getElementById('f').requestSubmit()})()`); await sleep(200);
  assert.match(await P.eval(`document.getElementById('err').textContent`), /must be encrypted/);
  assert.equal(await P.eval('location.pathname'), '/index.html');
});

test('test build: http:// is allowed; connecting checks /health, remembers and opens the address', { skip }, async () => {
  await open({ defaultUrl: '', allowHttp: true });
  assert.equal(await norm('http://10.0.2.2:3000'), 'http://10.0.2.2:3000');
  await P.eval(`(()=>{document.getElementById('url').value=${JSON.stringify(base())};document.getElementById('f').requestSubmit()})()`);
  await P.waitFor(`location.pathname==='/'`, 5000);   // navigated to <server>/
  assert.equal(await P.eval(`localStorage.getItem('appforge.server')`), base());
  // next start: "Opening…", then straight to the saved address; "Use a different address" stops it
  await P.goto(base() + '/index.html'); await P.waitFor(`/Opening AppForge/.test(document.body.innerText)`);
  await P.eval(`document.getElementById('chg').click()`); await sleep(1000);
  assert.equal(await P.eval(`document.getElementById('url').value`), base(), 'the form, with the saved address to change');
  assert.equal(await P.eval('location.pathname'), '/index.html');
});

test('a preset address is offered on the connect screen', { skip }, async () => {
  await open({ defaultUrl: 'https://apps.example.com', allowHttp: false });
  assert.equal(await P.eval(`document.getElementById('url').value`), 'https://apps.example.com');
  assert.deepEqual(P.errors, []);
});
