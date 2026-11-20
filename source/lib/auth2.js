// Feature #37 – stronger sign-in: two-factor codes (TOTP), recovery codes, passkeys (WebAuthn) and single sign-on (OIDC).
//
// TOTP (RFC 6238, 30 s, 6 digits; works with Google/Microsoft Authenticator, 1Password…). After the password, people
// with 2FA get a one-time ticket and must send a code:   POST /api/login/2fa { ticket, code }   (or a recovery code).
//   GET /api/me/security · POST /api/me/2fa/setup · POST /api/me/2fa/enable {code} · POST /api/me/2fa/disable {password}
//   POST /api/me/2fa/recovery {password} – new recovery codes · DELETE /api/users/:id/2fa – admins reset someone's 2FA
// Passkeys (phishing-resistant; count as both factors):
//   POST /api/me/passkeys/options · POST /api/me/passkeys {response, name} · DELETE /api/me/passkeys/:id
//   POST /api/passkeys/login/options · POST /api/passkeys/login { id, response }
// Single sign-on (OpenID Connect – Google, Microsoft Entra ID, Okta, Keycloak…): OIDC_ISSUER, OIDC_CLIENT_ID,
//   OIDC_CLIENT_SECRET, OIDC_NAME, OIDC_AUTO_CREATE, OIDC_ALLOWED_DOMAINS.   GET /api/sso/info · /api/sso/start · /api/sso/callback
//   The ID token's signature (RS256/ES256, from the provider's JWKS), issuer, audience, expiry and nonce are checked;
//   the email must be verified. Existing accounts are matched by email; new ones are created only if OIDC_AUTO_CREATE=true.
const crypto = require('node:crypto');

