// Feature #37 – two-step sign-in and passkeys in a real headless browser. Passkeys use Chrome's virtual authenticator,
// so the full WebAuthn registration and sign-in ceremonies run (signatures checked by the server).
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { startServer, seed } = require('./helpers');
const { launch, findBrowser, sleep } = require('./browser');

const skip = findBrowser() ? false : 'no Chrome or Edge installed (set CHROME_PATH to run the UI tests)';
const b32dec = (s) => { const A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'; let bits = ''; for (const c of s) bits += A.indexOf(c).toString(2).padStart(5, '0'); return Buffer.from(bits.match(/.{8}/g).map((b) => parseInt(b, 2))); };
const totp = (secret, step) => { const c = Buffer.alloc(8); c.writeBigUInt64BE(BigInt(step)); const h = crypto.createHmac('sha1', b32dec(secret)).update(c).digest(), o = h[19] & 15; return String((h.readUInt32BE(o) & 0x7fffffff) % 1e6).padStart(6, '0'); };
let srv, S, B, P, secret;
before(async () => {
  if (skip) return;
  srv = await startServer({ APP_URL: 'localhost' }); S = await seed(srv);
  B = await launch(); P = B.page; await P.viewport(1280, 1000, false);
  await P.send('WebAuthn.enable');
  await P.send('WebAuthn.addVirtualAuthenticator', { options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } });
  await P.goto(srv.base + '/');
  await P.eval(`localStorage.setItem('appforge.lang','en');fetch('/api/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email:'user@t.local',password:${JSON.stringify(S.P.user)}})})`);
  await P.goto(srv.base + '/'); await P.waitFor('typeof ME!=="undefined"&&!!ME&&S.apps.length>0');
  await P.eval(`window.prompt=()=>'Test key';window.confirm=()=>true`);
});
after(async () => { await B?.close(); await srv?.stop(); });
const signOut = async () => { await P.eval('logout()'); await P.waitFor(`!!document.querySelector('main input[name=email]')`); };

test('#37 UI: turn on two-step sign-in with the QR code, then sign in with a code', { skip }, async () => {
  await P.eval(`go({appId:null,sec:'account'})`);
  await P.waitFor(`/Two-step sign-in – off/.test(document.querySelector('main').innerText)`);
  await P.eval(`[...document.querySelectorAll('main button')].find(b=>b.textContent==='Turn on').click()`);
  await P.waitFor(`!!document.querySelector('#modal img[alt="QR code"]')`);
  secret = (await P.eval(`document.querySelector('#modal code').textContent`)).replace(/\s/g, '');
  const step = Math.floor(Date.now() / 30000);
  await P.eval(`(()=>{const f=document.querySelector('#modal form');f.code.value=${JSON.stringify(totp(secret, step))};f.requestSubmit()})()`);
  await P.waitFor(`/recovery codes/.test(document.getElementById('modal')?.innerText||'')`);
  assert.equal((await P.eval(`document.querySelector('#modal pre').textContent.trim().split('\\n').length`)), 10);
  await P.eval(`[...document.querySelectorAll('#modal button')].find(b=>b.textContent==='I saved them').click()`);
  await P.waitFor(`/Two-step sign-in – on/.test(document.querySelector('main').innerText)`);
  // sign out and back in: password, then the code
  await signOut();
  await P.eval(`(()=>{const f=document.querySelector('main form');f.email.value='user@t.local';f.password.value=${JSON.stringify(S.P.user)};f.requestSubmit()})()`);
  await P.waitFor(`/Two-step sign-in/.test(document.querySelector('main').innerText)&&!!document.querySelector('main input[name=code]')`);
  await P.eval(`(()=>{const f=document.querySelector('main form');f.code.value=${JSON.stringify(totp(secret, step + 1))};f.requestSubmit()})()`);
  await P.waitFor(`typeof ME!=="undefined"&&!!ME&&ME.email==='user@t.local'&&!!document.getElementById('side').innerText`);
});

test('#37 UI: add a passkey, then sign in with it – no password', { skip }, async () => {
  await P.eval(`go({appId:null,sec:'account'})`);
  await P.waitFor(`!![...document.querySelectorAll('main button')].find(b=>b.textContent==='+ Add a passkey')`);
  await P.eval(`[...document.querySelectorAll('main button')].find(b=>b.textContent==='+ Add a passkey').click()`);
  await P.waitFor(`/🔑 Test key/.test(document.querySelector('main').innerText)`, 10000);
  await signOut();
  await P.waitFor(`!![...document.querySelectorAll('main button')].find(b=>/Sign in with a passkey/.test(b.textContent))`);
  await P.eval(`passkeyLogin()`);
  await P.waitFor(`typeof ME!=="undefined"&&!!ME&&ME.email==='user@t.local'`, 10000);
  const audit = (await S.admin('GET', '/api/admin/audit?action=auth.login')).body.entries;
  assert.equal(audit[0].details.via, 'passkey');
  assert.equal(audit[0].actor_name, 'Uma');
});

test('#37 UI: admins see “Reset 2FA” for people who use it', { skip }, async () => {
  const A = await launch(); const Q = A.page;
  try {
    await Q.viewport(1280, 1000, false); await Q.goto(srv.base + '/');
    await Q.eval(`localStorage.setItem('appforge.lang','en');fetch('/api/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email:'admin@t.local',password:${JSON.stringify(S.P.admin)}})})`);
    await Q.goto(srv.base + '/'); await Q.waitFor('typeof ME!=="undefined"&&!!ME');
    await Q.eval(`go({appId:null,sec:'users'})`);
    await Q.waitFor(`/Reset 2FA/.test(document.querySelector('main').innerText)`);
    await Q.eval(`window.confirm=()=>true;[...document.querySelectorAll('main button')].find(b=>b.textContent==='Reset 2FA').click()`);
    await sleep(500);
    assert.equal((await S.user('GET', '/api/me/security')).body.passkeys.length, 0);
    assert.equal((await S.user('GET', '/api/me')).body.twoFactor, false);
    assert.deepEqual(Q.errors, []);
  } finally { await A.close(); }
});

test('#37 UI: no script errors', { skip }, () => { assert.deepEqual(P.errors, []); });
