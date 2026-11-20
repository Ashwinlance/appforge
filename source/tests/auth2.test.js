// Feature #37 – two-factor codes (TOTP), recovery codes, admin reset, and single sign-on with OpenID Connect
// against a mock identity provider. (Passkeys are tested in a real browser: tests/securityui.test.js.)
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const crypto = require('node:crypto');
const { startServer, seed, pw } = require('./helpers');

// ---- TOTP, written independently of the server's code ----
const b32dec = (s) => { const A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'; let bits = ''; for (const c of s) bits += A.indexOf(c).toString(2).padStart(5, '0'); return Buffer.from(bits.match(/.{8}/g).map((b) => parseInt(b, 2))); };
const totp = (secret, step = Math.floor(Date.now() / 30000)) => { const c = Buffer.alloc(8); c.writeBigUInt64BE(BigInt(step)); const h = crypto.createHmac('sha1', b32dec(secret)).update(c).digest(), o = h[19] & 15; return String((h.readUInt32BE(o) & 0x7fffffff) % 1e6).padStart(6, '0'); };

// ---- a mock OpenID Connect provider ----
const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const evil = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey;
let base, next = {};
const sign = (claims, key = privateKey, kid = 'k1') => { const h = Buffer.from(JSON.stringify({ alg: 'RS256', kid, typ: 'JWT' })).toString('base64url'), p = Buffer.from(JSON.stringify(claims)).toString('base64url'); return `${h}.${p}.${crypto.sign('RSA-SHA256', Buffer.from(`${h}.${p}`), key).toString('base64url')}`; };
const idp = http.createServer((req, res) => {
  let body = ''; req.on('data', (d) => (body += d)); req.on('end', () => {
    const json = (o, code = 200) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)); };
    if (req.url === '/.well-known/openid-configuration') return json({ issuer: base, authorization_endpoint: base + '/authorize', token_endpoint: base + '/token', jwks_uri: base + '/jwks' });
    if (req.url === '/jwks') return json({ keys: [{ ...publicKey.export({ format: 'jwk' }), kid: 'k1', alg: 'RS256', use: 'sig' }] });
    if (req.url === '/token') { const p = Object.fromEntries(new URLSearchParams(body)); next.tokenRequest = p; return json({ access_token: 'x', id_token: next.idToken(p) }); }
    json({}, 404);
  });
});
let srv, auto, S, A;
before(async () => {
  await new Promise((r) => idp.listen(0, '127.0.0.1', r)); base = `http://127.0.0.1:${idp.address().port}`;
  const sso = { ALLOW_PRIVATE_WEBHOOKS: 'true', OIDC_ISSUER: base, OIDC_CLIENT_ID: 'appforge', OIDC_CLIENT_SECRET: 'shh', OIDC_NAME: 'Company login' };
  srv = await startServer(sso); S = await seed(srv);
  auto = await startServer({ ...sso, OIDC_AUTO_CREATE: 'true', OIDC_ALLOWED_DOMAINS: 'corp.test' }); A = await seed(auto);
});
after(async () => { idp.close(); await srv.stop(); await auto.stop(); });
const login = (c, email, password) => c('POST', '/api/login', { email, password });

let secret, recovery;
test('#37 turning on two-factor sign-in: QR code, a code to confirm, recovery codes', async () => {
  const s = (await S.user('POST', '/api/me/2fa/setup')).body;
  assert.match(s.secret, /^[A-Z2-7]{32}$/); assert.match(s.uri, /^otpauth:\/\/totp\/AppForge%3Auser%40t\.local\?secret=/); assert.match(s.qr, /^data:image\/svg\+xml;base64,/);
  secret = s.secret;
  assert.equal((await S.user('POST', '/api/me/2fa/enable', { code: '000000' })).status, 400);
  const e = await S.user('POST', '/api/me/2fa/enable', { code: totp(secret) });
  assert.equal(e.status, 200); recovery = e.body.recoveryCodes;
  assert.equal(recovery.length, 10); assert.match(recovery[0], /^[0-9a-f]{5}-[0-9a-f]{5}$/);
  assert.equal((await S.user('GET', '/api/me')).body.twoFactor, true);
  assert.equal((await S.user('GET', '/api/me/security')).body.recoveryLeft, 10);
});

