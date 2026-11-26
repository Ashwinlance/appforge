// Security probes against a running server (SECURITY_AUDIT.md): every endpoint group without a session and with too
// little privilege, cross-app access, cross-site requests, SQL injection, path traversal, stored XSS in a real browser,
// brute force, sessions, API keys, response headers and information leaks.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { startServer, seed, client, uid, pw } = require('./helpers');
const { launch, findBrowser, sleep } = require('./browser');

let srv, S, other, anon, portal, rec;
before(async () => {
  srv = await startServer(); S = await seed(srv); anon = client(srv.base);
  rec = (await S.admin('POST', `/api/apps/${S.appId}/forms/Orders/records`, { data: { Qty: 2 } })).body;
  // a second app the regular user has no access to
  other = uid();
  const f = { id: uid(), name: 'Secrets', fields: [{ id: uid(), type: 'text', label: 'Note', name: 'Note' }] };
  await S.admin('POST', `/api/apps/${other}/sync`, { definition: { name: 'HR', forms: [f], reports: [], workflows: [], pages: [], approvals: [], portal: null }, upserts: [{ id: 'hr1', formId: f.id, createdAt: Date.now(), data: { Note: 'salary list' } }] });
  const P = pw(); await S.admin('POST', '/api/users', { name: 'Pat', email: 'pat@t.local', password: P, role: 'portal', apps: [S.appId] });
  portal = client(srv.base); await portal('POST', '/api/login', { email: 'pat@t.local', password: P });
});
after(async () => { await srv.stop(); });

const A = () => S.appId, O = () => S.ord.id;
// [method, path, body] for every group of endpoints that needs a signed-in person
const PROTECTED = () => [
  ['GET', '/api/me'], ['GET', '/api/apps'], ['GET', `/api/apps/${A()}`], ['POST', `/api/apps/${A()}/sync`, { definition: { name: 'x', forms: [] } }],
  ['GET', `/api/apps/${A()}/forms/Orders/records`], ['GET', `/api/apps/${A()}/forms/Orders/records/${rec.id}`], ['POST', `/api/apps/${A()}/forms/Orders/records`, { data: { Qty: 1 } }],
  ['DELETE', `/api/apps/${A()}/forms/Orders/records/${rec.id}`], ['POST', `/api/apps/${A()}/forms/Orders/query`, {}], ['GET', `/api/apps/${A()}/records/${rec.id}/history`],
  ['GET', `/api/apps/${A()}/workflow-runs`], ['GET', `/api/apps/${A()}/schedules`], ['POST', `/api/apps/${A()}/assistant`, { messages: [{ role: 'user', content: 'hi' }] }],
  ['POST', `/api/apps/${A()}/tests/run`, {}], ['GET', `/api/apps/${A()}/payments`], ['GET', `/api/apps/${A()}/publishing`], ['GET', `/api/apps/${A()}/connections`],
  ['GET', `/api/apps/${A()}/hooks`], ['GET', '/api/users'], ['POST', '/api/users', { name: 'X', email: 'x@t.local', password: 'xxxxxxxx1', role: 'admin' }],
  ['GET', '/api/admin/audit'], ['GET', '/api/admin/system'], ['GET', '/api/admin/logs'], ['GET', '/api/admin/backups'], ['POST', '/api/admin/backups', {}], ['GET', '/api/admin/sms'],
  ['GET', '/api/email'], ['GET', '/api/approvals'], ['GET', '/api/people'], ['GET', '/api/notifications'], ['POST', '/api/generate', { prompt: 'a contacts app please' }],
  ['GET', '/api/generate/models'], ['POST', '/api/me/apikey', {}], ['GET', '/api/me/security'], ['POST', '/api/me/password', { current: 'a', password: 'bbbbbbbbb' }],
  ['GET', '/api/payments/status'], ['POST', '/api/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/list' }],
];
const ok2xx = (s) => s >= 200 && s < 300;

test('without a session, every protected endpoint refuses (and never returns data)', async () => {
  for (const [m, p, b] of PROTECTED()) {
    const r = await anon(m, p, b);
    assert.ok(!ok2xx(r.status) && r.status !== 500, `${m} ${p} → ${r.status}`);
    assert.ok(!JSON.stringify(r.body || '').includes('salary list'));
  }
  // the record is untouched
  assert.equal((await S.admin('GET', `/api/apps/${A()}/forms/Orders/records/${rec.id}`)).body.data.Qty, 2);
});