module.exports = function auth2(ctx) {
  const { db, send, readBody, HttpError, need, log } = ctx;
  const { seal, open } = ctx.secrets;
  const { request } = require('./netguard');
  db.exec(`
    CREATE TABLE IF NOT EXISTS user_totp (user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE, secret_enc TEXT NOT NULL, enabled_at INTEGER, last_counter INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE IF NOT EXISTS recovery_codes (user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, code_hash TEXT NOT NULL, used_at INTEGER);
    CREATE TABLE IF NOT EXISTS login_tickets (ticket_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL, created_at INTEGER NOT NULL, attempts INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE IF NOT EXISTS passkeys (id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, public_key TEXT NOT NULL, counter INTEGER NOT NULL DEFAULT 0,
      transports TEXT, name TEXT, created_at INTEGER NOT NULL, last_used INTEGER);
    CREATE TABLE IF NOT EXISTS webauthn_challenges (id TEXT PRIMARY KEY, user_id TEXT, challenge TEXT NOT NULL, kind TEXT NOT NULL, created_at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS sso_states (state TEXT PRIMARY KEY, nonce TEXT NOT NULL, verifier TEXT NOT NULL, created_at INTEGER NOT NULL);`);
  const sha = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
  const userById = (id) => db.prepare('SELECT * FROM users WHERE id = ?').get(id);
  const audit = (action, details) => ctx.auditLog?.(action, details);
  const clean = () => { const t = Date.now(); db.prepare('DELETE FROM login_tickets WHERE created_at < ?').run(t - 5 * 60e3); db.prepare('DELETE FROM webauthn_challenges WHERE created_at < ?').run(t - 5 * 60e3); db.prepare('DELETE FROM sso_states WHERE created_at < ?').run(t - 10 * 60e3); };

  // ---------- TOTP ----------
  const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  const b32enc = (buf) => { let bits = '', out = ''; for (const b of buf) bits += b.toString(2).padStart(8, '0'); for (let i = 0; i + 5 <= bits.length; i += 5) out += B32[parseInt(bits.slice(i, i + 5), 2)]; return out; };
  const b32dec = (s) => { let bits = ''; for (const c of s.replace(/=+$/, '').toUpperCase()) { const v = B32.indexOf(c); if (v < 0) throw new Error('bad base32'); bits += v.toString(2).padStart(5, '0'); } const out = []; for (let i = 0; i + 8 <= bits.length; i += 8) out.push(parseInt(bits.slice(i, i + 8), 2)); return Buffer.from(out); };
  function hotp(secret, counter) {
    const c = Buffer.alloc(8); c.writeBigUInt64BE(BigInt(counter));
    const h = crypto.createHmac('sha1', secret).update(c).digest(), o = h[h.length - 1] & 15;
    return String(((h.readUInt32BE(o) & 0x7fffffff) % 1e6)).padStart(6, '0');
  }
  ctx.totp = { hotp, b32dec };   // (used by tests)
  // A code is good for the current 30 s step and one on either side; each step can be used once (no replay).
  function checkTotp(userId, code) {
    const row = db.prepare('SELECT * FROM user_totp WHERE user_id = ?').get(userId); if (!row) return false;
    const secret = b32dec(open(row.secret_enc)), now = Math.floor(Date.now() / 30000);
    for (const c of [now - 1, now, now + 1]) {
      if (c > row.last_counter && crypto.timingSafeEqual(Buffer.from(hotp(secret, c)), Buffer.from(String(code).padStart(6, '0').slice(0, 6)))) {
        db.prepare('UPDATE user_totp SET last_counter = ? WHERE user_id = ?').run(c, userId); return true;
      }
    }
    return false;
  }
  const has2fa = (userId) => !!db.prepare('SELECT 1 FROM user_totp WHERE user_id = ? AND enabled_at IS NOT NULL').get(userId);
  const newRecovery = (userId) => {
    db.prepare('DELETE FROM recovery_codes WHERE user_id = ?').run(userId);
    const codes = Array.from({ length: 10 }, () => crypto.randomBytes(5).toString('hex').replace(/(.{5})/, '$1-'));
    for (const c of codes) db.prepare('INSERT INTO recovery_codes (user_id, code_hash) VALUES (?, ?)').run(userId, sha(c.replace('-', '')));
    return codes;
  };
  const useRecovery = (userId, code) => { const h = sha(String(code).replace(/[\s-]/g, '').toLowerCase()); const r = db.prepare('SELECT rowid FROM recovery_codes WHERE user_id = ? AND code_hash = ? AND used_at IS NULL').get(userId, h); if (!r) return false; db.prepare('UPDATE recovery_codes SET used_at = ? WHERE rowid = ?').run(Date.now(), r.rowid); return true; };

  // Called by the password login: people with 2FA get a ticket instead of a session.
  ctx.auth2 = {
    has2fa,
    needsSecondFactor: (u) => u.role !== 'portal' && has2fa(u.id),
    ticket(u) { clean(); const t = crypto.randomBytes(24).toString('base64url'); db.prepare('INSERT INTO login_tickets (ticket_hash, user_id, created_at) VALUES (?, ?, ?)').run(sha(t), u.id, Date.now()); return { needs2fa: true, ticket: t }; },
  };

  // ---------- passkeys ----------
  const rp = () => { const u = new URL(ctx.appUrl); return { rpID: u.hostname, origin: u.origin, rpName: 'AppForge' }; };
  const WA = () => require('@simplewebauthn/server');
  const challenge = (kind, userId, value) => { const id = crypto.randomBytes(16).toString('base64url'); db.prepare('INSERT INTO webauthn_challenges (id, user_id, challenge, kind, created_at) VALUES (?, ?, ?, ?, ?)').run(id, userId || null, value, kind, Date.now()); return id; };
  const takeChallenge = (where, args) => { const c = db.prepare(`SELECT * FROM webauthn_challenges WHERE ${where}`).get(...args); if (c) db.prepare('DELETE FROM webauthn_challenges WHERE id = ?').run(c.id); return c; };

  // ---------- OIDC ----------
  const oidc = () => (process.env.OIDC_ISSUER && process.env.OIDC_CLIENT_ID ? { issuer: process.env.OIDC_ISSUER.replace(/\/+$/, ''), clientId: process.env.OIDC_CLIENT_ID, secret: process.env.OIDC_CLIENT_SECRET || '', name: process.env.OIDC_NAME || 'single sign-on' } : null);
  let discovery = null, jwks = null;
  async function discover(c) {
    if (discovery && discovery.at > Date.now() - 3600e3) return discovery.doc;
    const r = await request('GET', c.issuer + '/.well-known/openid-configuration', { timeoutMs: 10000 });
    if (r.status !== 200 || typeof r.body !== 'object' || r.body.issuer?.replace(/\/+$/, '') !== c.issuer) throw new Error('the identity provider’s configuration could not be read');
    discovery = { at: Date.now(), doc: r.body }; return r.body;
  }
  async function keyFor(doc, kid, refresh) {
    if (!jwks || refresh || jwks.at < Date.now() - 3600e3) { const r = await request('GET', doc.jwks_uri, { timeoutMs: 10000 }); if (r.status !== 200 || !Array.isArray(r.body?.keys)) throw new Error('could not load the provider’s keys'); jwks = { at: Date.now(), keys: r.body.keys }; }
    return jwks.keys.find((k) => k.kid === kid) || (!refresh ? keyFor(doc, kid, true) : null);
  }
  async function verifyIdToken(c, doc, token, nonce) {
    const [h, p, s] = String(token).split('.'); if (!s) throw new Error('malformed ID token');
    const header = JSON.parse(Buffer.from(h, 'base64url')), claims = JSON.parse(Buffer.from(p, 'base64url'));
    if (!['RS256', 'ES256'].includes(header.alg)) throw new Error(`unsupported token algorithm ${header.alg}`);
    const jwk = await keyFor(doc, header.kid); if (!jwk) throw new Error('unknown signing key');
    const key = crypto.createPublicKey({ key: jwk, format: 'jwk' }), data = Buffer.from(`${h}.${p}`), sig = Buffer.from(s, 'base64url');
    const ok = header.alg === 'RS256' ? crypto.verify('RSA-SHA256', data, key, sig) : crypto.verify('sha256', data, { key, dsaEncoding: 'ieee-p1363' }, sig);
    if (!ok) throw new Error('the ID token signature is not valid');
    const now = Date.now() / 1000;
    if (String(claims.iss).replace(/\/+$/, '') !== c.issuer) throw new Error('wrong token issuer');
    if (![].concat(claims.aud).includes(c.clientId)) throw new Error('the token is for another application');
    if (!(claims.exp > now - 60)) throw new Error('the token expired');
    if (claims.nonce !== nonce) throw new Error('the sign-in did not match (nonce)');
    return claims;
  }

  async function handle(req, res, parts, url, me) {
    if (parts[0] !== 'api') return false;
    const m = req.method, p = parts.slice(1).join('/');
    // ---- second step of the password login ----
    if (p === 'login/2fa' && m === 'POST') {
      const b = await readBody(req); clean();
      const t = db.prepare('SELECT * FROM login_tickets WHERE ticket_hash = ?').get(sha(b.ticket || ''));
      if (!t) throw new HttpError(401, 'This sign-in expired – enter your password again');
      ctx.rateLimit('2fa|' + t.user_id, 10, 15 * 60e3, 'Too many attempts. Try again in 15 minutes.');
      const u = userById(t.user_id), code = String(b.code || '').trim();
      const ok = /^\d{6}$/.test(code) ? checkTotp(u.id, code) : useRecovery(u.id, code);
      if (!ok) {
        db.prepare('UPDATE login_tickets SET attempts = attempts + 1 WHERE ticket_hash = ?').run(t.ticket_hash);
        if (t.attempts + 1 >= 5) db.prepare('DELETE FROM login_tickets WHERE ticket_hash = ?').run(t.ticket_hash);
        ctx.setActor(u); audit('auth.login_failed', { target: u.email, step: 'second factor' });
        throw new HttpError(401, 'That code is not right');
      }
      db.prepare('DELETE FROM login_tickets WHERE ticket_hash = ?').run(t.ticket_hash);
      ctx.setActor(u); audit('auth.login', { target: u.email, via: /^\d{6}$/.test(code) ? 'password + authenticator code' : 'password + recovery code' });
      ctx.startSession(req, res, u);
      return send(res, 200, ctx.userOut(u)), true;
    }
    // ---- passkey sign-in (no password) ----
    if (p === 'passkeys/login/options' && m === 'POST') {
      clean(); ctx.rateLimit('pkopt|' + req.socket.remoteAddress, 30, 60e3, 'Too many attempts');
      const o = await WA().generateAuthenticationOptions({ rpID: rp().rpID, userVerification: 'required', allowCredentials: [] });
      return send(res, 200, { id: challenge('login', null, o.challenge), options: o }), true;
    }
    if (p === 'passkeys/login' && m === 'POST') {
      const b = await readBody(req);
      const ch = takeChallenge("id = ? AND kind = 'login'", [String(b.id || '')]); if (!ch) throw new HttpError(401, 'This sign-in expired – try again');
      const pk = db.prepare('SELECT * FROM passkeys WHERE id = ?').get(String(b.response?.id || '')); if (!pk) throw new HttpError(401, 'This passkey is not registered here');
      let v;
      try { v = await WA().verifyAuthenticationResponse({ response: b.response, expectedChallenge: ch.challenge, expectedOrigin: rp().origin, expectedRPID: rp().rpID, requireUserVerification: true,
        credential: { id: pk.id, publicKey: Buffer.from(pk.public_key, 'base64url'), counter: pk.counter, transports: pk.transports ? JSON.parse(pk.transports) : undefined } }); }
      catch (e) { throw new HttpError(401, 'The passkey could not be verified'); }
      if (!v.verified) throw new HttpError(401, 'The passkey could not be verified');
      db.prepare('UPDATE passkeys SET counter = ?, last_used = ? WHERE id = ?').run(v.authenticationInfo.newCounter, Date.now(), pk.id);
      const u = userById(pk.user_id); if (!u) throw new HttpError(401, 'Unknown account');
      ctx.setActor(u); audit('auth.login', { target: u.email, via: 'passkey' });
      ctx.startSession(req, res, u);
      return send(res, 200, ctx.userOut(u)), true;
    }
    // ---- single sign-on ----
    if (parts[1] === 'sso') {
      const c = oidc();
      if (parts[2] === 'info' && m === 'GET') return send(res, 200, c ? { enabled: true, name: c.name } : { enabled: false }), true;
      if (!c) throw new HttpError(404, 'Single sign-on is not set up');
      if (parts[2] === 'start' && m === 'GET') {
        clean(); const doc = await discover(c);
        const state = crypto.randomBytes(18).toString('base64url'), nonce = crypto.randomBytes(18).toString('base64url'), verifier = crypto.randomBytes(32).toString('base64url');
        db.prepare('INSERT INTO sso_states (state, nonce, verifier, created_at) VALUES (?, ?, ?, ?)').run(state, nonce, verifier, Date.now());
        const u = new URL(doc.authorization_endpoint);
        for (const [k, v] of Object.entries({ response_type: 'code', client_id: c.clientId, redirect_uri: `${ctx.appUrl}/api/sso/callback`, scope: 'openid email profile', state, nonce, code_challenge: crypto.createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256' })) u.searchParams.set(k, v);
        res.writeHead(302, { Location: u.toString(), 'Cache-Control': 'no-store' }); res.end(); return true;
      }
      if (parts[2] === 'callback' && m === 'GET') {
        const fail = (msg) => { res.writeHead(302, { Location: '/?sso_error=' + encodeURIComponent(msg), 'Cache-Control': 'no-store' }); res.end(); return true; };
        const st = db.prepare('SELECT * FROM sso_states WHERE state = ?').get(url.searchParams.get('state') || '');
        if (st) db.prepare('DELETE FROM sso_states WHERE state = ?').run(st.state);
        if (!st || st.created_at < Date.now() - 600e3) return fail('The sign-in expired – try again');
        if (url.searchParams.get('error')) return fail(`The sign-in was cancelled (${url.searchParams.get('error')})`);
        try {
          const doc = await discover(c);
          const body = new URLSearchParams({ grant_type: 'authorization_code', code: url.searchParams.get('code') || '', redirect_uri: `${ctx.appUrl}/api/sso/callback`, client_id: c.clientId, client_secret: c.secret, code_verifier: st.verifier }).toString();
          const r = await request('POST', doc.token_endpoint, { body, headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' }, timeoutMs: 15000 });
          if (r.status !== 200 || !r.body?.id_token) throw new Error('the provider did not sign you in');
          const claims = await verifyIdToken(c, doc, r.body.id_token, st.nonce);
          const email = String(claims.email || '').toLowerCase();
          if (!email || claims.email_verified === false) throw new Error('your provider account has no verified email');
          const allowed = (process.env.OIDC_ALLOWED_DOMAINS || '').split(',').map((d) => d.trim().toLowerCase()).filter(Boolean);
          if (allowed.length && !allowed.includes(email.split('@')[1])) throw new Error('your email domain is not allowed here');
          let u = db.prepare('SELECT * FROM users WHERE lower(email) = ?').get(email);
          if (!u && process.env.OIDC_AUTO_CREATE === 'true') {
            const id = ctx.newId(); db.prepare("INSERT INTO users (id, email, name, password, role, created_at) VALUES (?, ?, ?, ?, 'user', ?)").run(id, email, String(claims.name || email.split('@')[0]).slice(0, 100), '!sso-only', Date.now());
            u = userById(id); ctx.setActor(u); audit('user.created', { target: email, via: 'single sign-on' });
          }
          if (!u) throw new Error(`there is no AppForge account for ${email} – ask an admin to add you`);
          if (u.role === 'portal') throw new Error('portal accounts sign in on their portal');
          ctx.setActor(u); audit('auth.login', { target: u.email, via: 'single sign-on' });
          ctx.startSession(req, res, u);
          res.writeHead(302, { Location: '/', 'Cache-Control': 'no-store' }); res.end(); return true;
        } catch (e) { log.warn('sso failed', { err: e }); return fail(e.message); }
      }
    }
    // ---- the person's own security settings ----
    if (parts[1] === 'me' && ['security', '2fa', 'passkeys'].includes(parts[2])) {
      if (!me) throw new HttpError(401, 'Not signed in');
      need(me.role !== 'portal', 'Not available for portal accounts');
      if (p === 'me/security' && m === 'GET') return send(res, 200, { twoFactor: has2fa(me.id), recoveryLeft: db.prepare('SELECT COUNT(*) AS n FROM recovery_codes WHERE user_id = ? AND used_at IS NULL').get(me.id).n,
        passkeys: db.prepare('SELECT id, name, created_at, last_used FROM passkeys WHERE user_id = ? ORDER BY created_at').all(me.id), sso: oidc() ? oidc().name : null }), true;
      if (p === 'me/2fa/setup' && m === 'POST') {
        if (has2fa(me.id)) throw new HttpError(409, 'Two-factor sign-in is already on');
        const secret = b32enc(crypto.randomBytes(20));
        db.prepare('INSERT INTO user_totp (user_id, secret_enc) VALUES (?, ?) ON CONFLICT(user_id) DO UPDATE SET secret_enc = excluded.secret_enc, enabled_at = NULL, last_counter = 0').run(me.id, seal(secret));
        const label = encodeURIComponent(`AppForge:${me.email}`), uri = `otpauth://totp/${label}?secret=${secret}&issuer=AppForge&algorithm=SHA1&digits=6&period=30`;
        const svg = await require('qrcode').toString(uri, { type: 'svg', margin: 1, errorCorrectionLevel: 'M' });
        return send(res, 200, { secret, uri, qr: 'data:image/svg+xml;base64,' + Buffer.from(svg).toString('base64') }), true;
      }
      if (p === 'me/2fa/enable' && m === 'POST') {
        const b = await readBody(req);
        ctx.rateLimit('2faenable|' + me.id, 10, 15 * 60e3, 'Too many attempts. Try again in 15 minutes.');
        if (!db.prepare('SELECT 1 FROM user_totp WHERE user_id = ? AND enabled_at IS NULL').get(me.id)) throw new HttpError(400, 'Start the setup first');
        if (!checkTotp(me.id, String(b.code || '').trim())) throw new HttpError(400, 'That code is not right – check the time on your phone and try again');
        db.prepare('UPDATE user_totp SET enabled_at = ? WHERE user_id = ?').run(Date.now(), me.id);
        const codes = newRecovery(me.id); audit('auth.2fa_enabled', { target: me.email });
        return send(res, 200, { enabled: true, recoveryCodes: codes }), true;
      }
      if ((p === 'me/2fa/disable' || p === 'me/2fa/recovery') && m === 'POST') {
        const b = await readBody(req), u = userById(me.id);
        if (!ctx.checkPassword(String(b.password || ''), u.password)) throw new HttpError(401, 'Wrong password');
        if (p === 'me/2fa/recovery') { if (!has2fa(me.id)) throw new HttpError(400, 'Two-factor sign-in is off'); return send(res, 200, { recoveryCodes: newRecovery(me.id) }), true; }
        db.prepare('DELETE FROM user_totp WHERE user_id = ?').run(me.id); db.prepare('DELETE FROM recovery_codes WHERE user_id = ?').run(me.id);
        audit('auth.2fa_disabled', { target: me.email }); return send(res, 200, { enabled: false }), true;
      }
      if (p === 'me/passkeys/options' && m === 'POST') {
        clean();
        const existing = db.prepare('SELECT id, transports FROM passkeys WHERE user_id = ?').all(me.id);
        const o = await WA().generateRegistrationOptions({ rpName: rp().rpName, rpID: rp().rpID, userName: me.email, userDisplayName: me.name, userID: Buffer.from(me.id),
          attestationType: 'none', authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
          excludeCredentials: existing.map((x) => ({ id: x.id, transports: x.transports ? JSON.parse(x.transports) : undefined })) });
        challenge('register', me.id, o.challenge);
        return send(res, 200, o), true;
      }
      if (p === 'me/passkeys' && m === 'POST') {
        const b = await readBody(req);
        const ch = takeChallenge("user_id = ? AND kind = 'register' ORDER BY created_at DESC", [me.id]); if (!ch) throw new HttpError(400, 'This setup expired – try again');
        let v;
        try { v = await WA().verifyRegistrationResponse({ response: b.response, expectedChallenge: ch.challenge, expectedOrigin: rp().origin, expectedRPID: rp().rpID, requireUserVerification: true }); }
        catch (e) { throw new HttpError(400, 'The passkey could not be verified: ' + e.message); }
        if (!v.verified) throw new HttpError(400, 'The passkey could not be verified');
        const cred = v.registrationInfo.credential;
        db.prepare('INSERT INTO passkeys (id, user_id, public_key, counter, transports, name, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
          .run(cred.id, me.id, Buffer.from(cred.publicKey).toString('base64url'), cred.counter, JSON.stringify(cred.transports || b.response?.response?.transports || []), String(b.name || 'Passkey').slice(0, 60), Date.now());
        audit('auth.passkey_added', { target: me.email });
        return send(res, 201, { id: cred.id }), true;
      }
      if (parts[2] === 'passkeys' && parts[3] && m === 'DELETE') {
        const r = db.prepare('DELETE FROM passkeys WHERE id = ? AND user_id = ?').run(parts[3], me.id);
        if (!r.changes) throw new HttpError(404, 'Passkey not found');
        audit('auth.passkey_removed', { target: me.email }); return send(res, 204), true;
      }
    }
    // ---- admins: reset someone's 2FA (lost phone) ----
    if (parts[1] === 'users' && parts[3] === '2fa' && m === 'DELETE') {
      if (!me) throw new HttpError(401, 'Not signed in'); need(me.role === 'admin', 'Only admins can reset two-factor sign-in');
      const u = userById(parts[2]); if (!u) throw new HttpError(404, 'User not found');
      db.prepare('DELETE FROM user_totp WHERE user_id = ?').run(u.id); db.prepare('DELETE FROM recovery_codes WHERE user_id = ?').run(u.id); db.prepare('DELETE FROM passkeys WHERE user_id = ?').run(u.id);
      audit('auth.2fa_reset', { target: u.email }); return send(res, 204), true;
    }
    return false;
  }
  return { handle };
};
