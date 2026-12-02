// Automatic sign-in on this computer (AUTO_LOGIN, lib/config.js): opening AppForge here lands in the app as the local
// admin, with no sign-in page – but only for requests from this machine to localhost/127.0.0.1, only in a local,
// non-production setup, and never for portal accounts or accounts with two-step sign-in.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const http = require('node:http');
const { startServer, seed, client } = require('./helpers');
const { launch, findBrowser, sleep } = require('./browser');

// A request with a chosen Host header (fetch can't set it): what a page using DNS rebinding, or the Android
// emulator (10.0.2.2), would send – it still arrives from 127.0.0.1.
const rawGet = (srv, p, host) => new Promise((ok, fail) => {
  http.get({ host: '127.0.0.1', port: srv.port, path: p, headers: { Host: host } }, (r) => { let b = ''; r.on('data', (d) => (b += d)); r.on('end', () => ok({ status: r.statusCode, body: b })); }).on('error', fail);
});
let srv, S, anon;
before(async () => {
  srv = await startServer({ AUTO_LOGIN: '' });   // the default for a local setup: on
  anon = client(srv.base);
  const first = await anon('GET', '/api/me');
  assert.equal(first.status, 401, 'a brand-new AppForge still asks for the first admin account');
  assert.equal(first.body.needsSetup, true);
  S = await seed(srv);
});
after(async () => { await srv.stop(); });

test('no session: this computer is signed in as the admin, and everything that needs a person works', async () => {
  const me = await anon('GET', '/api/me');
  assert.equal(me.status, 200); assert.equal(me.body.email, 'admin@t.local'); assert.equal(me.body.role, 'admin'); assert.equal(me.body.autoLogin, true);
  // app data, approvals, audit log, settings, users, API keys – all as the admin
  const rec = await anon('POST', `/api/apps/${S.appId}/forms/Orders/records`, { data: { Qty: 4 } });
  assert.equal(rec.status, 201);
  assert.equal((await anon('GET', '/api/approvals')).status, 200);
  assert.equal((await anon('GET', '/api/users')).status, 200);
  assert.equal((await anon('GET', '/api/admin/system')).status, 200);
  const hist = (await anon('GET', `/api/apps/${S.appId}/records/${rec.body.id}/history`)).body;
  assert.equal(hist[0].by, 'Admin', 'record history names the admin');
  const key = (await anon('POST', '/api/me/apikey')).body.apiKey;
  const k = client(srv.base); k.setKey(key);
  assert.equal((await k('GET', '/api/me')).body.email, 'admin@t.local');
  // signing out changes nothing here (there is no sign-in wall to go back to)
  await anon('POST', '/api/logout');
  assert.equal((await anon('GET', '/api/me')).status, 200);
});

test('a real session still wins: someone who signed in stays themselves', async () => {
  const me = (await S.user('GET', '/api/me')).body;
  assert.equal(me.email, 'user@t.local'); assert.equal(me.autoLogin, undefined);
  assert.equal((await S.user('GET', '/api/users')).status, 403, 'and keeps their own permissions');
  // a wrong API key is refused – it doesn't fall back to the admin
  const bad = client(srv.base); bad.setKey('af_' + 'x'.repeat(40));
  assert.equal((await bad('GET', '/api/me')).status, 401);
});

test('only for this computer by name: another host name (DNS rebinding, the Android emulator) must sign in', async () => {
  for (const host of [`evil.example:${srv.port}`, `10.0.2.2:${srv.port}`, `192.168.1.20:${srv.port}`, 'localhost.evil.example'])
    assert.equal((await rawGet(srv, '/api/me', host)).status, 401, host);
  for (const host of [`localhost:${srv.port}`, `127.0.0.1:${srv.port}`])
    assert.equal((await rawGet(srv, '/api/me', host)).status, 200, host);
});

