// Regression tests for the bugs found in the project audit (B2–B8; B1 and the browser half of B2/B7 are
// checked in the browser). Run with: npm test
// Each test run starts its own AppForge server on a random port with a temporary database, so it never
// touches appforge.db.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');

const PORT = 5300 + Math.floor(Math.random() * 600);
const BASE = `http://127.0.0.1:${PORT}`;
const DB = path.join(os.tmpdir(), `appforge-test-${process.pid}-${Date.now()}.db`);
const uid = () => crypto.randomBytes(5).toString('hex');
const pw = () => 'T' + crypto.randomUUID();
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
let server, hookServer, hookPort, hits = [];

function client() {
  let cookie = '';
  return async (method, p, body) => {
    const r = await fetch(BASE + p, { method, headers: { 'Content-Type': 'application/json', ...(cookie ? { cookie } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
    const sc = r.headers.get('set-cookie'); if (sc) cookie = sc.split(';')[0];
    const t = await r.text(); let j = null; try { j = t ? JSON.parse(t) : null; } catch { j = t; }
    return { status: r.status, body: j };
  };
}
const admin = client(), user = client();
let appId, ord, cust, custRec;

before(async () => {
  // A local "webhook receiver" on a loopback address: webhooks must NOT be able to reach it (B8).
  hookServer = http.createServer((req, res) => { hits.push(req.url); res.end('ok'); });
  await new Promise((r) => hookServer.listen(0, '127.0.0.1', r));
  hookPort = hookServer.address().port;
  server = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    env: { ...process.env, PORT: String(PORT), DB, OLLAMA_HOST: 'http://127.0.0.1:9', AI_PROVIDER: 'ollama', SMTP_HOST: '', ALLOW_PRIVATE_WEBHOOKS: '' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  await new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('server did not start')), 10000);
    server.stdout.on('data', (d) => { if (String(d).includes('running')) { clearTimeout(t); resolve(); } });
    server.on('exit', (c) => reject(new Error('server exited ' + c)));
  });
  await admin('POST', '/api/setup', { name: 'Admin', email: 'admin@t.local', password: pw() });
  appId = uid();
  cust = { id: uid(), name: 'Customers', fields: [{ id: uid(), type: 'text', label: 'Name', name: 'Name', required: true }] };
  ord = { id: uid(), name: 'Orders', fields: [
    { id: uid(), type: 'lookup', label: 'Customer', name: 'Customer', lookupForm: cust.id },
    { id: uid(), type: 'number', label: 'Qty', name: 'Qty', required: true },
    { id: uid(), type: 'currency', label: 'Price', name: 'Price' },
    { id: uid(), type: 'formula', label: 'Total', name: 'Total', formula: 'Qty * Price' },
    { id: uid(), type: 'dropdown', label: 'Status', name: 'Status', options: ['New', 'Done'], default: 'New' },
    { id: uid(), type: 'url', label: 'Website', name: 'Website' },
    { id: uid(), type: 'email', label: 'Contact', name: 'Contact' }] };
  custRec = { id: uid(), formId: cust.id, createdAt: Date.now(), data: { Name: 'Asha' } };
  const hook = (host) => ({ type: 'webhook', url: `http://${host}:${hookPort}/hook` });
  const def = { name: 'Test', forms: [cust, ord], reports: [], pages: [], approvals: [], portal: null,
    workflows: [{ id: uid(), name: 'Hooks', formId: ord.id, event: 'delete', cond: null, actions: [hook('127.0.0.1'), hook('localhost'), hook('[::1]'), hook('0.0.0.0')] }] };
  const r = await admin('POST', `/api/apps/${appId}/sync`, { definition: def, upserts: [custRec] });
  assert.equal(r.status, 200);
  const u = await admin('POST', '/api/users', { name: 'Uma', email: 'u@t.local', password: 'Upass-12345', role: 'user', apps: [appId] });
  assert.equal(u.status, 201);
  await user('POST', '/api/login', { email: 'u@t.local', password: 'Upass-12345' });
});

after(async () => {
  server?.kill();
  hookServer?.close();
  await wait(300);
  for (const f of [DB, DB + '-wal', DB + '-shm']) fs.rmSync(f, { force: true });
});

const sync = (c, body) => c('POST', `/api/apps/${appId}/sync`, body);
const newOrder = (data) => ({ id: uid(), formId: ord.id, createdAt: Date.now(), data });

test('B3: sync refuses a new record with an invalid number', async () => {
  const r = await sync(user, { upserts: [newOrder({ Qty: 'lots' })] });
  assert.equal(r.status, 400);
  assert.match(r.body.error, /Qty must be a number/);
});

test('B3: sync refuses a new record missing a mandatory field', async () => {
  const r = await sync(user, { upserts: [newOrder({ Price: 3 })] });
  assert.equal(r.status, 400);
  assert.match(r.body.error, /Qty is mandatory/);
});

test('B3: sync refuses an invalid email', async () => {
  const r = await sync(user, { upserts: [newOrder({ Qty: 1, Contact: 'nope' })] });
  assert.equal(r.status, 400);
});

test('B3: sync stores valid data, drops unknown keys and recomputes formulas on the server', async () => {
  const rec = newOrder({ Qty: 2, Price: 5, Total: 999999, Injected: '<script>', Customer: custRec.id });
  const r = await sync(user, { upserts: [rec] });
  assert.equal(r.status, 200);
  const got = (await user('GET', `/api/apps/${appId}/forms/Orders/records/${rec.id}`)).body;
  assert.equal(got.data.Total, 10);
  assert.equal('Injected' in got.data, false);
});

test('B3: an edit cannot blank out a mandatory field', async () => {
  const rec = newOrder({ Qty: 1 });
  assert.equal((await sync(user, { upserts: [rec] })).status, 200);
  const r = await sync(user, { upserts: [{ ...rec, data: { Qty: '' } }] });
  assert.equal(r.status, 400);
});

test('B4: sync refuses records for a form that does not exist', async () => {
  const r = await sync(user, { upserts: [{ id: uid(), formId: 'no-such-form', createdAt: Date.now(), data: { a: 1 } }] });
  assert.equal(r.status, 400);
  assert.match(r.body.error, /form/i);
});

test('B2: sync reports a record id that belongs to another app instead of silently dropping it', async () => {
  const other = uid();
  const r = await sync(admin, {}); // no-op on the main app
  assert.equal(r.status, 200);
  const r2 = await admin('POST', `/api/apps/${other}/sync`, {
    definition: { name: 'Copy', forms: [cust], reports: [], workflows: [], pages: [], approvals: [], portal: null },
    upserts: [{ ...custRec }],
  });
  assert.equal(r2.status, 409);
  assert.match(r2.body.error, /already used/);
});

test('B5: REST create applies field default values', async () => {
  const r = await user('POST', `/api/apps/${appId}/forms/Orders/records`, { data: { Qty: 1 } });
  assert.equal(r.status, 201);
  assert.equal(r.body.data.Status, 'New');
});

test('B5: a value the caller sends still wins over the default', async () => {
  const r = await user('POST', `/api/apps/${appId}/forms/Orders/records`, { data: { Qty: 1, Status: 'Done' } });
  assert.equal(r.body.data.Status, 'Done');
});

test('B7: URL fields only accept http, https and mailto links', async () => {
  for (const bad of ['javascript:alert(1)', 'JaVaScRiPt:alert(1)', ' javascript:alert(1)', 'data:text/html,<script>1</script>', 'vbscript:x']) {
    const r = await user('POST', `/api/apps/${appId}/forms/Orders/records`, { data: { Qty: 1, Website: bad } });
    assert.equal(r.status, 400, bad);
  }
  const ok = await user('POST', `/api/apps/${appId}/forms/Orders/records`, { data: { Qty: 1, Website: 'https://example.com/a?b=1' } });
  assert.equal(ok.status, 201);
  const viaSync = await sync(user, { upserts: [newOrder({ Qty: 1, Website: 'javascript:alert(1)' })] });
  assert.equal(viaSync.status, 400);
});

test('B8: webhooks cannot reach loopback / private addresses', async () => {
  const rec = (await admin('POST', `/api/apps/${appId}/forms/Orders/records`, { data: { Qty: 1 } })).body;
  hits = [];
  assert.equal((await admin('DELETE', `/api/apps/${appId}/forms/Orders/records/${rec.id}`)).status, 200);
  await wait(1500);
  assert.deepEqual(hits, [], 'a webhook reached a loopback address');
  const runs = (await admin('GET', `/api/apps/${appId}/workflow-runs?limit=20`)).body;
  const blocked = runs.filter((x) => !x.ok && /blocked/.test(x.detail));
  assert.equal(blocked.length, 4, JSON.stringify(runs.map((x) => x.detail)));
});

test('B6: with Ollama down, the generator says so instead of "model not installed"', async () => {
  const r = await admin('POST', '/api/generate', { prompt: 'A small library for books and loans', model: 'qwen2.5:3b' });
  assert.equal(r.status, 503);
  assert.match(r.body.error, /isn.t running/);
});