test('too little privilege: users and portal accounts can’t reach builder, admin or other apps’ data', async () => {
  const adminOnly = [['GET', '/api/users'], ['POST', '/api/users', { name: 'X', email: 'y@t.local', password: 'xxxxxxxx1', role: 'admin' }], ['GET', '/api/admin/audit'], ['GET', '/api/admin/system'],
    ['GET', '/api/admin/backups'], ['POST', '/api/admin/backups', {}], ['GET', '/api/email'], ['GET', '/api/admin/sms'],
    ['POST', `/api/apps/${A()}/sync`, { definition: { name: 'x', forms: [] } }], ['POST', `/api/apps/${A()}/tests/run`, {}], ['GET', `/api/apps/${A()}/connections`], ['GET', '/api/payments/status'], ['POST', '/api/generate', { prompt: 'a contacts app please' }]];
  for (const [m, p, b] of adminOnly) assert.equal((await S.user(m, p, b)).status, 403, `user: ${m} ${p}`);
  // another app: nothing about it, for a user and a portal account
  for (const c of [S.user, portal]) {
    for (const [m, p] of [['GET', `/api/apps/${other}`], ['GET', `/api/apps/${other}/forms/Secrets/records`], ['GET', `/api/apps/${other}/forms/Secrets/records/hr1`], ['POST', `/api/apps/${other}/forms/Secrets/query`]]) {
      const r = await c(m, p, m === 'POST' ? {} : undefined);
      assert.ok([403, 404].includes(r.status), `${m} ${p} → ${r.status}`); assert.ok(!JSON.stringify(r.body).includes('salary'));
    }
    assert.ok(!JSON.stringify((await c('GET', '/api/apps')).body).includes('HR'));
  }
  // a portal account can't use the main app API even for its own app
  assert.equal((await portal('GET', `/api/apps/${A()}/forms/Orders/records`)).status, 403);
  // a user can't make themselves admin
  const me = (await S.user('GET', '/api/me')).body;
  assert.ok([403, 404].includes((await S.user('PATCH', `/api/users/${me.id}`, { role: 'admin' })).status));
  assert.equal((await S.user('GET', '/api/me')).body.role, 'user');
});