test('#37 signing in then needs a code; codes can’t be reused; recovery codes work once', async () => {
  const c = srv.client();
  const r1 = await login(c, 'user@t.local', S.P.user);
  assert.equal(r1.status, 200); assert.equal(r1.body.needs2fa, true); assert.ok(r1.body.ticket);
  assert.equal((await c('GET', '/api/me')).status, 401, 'no session after the password alone');
  assert.equal((await c('POST', '/api/login/2fa', { ticket: r1.body.ticket, code: '123456' })).status, 401);
  // (the code used to turn 2FA on was for this step, so take the next one)
  const step = Math.floor(Date.now() / 30000) + 1;
  const ok = await c('POST', '/api/login/2fa', { ticket: r1.body.ticket, code: totp(secret, step) });
  assert.equal(ok.status, 200); assert.equal(ok.body.email, 'user@t.local');
  assert.equal((await c('GET', '/api/me')).status, 200);
  const c2 = srv.client(), r2 = await login(c2, 'user@t.local', S.P.user);
  assert.equal((await c2('POST', '/api/login/2fa', { ticket: r2.body.ticket, code: totp(secret, step) })).status, 401, 'the same code can’t be used twice');
  assert.equal((await c2('POST', '/api/login/2fa', { ticket: r2.body.ticket, code: recovery[0] })).status, 200);
  const c3 = srv.client(), r3 = await login(c3, 'user@t.local', S.P.user);
  assert.equal((await c3('POST', '/api/login/2fa', { ticket: r3.body.ticket, code: recovery[0] })).status, 401, 'a recovery code works once');
  // five wrong codes end the attempt
  for (let i = 0; i < 5; i++) await c3('POST', '/api/login/2fa', { ticket: r3.body.ticket, code: '000000' });
  assert.match((await c3('POST', '/api/login/2fa', { ticket: r3.body.ticket, code: recovery[1] })).body.error, /expired/);
  const audit = (await S.admin('GET', '/api/admin/audit?action=auth.login')).body.entries.map((e) => e.details?.via);
  assert.ok(audit.includes('password + authenticator code') && audit.includes('password + recovery code'));
});

test('#37 turning it off needs the password; an admin can reset it for someone who lost their phone', async () => {
  assert.equal((await S.user('POST', '/api/me/2fa/disable', { password: 'wrong' })).status, 401);
  assert.equal((await S.user('DELETE', `/api/users/${S.userU.id}/2fa`)).status, 403);
  assert.equal((await S.admin('DELETE', `/api/users/${S.userU.id}/2fa`)).status, 204);
  const c = srv.client(), r = await login(c, 'user@t.local', S.P.user);
  assert.equal(r.body.needs2fa, undefined); assert.equal(r.body.email, 'user@t.local');
  assert.equal((await S.admin('GET', '/api/admin/audit?action=auth.2fa_reset')).body.entries.length, 1);
});

// --- single sign-on ---
async function sso(client, claims, opts = {}) {
  const start = await client('GET', '/api/sso/start');
  assert.equal(start.status, 302);
  const u = new URL(start.headers.get('location'));
  next.idToken = (p) => sign({ iss: base, aud: 'appforge', exp: Math.floor(Date.now() / 1000) + 300, iat: Math.floor(Date.now() / 1000), nonce: u.searchParams.get('nonce'), email_verified: true, ...claims }, opts.key, opts.kid);
  const cb = await client('GET', `/api/sso/callback?code=abc&state=${opts.state || u.searchParams.get('state')}`);
  return { start: u, cb, error: new URL(cb.headers.get('location'), 'http://x').searchParams.get('sso_error') };
}

test('#37 single sign-on: provider shown on the sign-in page; existing accounts are matched by verified email', async () => {
  assert.deepEqual((await srv.client()('GET', '/api/sso/info')).body, { enabled: true, name: 'Company login' });
  const c = srv.client(), r = await sso(c, { email: 'DEV@t.local', name: 'Dev' });
  assert.equal(r.start.origin + r.start.pathname, base + '/authorize');
  assert.equal(r.start.searchParams.get('code_challenge_method'), 'S256'); assert.equal(r.start.searchParams.get('scope'), 'openid email profile');
  assert.equal(r.error, null); assert.equal(r.cb.headers.get('location'), '/');
  assert.equal((await c('GET', '/api/me')).body.email, 'dev@t.local');
  assert.equal(next.tokenRequest.client_secret, 'shh');
  assert.equal(crypto.createHash('sha256').update(next.tokenRequest.code_verifier).digest('base64url'), r.start.searchParams.get('code_challenge'), 'PKCE');
});

test('#37 single sign-on refuses forged, expired, mismatched and unverified tokens', async () => {
  const cases = [
    [{ email: 'dev@t.local' }, { key: evil }, /signature/],
    [{ email: 'dev@t.local', aud: 'someone-else' }, {}, /another application/],
    [{ email: 'dev@t.local', exp: Math.floor(Date.now() / 1000) - 3600 }, {}, /expired/],
    [{ email: 'dev@t.local', nonce: 'replayed' }, {}, /nonce/],
    [{ email: 'dev@t.local', email_verified: false }, {}, /verified email/],
    [{ email: 'stranger@t.local' }, {}, /no AppForge account/],
    [{ email: 'dev@t.local' }, { state: 'made-up' }, /expired/],
  ];
  for (const [claims, opts, re] of cases) {
    const c = srv.client(), r = await sso(c, claims, opts);
    assert.match(r.error || '', re, JSON.stringify(claims));
    assert.equal((await c('GET', '/api/me')).status, 401);
  }
});

test('#37 single sign-on can create accounts, limited to allowed email domains', async () => {
  const c = auto.client(), r = await sso(c, { email: 'new.person@corp.test', name: 'New Person' });
  assert.equal(r.error, null);
  const me = (await c('GET', '/api/me')).body; assert.equal(me.role, 'user'); assert.equal(me.name, 'New Person'); assert.deepEqual(me.apps, []);
  assert.equal((await auto.client()('POST', '/api/login', { email: 'new.person@corp.test', password: '!sso-only' })).status, 401, 'no password sign-in for single-sign-on accounts');
  assert.match((await sso(auto.client(), { email: 'x@other.test' })).error, /domain is not allowed/);
});