test('the System page says it is on', async () => {
  const w = (await anon('GET', '/api/admin/system')).body.warnings;
  assert.ok(w.some((x) => /Automatic sign-in is on: anyone using this computer opens AppForge as the admin/.test(x)), JSON.stringify(w));
});

test('not for an admin with two-step sign-in: they get the sign-in page again', async () => {
  const b32dec = (s) => { const A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'; let bits = ''; for (const c of s) bits += A.indexOf(c).toString(2).padStart(5, '0'); return Buffer.from(bits.match(/.{8}/g).map((x) => parseInt(x, 2))); };
  const totp = (secret) => { const c = Buffer.alloc(8); c.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30000))); const h = crypto.createHmac('sha1', b32dec(secret)).update(c).digest(), o = h[19] & 15; return String((h.readUInt32BE(o) & 0x7fffffff) % 1e6).padStart(6, '0'); };
  const { secret } = (await S.admin('POST', '/api/me/2fa/setup')).body;
  assert.equal((await S.admin('POST', '/api/me/2fa/enable', { code: totp(secret) })).status, 200);
  assert.equal((await client(srv.base)('GET', '/api/me')).status, 401);
});

test('off when asked (AUTO_LOGIN=false), in production, and behind a proxy; AUTO_LOGIN=<email> picks the account', async () => {
  for (const env of [{ AUTO_LOGIN: 'false' }, { AUTO_LOGIN: 'true', NODE_ENV: 'production' }, { AUTO_LOGIN: 'true', TRUST_PROXY: 'true' }]) {
    const s = await startServer(env);
    try { await seed(s); assert.equal((await client(s.base)('GET', '/api/me')).status, 401, JSON.stringify(env)); }
    finally { await s.stop(); }
  }
  const s = await startServer({ AUTO_LOGIN: 'dev@t.local' });
  try {
    await seed(s);
    const me = (await client(s.base)('GET', '/api/me')).body;
    assert.equal(me.email, 'dev@t.local'); assert.equal(me.role, 'developer');
  } finally { await s.stop(); }
});

const skip = findBrowser() ? false : 'no Chrome or Edge installed';
test('in the browser: AppForge opens straight into "Your apps" – no sign-in page, no Sign out', { skip }, async () => {
  const s = await startServer({ AUTO_LOGIN: '' }); const T = await seed(s);
  const B = await launch(), P = B.page;
  try {
    await P.viewport(1280, 900, false);
    await P.goto(s.base.replace('127.0.0.1', 'localhost') + '/');   // as the desktop shortcut opens it
    await P.eval(`localStorage.setItem('appforge.lang','en')`); await P.goto(s.base + '/');
    await P.waitFor(`typeof ME!=='undefined'&&!!ME&&S.apps.length>0`);
    assert.equal(await P.eval(`!!document.querySelector('main input[name=password]')`), false, 'no sign-in form');
    assert.match(await P.eval(`document.querySelector('main').innerText`), /Your apps/);
    const side = await P.eval(`document.getElementById('side').innerText`);
    assert.match(side, /Admin · admin/i); assert.match(side, /Signed in automatically on this computer/); assert.ok(!/Sign out/.test(side));
    // the whole app works: open an app, add a record through the form
    await P.eval(`openApp(${JSON.stringify(T.appId)});go({sec:'entry',id:${JSON.stringify(T.ord.id)}})`); await sleep(300);
    await P.eval(`(()=>{const f=document.querySelector('main form');f.Qty.value='9';f.requestSubmit()})()`);
    await P.waitFor(`/Record added/.test(document.getElementById('toast')?.textContent||'')`);
    await P.goto(s.base + '/'); await P.waitFor(`typeof ME!=='undefined'&&!!ME`);
    assert.equal(await P.eval(`!!document.querySelector('main input[name=password]')`), false, 'still no sign-in after a reload');
    assert.deepEqual(P.errors, []);
  } finally { await B.close(); await s.stop(); }
});