test('cross-site requests and non-JSON bodies are refused', async () => {
  const cookie = await (async () => { const c = client(srv.base); await c('POST', '/api/login', { email: 'admin@t.local', password: S.P.admin }); return c.cookie(); })();
  const evil = await fetch(`${srv.base}/api/apps/${A()}/forms/Orders/records`, { method: 'POST', headers: { cookie, Origin: 'https://evil.example', 'Content-Type': 'application/json' }, body: JSON.stringify({ data: { Qty: 666 } }) });
  assert.equal(evil.status, 403);
  const form = await fetch(`${srv.base}/api/apps/${A()}/forms/Orders/records`, { method: 'POST', headers: { cookie, 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'data=1' });
  assert.equal(form.status, 415, 'an HTML form post (no preflight) can’t write');
  const recs = (await S.admin('GET', `/api/apps/${A()}/forms/Orders/records`)).body.records;
  assert.ok(!recs.some((r) => r.data.Qty === 666));
});

test('SQL injection attempts in filters, sorting, search and ids change nothing and leak nothing', async () => {
  const before = (await S.admin('GET', `/api/apps/${A()}/forms/Orders/records`)).body.records.length;
  const evil = [`'; DROP TABLE records; --`, `" OR 1=1 --`, `1) UNION SELECT data FROM records --`, `$."Qty") OR 1=1 --`];
  for (const x of evil) {
    for (const body of [{ filters: { match: 'all', rules: [{ field: x, op: '=', value: x }] } }, { filters: { match: 'all', rules: [{ field: 'Qty', op: '=', value: x }] } },
      { sort: { field: x, dir: 1 } }, { search: x }, { group: { field: x, agg: 'count' } }]) {
      const r = await S.user('POST', `/api/apps/${A()}/forms/Orders/query`, body);
      assert.notEqual(r.status, 500, JSON.stringify(body)); assert.ok(!JSON.stringify(r.body).includes('salary'), 'no rows from another app');
    }
    assert.ok([400, 404].includes((await S.user('GET', `/api/apps/${A()}/forms/Orders/records/${encodeURIComponent(x)}`)).status));
  }
  assert.equal((await S.admin('GET', `/api/apps/${A()}/forms/Orders/records`)).body.records.length, before, 'nothing deleted or added');
  assert.equal((await S.admin('GET', `/api/apps/${other}/forms/Secrets/records/hr1`)).status, 200, 'other tables intact');
});

test('path traversal can’t read server files or the database', async () => {
  for (const p of ['/static/../server.js', '/static/..%2fserver.js', '/static/%2e%2e/%2e%2e/test.db', '/static/..%5cserver.js', '/static/vendor/../../server.js', '/api/files/..%2f..%2fserver.js', '/portal/..%2f..%2fserver.js']) {
    const r = await fetch(srv.base + p);
    const t = await r.text();
    assert.ok(!/require\(|module\.exports|SQLite format/.test(t), `${p} → ${r.status}`);
  }
});

test('brute force: sign-in locks after 10 failures; resets don’t reveal which emails exist', async () => {
  const c = client(srv.base);
  for (let i = 0; i < 10; i++) assert.equal((await c('POST', '/api/login', { email: 'dev@t.local', password: 'wrong' + i })).status, 401);
  assert.equal((await c('POST', '/api/login', { email: 'dev@t.local', password: S.P.dev })).status, 429, 'locked even with the right password');
  const known = await client(srv.base)('POST', '/api/forgot', { email: 'user@t.local' });
  const unknown = await client(srv.base)('POST', '/api/forgot', { email: 'nobody@t.local' });
  assert.equal(known.status, unknown.status); assert.deepEqual(known.body, unknown.body);
  assert.equal((await client(srv.base)('POST', '/api/setup', { name: 'Eve', email: 'eve@t.local', password: 'eve-password-1' })).status, 409, 'no second setup');
  assert.equal((await S.admin('POST', '/api/users', { name: 'Weak', email: 'weak@t.local', password: 'short', role: 'user' })).status, 400, 'short passwords refused');
});

test('sessions: HttpOnly + SameSite=Strict cookie; sign-out ends the session on the server; passwords are hashed', async () => {
  const r = await fetch(`${srv.base}/api/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: 'user@t.local', password: S.P.user }) });
  const sc = r.headers.get('set-cookie');
  assert.match(sc, /af_session=[a-f0-9]{40,}/); assert.match(sc, /HttpOnly/); assert.match(sc, /SameSite=Strict/); assert.match(sc, /Max-Age=\d+/);
  const cookie = sc.split(';')[0];
  assert.equal((await fetch(`${srv.base}/api/me`, { headers: { cookie } })).status, 200);
  await fetch(`${srv.base}/api/logout`, { method: 'POST', headers: { cookie, 'Content-Type': 'application/json' }, body: '{}' });
  assert.equal((await fetch(`${srv.base}/api/me`, { headers: { cookie } })).status, 401, 'the old cookie no longer works');
  // stored passwords: scrypt with a salt, never the password
  const db = new DatabaseSync(path.join(srv.dir, 'test.db'), { readOnly: true });
  const rows = db.prepare('SELECT password FROM users WHERE password IS NOT NULL').all(); db.close();
  assert.ok(rows.length >= 3);
  for (const x of rows) { assert.match(x.password, /^[0-9a-f]{32}:[0-9a-f]{128}$/); for (const p of Object.values(S.P)) assert.ok(!x.password.includes(p)); }
  const data = fs.readFileSync(path.join(srv.dir, 'test.db')).toString('latin1');
  for (const p of Object.values(S.P)) assert.ok(!data.includes(p), 'no plain password anywhere in the database file');
});

test('API keys: only app data, and revoking works', async () => {
  const key = (await S.user('POST', '/api/me/apikey')).body.apiKey;
  const k = client(srv.base); k.setKey(key);
  assert.equal((await k('GET', `/api/apps/${A()}/forms/Orders/records`)).status, 200);
  assert.equal((await k('POST', '/api/me/password', { current: S.P.user, password: 'new-password-123' })).status, 403, 'a key can’t change the password');
  assert.equal((await k('GET', '/api/notifications')).status, 403);
  await S.user('DELETE', '/api/me/apikey');
  assert.equal((await k('GET', `/api/apps/${A()}/forms/Orders/records`)).status, 401);
  const bad = client(srv.base); bad.setKey('af_' + 'x'.repeat(40));
  assert.equal((await bad('GET', '/api/apps')).status, 401);
});

test('response headers and error bodies', async () => {
  const page = await fetch(srv.base + '/');
  const csp = page.headers.get('content-security-policy');
  assert.match(csp, /default-src 'self'/); assert.match(csp, /object-src 'none'|object-src/); assert.match(csp, /frame-ancestors 'none'|frame-ancestors/);
  for (const r of [page, await fetch(srv.base + '/api/me')]) {
    assert.equal(r.headers.get('x-content-type-options'), 'nosniff'); assert.equal(r.headers.get('x-frame-options'), 'DENY'); assert.equal(r.headers.get('referrer-policy'), 'same-origin');
    assert.equal(r.headers.get('x-powered-by'), null);
  }
  const nf = await S.admin('GET', '/api/apps/nope/forms/x/records/y');
  assert.ok(!/\bat \w+ \(|node:internal|\\source\\|\/source\//.test(JSON.stringify(nf.body)), 'no stack traces or paths in errors');
  const bad = await fetch(srv.base + '/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{not json' });
  assert.equal(bad.status, 400); assert.ok(!/SyntaxError|at JSON/.test(await bad.text()));
});

const skip = findBrowser() ? false : 'no Chrome or Edge installed';
test('stored XSS: hostile values in records and names are shown as text, never run', { skip }, async () => {
  const payloads = ['<img src=x onerror="window.__xss=1">', '"><svg onload="window.__xss=2">', "javascript:window.__xss=3", '<script>window.__xss=4</script>', '{{constructor.constructor("window.__xss=5")()}}'];
  for (const p of payloads) await S.admin('POST', `/api/apps/${A()}/forms/Customers/records`, { data: { Name: p, Email: 'a@b.co' } });
  await S.admin('POST', `/api/apps/${A()}/forms/Orders/records`, { data: { Qty: 1, Customer: (await S.admin('GET', `/api/apps/${A()}/forms/Customers/records`)).body.records.find((r) => r.data.Name === payloads[0]).id } });
  const B = await launch(), P = B.page;
  try {
    await P.viewport(1280, 900, false); await P.goto(srv.base + '/');
    await P.eval(`localStorage.setItem('appforge.lang','en');fetch('/api/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email:'admin@t.local',password:${JSON.stringify(S.P.admin)}})})`);
    await P.goto(srv.base + '/'); await P.waitFor('typeof ME!=="undefined"&&!!ME&&S.apps.length>0');
    for (const js of [`openApp(${JSON.stringify(A())});go({sec:'report',id:app().reports[0].id})`, `go({sec:'entry',id:${JSON.stringify(O())}})`, `recordModal(${JSON.stringify(O())},app().records[${JSON.stringify(O())}].at(-1).id)`]) {
      await P.eval(js); await sleep(500);
    }
    assert.equal(await P.eval('window.__xss'), undefined, 'no payload ran');
    assert.equal(await P.eval(`document.querySelectorAll('img[src="x"], svg[onload]').length`), 0);
    assert.match(await P.eval(`document.body.innerText`), /<img src=x onerror=/, 'shown as text');
  } finally { await B.close(); }
});

test('API keys can’t reach admin pages or account security, even an admin’s key', async () => {
  const key = (await S.admin('POST', '/api/me/apikey')).body.apiKey;
  const k = client(srv.base); k.setKey(key);
  for (const [m, p, b] of [['GET', '/api/admin/backups'], ['POST', '/api/admin/backups', {}], ['GET', '/api/admin/audit'], ['GET', '/api/admin/system'], ['GET', '/api/users'],
    ['POST', '/api/me/2fa/setup', {}], ['GET', '/api/me/security'], ['POST', '/api/me/apikey', {}], ['GET', '/api/payments/status'], ['GET', '/api/notifications'], ['POST', '/api/generate', { prompt: 'a contacts app please' }]])
    assert.equal((await k(m, p, b)).status, 403, `${m} ${p}`);
  assert.equal((await k('GET', '/api/me')).status, 200, 'who am I – allowed');
  assert.equal((await k('GET', `/api/apps/${A()}/forms/Orders/records`)).status, 200, 'app data – allowed');
  assert.equal((await k('POST', '/api/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/list' })).status, 200, 'MCP – allowed');
});
