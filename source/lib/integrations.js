// Feature #33 – integrations: incoming webhooks, connections (OAuth 2.0, API keys…) and ready-made connector actions.
//
// Incoming webhooks – other systems create records by POSTing JSON:
//   POST /api/hooks/:id   with  Authorization: Bearer <token>   (or ?token=…)   or   X-AppForge-Signature: sha256=<HMAC of the body>
//   body: one object or an array (≤100). A mapping picks values: { field: "path.in.json" | "=constant" }; without a
//   mapping, keys matching field link names or labels are used. Records are created as the webhook's owner: their
//   permissions, validation and the form's workflows apply. Builders manage them at /api/apps/:app/hooks.
// Connections – how AppForge signs in to other services, per app (builders): /api/apps/:app/connections
//   kinds: oauth2 (authorization code + PKCE, refresh tokens), apikey (custom header), bearer, basic, webhook_url
//   (Slack / Microsoft Teams incoming webhook). Secrets and tokens are encrypted at rest (AES-256-GCM, key from
//   SECRETS_KEY or DATA_DIR/secret.key) and never sent to browsers. A connection only signs requests to its base URL.
// Connector actions for workflows (run after the record is saved, results in Recent runs):
//   { type: 'slack' | 'teams', connection, text }        { type: 'api', connection, method, path, body, save: {field: 'json.path'} }
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

module.exports = function integrations(ctx) {
  const { db, send, readBody, HttpError, need, canBuild, log } = ctx;
  const { request } = require('./netguard');
  db.exec(`
    CREATE TABLE IF NOT EXISTS hooks_in (id TEXT PRIMARY KEY, app_id TEXT NOT NULL REFERENCES apps(id) ON DELETE CASCADE, name TEXT NOT NULL,
      form_id TEXT NOT NULL, mapping TEXT, token_hash TEXT NOT NULL, token_enc TEXT NOT NULL, owner TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 1,
      created_at INTEGER NOT NULL, last_used_at INTEGER, calls INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE IF NOT EXISTS hooks_in_log (id INTEGER PRIMARY KEY AUTOINCREMENT, hook_id TEXT NOT NULL, at INTEGER NOT NULL, ok INTEGER NOT NULL, detail TEXT);
    CREATE INDEX IF NOT EXISTS hooks_in_log_by_hook ON hooks_in_log(hook_id, id);
    CREATE TABLE IF NOT EXISTS connections (id TEXT PRIMARY KEY, app_id TEXT NOT NULL REFERENCES apps(id) ON DELETE CASCADE, name TEXT NOT NULL, kind TEXT NOT NULL,
      config TEXT NOT NULL, secret_enc TEXT, token_enc TEXT, last_error TEXT, created_by TEXT, created_at INTEGER NOT NULL, updated_at INTEGER, UNIQUE(app_id, name));
    CREATE TABLE IF NOT EXISTS oauth_states (state TEXT PRIMARY KEY, conn_id TEXT NOT NULL, user_id TEXT NOT NULL, verifier TEXT NOT NULL, created_at INTEGER NOT NULL);`);

  // ---------- secrets at rest ----------
  let KEY;
  function key() {
    if (KEY) return KEY;
    if (process.env.SECRETS_KEY) { KEY = Buffer.from(process.env.SECRETS_KEY, 'base64'); if (KEY.length !== 32) throw new Error('SECRETS_KEY must be 32 bytes, base64-encoded'); return KEY; }
    const file = path.join(ctx.dataDir, 'secret.key');
    if (!fs.existsSync(file)) { fs.mkdirSync(ctx.dataDir, { recursive: true }); fs.writeFileSync(file, crypto.randomBytes(32).toString('base64'), { mode: 0o600, flag: 'wx' }); log.info('created the secrets key', { file }); }
    KEY = Buffer.from(fs.readFileSync(file, 'utf8').trim(), 'base64');
    return KEY;
  }
  const seal = (text) => { if (text == null || text === '') return null; const iv = crypto.randomBytes(12), c = crypto.createCipheriv('aes-256-gcm', key(), iv); const enc = Buffer.concat([c.update(String(text), 'utf8'), c.final()]); return ['v1', iv.toString('base64'), c.getAuthTag().toString('base64'), enc.toString('base64')].join(':'); };
  const open = (s) => { if (!s) return null; const [v, iv, tag, enc] = s.split(':'); if (v !== 'v1') throw new Error('Unknown secret format'); const d = crypto.createDecipheriv('aes-256-gcm', key(), Buffer.from(iv, 'base64')); d.setAuthTag(Buffer.from(tag, 'base64')); return Buffer.concat([d.update(Buffer.from(enc, 'base64')), d.final()]).toString('utf8'); };
  const hash = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
  const same = (a, b) => { const x = Buffer.from(String(a)), y = Buffer.from(String(b)); return x.length === y.length && crypto.timingSafeEqual(x, y); };
  const appRow = (id) => db.prepare('SELECT * FROM apps WHERE id = ?').get(id);
  const defOf = (row, me = null) => { const r = ctx.liveRow(row, me); return { ...JSON.parse(r.definition), id: row.id, name: r.name }; };
  const pathGet = (obj, p) => String(p).split('.').filter(Boolean).reduce((o, k) => (o == null ? undefined : Array.isArray(o) && /^\d+$/.test(k) ? o[+k] : o[k]), obj);

  // ---------- connections: signing requests ----------
  const KINDS = ['oauth2', 'apikey', 'bearer', 'basic', 'webhook_url'];
  const connOut = (c) => { const cfg = JSON.parse(c.config); const tok = c.token_enc ? JSON.parse(open(c.token_enc)) : null;
    return { id: c.id, name: c.name, kind: c.kind, config: cfg, hasSecret: !!c.secret_enc, connected: c.kind === 'oauth2' ? !!tok?.access_token : !!c.secret_enc,
      expiresAt: tok?.expires_at || null, lastError: c.last_error, createdAt: c.created_at }; };
  const connByName = (appId, name) => db.prepare('SELECT * FROM connections WHERE app_id = ? AND (name = ? OR id = ?)').get(appId, String(name || ''), String(name || ''));
  const form = (body) => Object.entries(body).filter(([, v]) => v != null && v !== '').map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`).join('&');
  async function tokenRequest(c, cfg, params) {
    const secret = open(c.secret_enc);
    const r = await request('POST', cfg.token_url, { body: form({ ...params, client_id: cfg.client_id, client_secret: secret || undefined }), headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' }, timeoutMs: 15000 });
    if (r.status < 200 || r.status >= 300 || typeof r.body !== 'object' || !r.body.access_token) throw new Error(`token request failed (HTTP ${r.status}${r.body?.error ? ': ' + r.body.error : ''})`);
    const prev = c.token_enc ? JSON.parse(open(c.token_enc)) : {};
    const tok = { access_token: r.body.access_token, refresh_token: r.body.refresh_token || prev.refresh_token || null, expires_at: r.body.expires_in ? Date.now() + r.body.expires_in * 1000 : null, scope: r.body.scope || null };
    db.prepare('UPDATE connections SET token_enc = ?, last_error = NULL, updated_at = ? WHERE id = ?').run(seal(JSON.stringify(tok)), Date.now(), c.id);
    return tok;
  }
  async function authHeaders(c) {
    const cfg = JSON.parse(c.config), secret = open(c.secret_enc);
    switch (c.kind) {
      case 'apikey': if (!secret) throw new Error('the connection has no key'); return { [cfg.header || 'Authorization']: (cfg.prefix ? cfg.prefix + ' ' : '') + secret };
      case 'bearer': if (!secret) throw new Error('the connection has no token'); return { Authorization: 'Bearer ' + secret };
      case 'basic': return { Authorization: 'Basic ' + Buffer.from(`${cfg.username || ''}:${secret || ''}`).toString('base64') };
      case 'oauth2': {
        let tok = c.token_enc ? JSON.parse(open(c.token_enc)) : null;
        if (!tok?.access_token) throw new Error('the connection is not authorized yet – open Build → Integrations and click Authorize');
        if (tok.expires_at && tok.expires_at - 60e3 < Date.now()) {
          if (!tok.refresh_token) throw new Error('the access token expired – authorize the connection again');
          tok = await tokenRequest(c, cfg, { grant_type: 'refresh_token', refresh_token: tok.refresh_token });
        }
        return { Authorization: 'Bearer ' + tok.access_token };
      }
    }
    return {};
  }
  // A request made with a connection – only to the connection's own base URL, so a token can't be sent elsewhere.
  async function callWith(c, method, urlOrPath, body) {
    const cfg = JSON.parse(c.config);
    let url;
    if (c.kind === 'webhook_url') url = open(c.secret_enc);
    else {
      if (!cfg.base_url) throw new Error('the connection has no base URL');
      url = /^https?:\/\//i.test(urlOrPath || '') ? urlOrPath : cfg.base_url.replace(/\/+$/, '') + '/' + String(urlOrPath || '').replace(/^\/+/, '');
      const base = new URL(cfg.base_url), u = new URL(url);
      if (u.origin !== base.origin || !u.pathname.startsWith(base.pathname.replace(/\/?$/, '/')) && u.pathname !== base.pathname) throw new Error(`requests with this connection must go to ${cfg.base_url}`);
    }
    try {
      const r = await request(method, url, { body: body == null ? undefined : typeof body === 'string' ? body : JSON.stringify(body), headers: { Accept: 'application/json', ...(await authHeaders(c)) }, timeoutMs: 15000 });
      if (r.status === 401 && c.kind === 'oauth2') db.prepare('UPDATE connections SET last_error = ? WHERE id = ?').run('HTTP 401 – the service refused the token', c.id);
      return r;
    } catch (e) { db.prepare('UPDATE connections SET last_error = ? WHERE id = ?').run(String(e.message).slice(0, 300), c.id); throw e; }
  }
  ctx.connections = { callWith, byName: connByName };

  // ---------- connector actions in workflows ----------
  // Fills {{Field}} placeholders; inside JSON bodies, a string that is only "{{Field}}" keeps the value's type.
  const fillJson = (tpl, run) => {
    const walk = (v) => {
      if (typeof v === 'string') { const m = /^\{\{\s*([^}]+?)\s*\}\}$/.exec(v); if (m) { const x = run.form.fields.find((f) => f.name === m[1] || f.label === m[1]); if (x) return run.rec.data[x.name] ?? null; } return ctx.fillTemplate(v, run); }
      if (Array.isArray(v)) return v.map(walk);
      if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)]));
      return v;
    };
    if (tpl == null || tpl === '') return undefined;
    let parsed; try { parsed = typeof tpl === 'string' ? JSON.parse(tpl) : tpl; } catch { return ctx.fillTemplate(String(tpl), run); }
    return walk(parsed);
  };
  ctx.extraActions = {
    async slack(x) { return postText(x, (t) => ({ text: t })); },
    async teams(x) { return postText(x, (t) => ({ text: t })); },
    async api(x) {
      const c = connByName(x.appId, x.ac.connection); if (!c) throw new Error(`no connection "${x.ac.connection}"`);
      const method = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].includes(String(x.ac.method || 'POST').toUpperCase()) ? String(x.ac.method || 'POST').toUpperCase() : 'POST';
      const r = await callWith(c, method, ctx.fillTemplate(x.ac.path || '', x), method === 'GET' || method === 'DELETE' ? undefined : fillJson(x.ac.body, x));
      if (r.status < 200 || r.status >= 300) throw new Error(`${method} ${x.ac.path || '/'} → HTTP ${r.status}`);
      const saved = [];
      if (x.ac.save && typeof r.body === 'object' && x.rec.id) {
        const cur = db.prepare('SELECT * FROM records WHERE id = ?').get(x.rec.id);
        if (cur) {
          const changes = {};
          for (const [field, p] of Object.entries(x.ac.save)) if (x.form.fields.some((f) => f.name === field)) { const v = pathGet(r.body, p); if (v !== undefined) { changes[field] = v; saved.push(field); } }
          if (saved.length) { const data = ctx.cleanData(x.form, changes, JSON.parse(cur.data)); db.prepare('UPDATE records SET data = ?, updated_at = ? WHERE id = ?').run(JSON.stringify(data), Date.now(), cur.id); }
        }
      }
      return `${method} ${x.ac.path || '/'} → HTTP ${r.status}${saved.length ? ` · saved ${saved.join(', ')}` : ''}`;
    },
  };
  async function postText(x, shape) {
    const c = connByName(x.appId, x.ac.connection); if (!c) throw new Error(`no connection "${x.ac.connection}"`);
    if (c.kind !== 'webhook_url') throw new Error(`"${c.name}" is not a webhook connection`);
    const r = await callWith(c, 'POST', null, shape(ctx.fillTemplate(x.ac.text || '', x)));
    if (r.status < 200 || r.status >= 300) throw new Error(`${x.ac.type} → HTTP ${r.status}`);
    return `${x.ac.type === 'slack' ? 'Slack' : 'Teams'} message sent (HTTP ${r.status})`;
  }

  // ---------- incoming webhooks ----------
  const hookOut = (h, token) => ({ id: h.id, name: h.name, formId: h.form_id, mapping: h.mapping ? JSON.parse(h.mapping) : {}, enabled: !!h.enabled, createdAt: h.created_at, lastUsedAt: h.last_used_at, calls: h.calls,
    url: `${ctx.appUrl}/api/hooks/${h.id}`, ...(token ? { token } : {}) });
  const logHook = (id, ok, detail) => { db.prepare('INSERT INTO hooks_in_log (hook_id, at, ok, detail) VALUES (?, ?, ?, ?)').run(id, Date.now(), ok ? 1 : 0, String(detail).slice(0, 500)); db.prepare('DELETE FROM hooks_in_log WHERE hook_id = ? AND id NOT IN (SELECT id FROM hooks_in_log WHERE hook_id = ? ORDER BY id DESC LIMIT 50)').run(id, id); };
  function rawBody(req, max = 1048576) {
    return new Promise((resolve, reject) => { const c = []; let n = 0; req.on('data', (d) => { n += d.length; if (n > max) { reject(new HttpError(413, 'Body too large')); req.destroy(); } else c.push(d); }); req.on('end', () => resolve(Buffer.concat(c))); req.on('error', reject); });
  }
  async function receive(req, res, id, url) {
    const h = db.prepare('SELECT * FROM hooks_in WHERE id = ?').get(id);
    if (!h || !h.enabled) throw new HttpError(404, 'No such webhook');
    ctx.rateLimit('hook|' + id, 120, 60e3, 'Too many calls to this webhook – slow down');
    const raw = await rawBody(req);
    const token = open(h.token_enc), auth = String(req.headers.authorization || ''), sig = String(req.headers['x-appforge-signature'] || '');
    const okToken = (auth.startsWith('Bearer ') && same(hash(auth.slice(7).trim()), h.token_hash)) || (url.searchParams.get('token') && same(hash(url.searchParams.get('token')), h.token_hash));
    const okSig = sig.startsWith('sha256=') && same(sig.slice(7), crypto.createHmac('sha256', token).update(raw).digest('hex'));
    if (!okToken && !okSig) { logHook(id, false, 'refused: wrong or missing token/signature'); throw new HttpError(401, 'Wrong or missing token'); }
    let body; try { body = JSON.parse(raw.toString('utf8') || 'null'); } catch { logHook(id, false, 'invalid JSON'); throw new HttpError(400, 'Send JSON'); }
    const items = Array.isArray(body) ? body : [body];
    if (!items.length || items.length > 100 || items.some((x) => !x || typeof x !== 'object' || Array.isArray(x))) { logHook(id, false, 'body must be an object or an array of up to 100 objects'); throw new HttpError(400, 'Send a JSON object, or an array of up to 100 objects'); }
    const owner = db.prepare('SELECT * FROM users WHERE id = ?').get(h.owner);
    const row = appRow(h.app_id);
    if (!owner || !row || !ctx.canSeeApp(owner, h.app_id)) { logHook(id, false, 'the webhook’s owner no longer has access'); throw new HttpError(403, 'This webhook’s owner no longer has access to the app'); }
    const app = defOf(row, null), f = (app.forms || []).find((x) => x.id === h.form_id);
    if (!f) { logHook(id, false, 'the form was deleted'); throw new HttpError(410, 'The form of this webhook was deleted'); }
    const p = ctx.perms.policy(owner, app, app.id, f.id);
    if (!p.create) throw new HttpError(403, 'The webhook’s owner may not add records to this form');
    const mapping = h.mapping ? JSON.parse(h.mapping) : {};
    const pick = (item) => {
      if (Object.keys(mapping).length) return Object.fromEntries(Object.entries(mapping).filter(([field]) => f.fields.some((x) => x.name === field)).map(([field, p]) => [field, String(p).startsWith('=') ? String(p).slice(1) : pathGet(item, p)]).filter(([, v]) => v !== undefined));
      const out = {}; for (const x of f.fields) { if (x.name in item) out[x.name] = item[x.name]; else if (x.label in item) out[x.name] = item[x.label]; } return out;
    };
    const st = ctx.als.getStore(); if (st) { st.me = { id: owner.id, name: `${owner.name} (webhook “${h.name}”)` }; st.appId = app.id; }
    const created = [], errors = [];
    const run = new ctx.WorkflowRun(app.id, app, owner);
    ctx.tx(() => items.forEach((item, i) => {
      try {
        const data = ctx.cleanData(f, ctx.perms.guardInput(p, pick(item), null), {}, { defaults: true });
        const rec = { id: ctx.newId(), createdAt: Date.now(), updatedAt: null, createdBy: owner.id, data };
        db.prepare('INSERT INTO records (id, app_id, form_id, data, created_at, updated_at, created_by) VALUES (?, ?, ?, ?, ?, NULL, ?)').run(rec.id, app.id, f.id, JSON.stringify(data), rec.createdAt, owner.id);
        run.fire(f, rec, 'create'); created.push(rec.id);
      } catch (e) { if (!(e instanceof HttpError)) throw e; errors.push({ index: i, error: e.message }); }
    }));
    run.finish();
    db.prepare('UPDATE hooks_in SET last_used_at = ?, calls = calls + 1 WHERE id = ?').run(Date.now(), id);
    logHook(id, !errors.length, `${created.length} created${errors.length ? `, ${errors.length} refused: ${errors.slice(0, 3).map((e) => e.error).join('; ')}` : ''}`);
    return send(res, errors.length && !created.length ? 400 : 200, { created, errors });
  }

  // ---------- endpoints ----------
  async function handle(req, res, parts, url, me) {
    if (parts[0] !== 'api') return false;
    if (parts[1] === 'hooks' && parts.length === 3 && req.method === 'POST') return await receive(req, res, parts[2], url), true;
    if (parts[1] === 'connections' && parts[2] === 'callback' && req.method === 'GET') return await callback(req, res, url, me), true;
    if (parts[1] !== 'apps' || !['hooks', 'connections'].includes(parts[3])) return false;
    if (!me) throw new HttpError(401, 'Not signed in');
    need(canBuild(me), 'Only admins and developers can manage integrations');
    const appId = parts[2], row = appRow(appId); if (!row) throw new HttpError(404, 'App not found');
    const m = req.method, id = parts[4];
    if (parts[3] === 'hooks') {
      if (!id && m === 'GET') return send(res, 200, db.prepare('SELECT * FROM hooks_in WHERE app_id = ? ORDER BY created_at').all(appId).map((h) => hookOut(h))), true;
      if (!id && m === 'POST') {
        const b = await readBody(req), app = defOf(row, me);
        if (!(app.forms || []).some((f) => f.id === b.formId)) throw new HttpError(400, 'Pick a form');
        const token = crypto.randomBytes(24).toString('base64url'), hid = crypto.randomBytes(12).toString('hex');
        db.prepare('INSERT INTO hooks_in (id, app_id, name, form_id, mapping, token_hash, token_enc, owner, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
          .run(hid, appId, String(b.name || 'Webhook').slice(0, 80), b.formId, JSON.stringify(b.mapping || {}), hash(token), seal(token), me.id, Date.now());
        ctx.auditLog?.('hook.created', { appId, target: b.name });
        return send(res, 201, hookOut(db.prepare('SELECT * FROM hooks_in WHERE id = ?').get(hid), token)), true;   // the token is shown once
      }
      const h = id && db.prepare('SELECT * FROM hooks_in WHERE id = ? AND app_id = ?').get(id, appId); if (!h) throw new HttpError(404, 'Webhook not found');
      if (parts[5] === 'log' && m === 'GET') return send(res, 200, db.prepare('SELECT at, ok, detail FROM hooks_in_log WHERE hook_id = ? ORDER BY id DESC LIMIT 50').all(id).map((x) => ({ ...x, ok: !!x.ok }))), true;
      if (m === 'PATCH') { const b = await readBody(req); if ('enabled' in b) db.prepare('UPDATE hooks_in SET enabled = ? WHERE id = ?').run(b.enabled ? 1 : 0, id); if (b.mapping) db.prepare('UPDATE hooks_in SET mapping = ? WHERE id = ?').run(JSON.stringify(b.mapping), id); if (b.name) db.prepare('UPDATE hooks_in SET name = ? WHERE id = ?').run(String(b.name).slice(0, 80), id); return send(res, 200, hookOut(db.prepare('SELECT * FROM hooks_in WHERE id = ?').get(id))), true; }
      if (m === 'DELETE') { db.prepare('DELETE FROM hooks_in WHERE id = ?').run(id); db.prepare('DELETE FROM hooks_in_log WHERE hook_id = ?').run(id); ctx.auditLog?.('hook.deleted', { appId, target: h.name }); return send(res, 204), true; }
    }
    if (parts[3] === 'connections') {
      if (!id && m === 'GET') return send(res, 200, db.prepare('SELECT * FROM connections WHERE app_id = ? ORDER BY name').all(appId).map(connOut)), true;
      if (!id && m === 'POST') {
        const b = await readBody(req);
        if (!KINDS.includes(b.kind)) throw new HttpError(400, 'Unknown connection kind');
        if (!/^[\w .-]{1,60}$/.test(String(b.name || ''))) throw new HttpError(400, 'Name the connection (letters, digits, spaces, . _ -)');
        const cfg = cleanConfig(b.kind, b.config || {});
        if (b.kind === 'webhook_url' && !/^https:\/\//i.test(String(b.secret || '')) && process.env.ALLOW_PRIVATE_WEBHOOKS !== 'true') throw new HttpError(400, 'Paste the https:// webhook address');
        const cid = ctx.newId();
        try { db.prepare('INSERT INTO connections (id, app_id, name, kind, config, secret_enc, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(cid, appId, b.name.trim(), b.kind, JSON.stringify(cfg), seal(b.secret), me.id, Date.now()); }
        catch (e) { if (/UNIQUE/.test(e.message)) throw new HttpError(409, 'A connection with that name already exists'); throw e; }
        ctx.auditLog?.('connection.created', { appId, target: b.name, kind: b.kind });
        return send(res, 201, connOut(db.prepare('SELECT * FROM connections WHERE id = ?').get(cid))), true;
      }
      const c = id && db.prepare('SELECT * FROM connections WHERE id = ? AND app_id = ?').get(id, appId); if (!c) throw new HttpError(404, 'Connection not found');
      if (parts[5] === 'authorize' && m === 'GET') return authorize(res, c, me), true;
      if (parts[5] === 'test' && m === 'POST') {
        const b = await readBody(req), cfg = JSON.parse(c.config);
        try {
          const r = c.kind === 'webhook_url' ? await callWith(c, 'POST', null, { text: 'AppForge test message – the connection works.' }) : await callWith(c, 'GET', b.path || cfg.test_path || '');
          return send(res, 200, { ok: r.status >= 200 && r.status < 300, status: r.status }), true;
        } catch (e) { return send(res, 200, { ok: false, error: e.message }), true; }
      }
      if (m === 'PATCH') {
        const b = await readBody(req);
        if (b.config) db.prepare('UPDATE connections SET config = ?, updated_at = ? WHERE id = ?').run(JSON.stringify(cleanConfig(c.kind, b.config)), Date.now(), id);
        if (b.secret) db.prepare('UPDATE connections SET secret_enc = ?, updated_at = ? WHERE id = ?').run(seal(b.secret), Date.now(), id);
        ctx.auditLog?.('connection.updated', { appId, target: c.name });
        return send(res, 200, connOut(db.prepare('SELECT * FROM connections WHERE id = ?').get(id))), true;
      }
      if (m === 'DELETE') { db.prepare('DELETE FROM connections WHERE id = ?').run(id); ctx.auditLog?.('connection.deleted', { appId, target: c.name }); return send(res, 204), true; }
    }
    throw new HttpError(404, 'No such endpoint');
  }
  function cleanConfig(kind, c) {
    const s = (v, n = 500) => String(v ?? '').trim().slice(0, n), url = (v) => { const x = s(v); if (x && !/^https?:\/\//i.test(x)) throw new HttpError(400, 'Addresses must start with https://'); return x; };
    const out = { base_url: url(c.base_url), test_path: s(c.test_path, 200) };
    if (kind === 'oauth2') Object.assign(out, { auth_url: url(c.auth_url), token_url: url(c.token_url), client_id: s(c.client_id), scopes: s(c.scopes, 1000), extra_auth_params: s(c.extra_auth_params, 300) });
    if (kind === 'apikey') Object.assign(out, { header: /^[\w-]{1,60}$/.test(s(c.header)) ? s(c.header) : 'Authorization', prefix: s(c.prefix, 30) });
    if (kind === 'basic') out.username = s(c.username, 200);
    if (kind === 'oauth2' && (!out.auth_url || !out.token_url || !out.client_id)) throw new HttpError(400, 'OAuth 2.0 needs the authorization URL, token URL and client ID');
    return out;
  }
  // OAuth 2.0 authorization code flow with PKCE and a one-time state (protects against CSRF and code injection).
  const redirectUri = () => `${ctx.appUrl}/api/connections/callback`;
  function authorize(res, c, me) {
    if (c.kind !== 'oauth2') throw new HttpError(400, 'Only OAuth 2.0 connections are authorized this way');
    const cfg = JSON.parse(c.config), state = crypto.randomBytes(18).toString('base64url'), verifier = crypto.randomBytes(32).toString('base64url');
    db.prepare('DELETE FROM oauth_states WHERE created_at < ?').run(Date.now() - 600e3);
    db.prepare('INSERT INTO oauth_states (state, conn_id, user_id, verifier, created_at) VALUES (?, ?, ?, ?, ?)').run(state, c.id, me.id, verifier, Date.now());
    const u = new URL(cfg.auth_url);
    const q = { response_type: 'code', client_id: cfg.client_id, redirect_uri: redirectUri(), state, code_challenge: crypto.createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256' };
    if (cfg.scopes) q.scope = cfg.scopes;
    for (const [k, v] of Object.entries(q)) u.searchParams.set(k, v);
    for (const pair of String(cfg.extra_auth_params || '').split('&').filter(Boolean)) { const [k, v = ''] = pair.split('='); if (/^[\w.-]+$/.test(k)) u.searchParams.set(k, decodeURIComponent(v)); }
    res.writeHead(302, { Location: u.toString(), 'Cache-Control': 'no-store' }); res.end();
  }
  async function callback(req, res, url, me) {
    const page = (title, msg, ok) => { res.writeHead(ok ? 200 : 400, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'" });
      res.end(`<!doctype html><meta charset="utf-8"><title>${title}</title><body style="font:16px system-ui;max-width:520px;margin:12vh auto;padding:0 16px"><h2>${title}</h2><p>${msg.replace(/[<>&]/g, '')}</p><p><a href="/">Back to AppForge</a></p></body>`); };
    const state = url.searchParams.get('state') || '', st = db.prepare('SELECT * FROM oauth_states WHERE state = ?').get(state);
    if (st) db.prepare('DELETE FROM oauth_states WHERE state = ?').run(state);   // one use only
    if (!st || st.created_at < Date.now() - 600e3) return page('Connection not authorized', 'This sign-in link expired or was already used. Start again from Build → Integrations.', false);
    if (!me || me.id !== st.user_id) return page('Connection not authorized', 'Finish the sign-in in the same browser where you started it.', false);
    if (url.searchParams.get('error')) return page('Connection not authorized', `The service said: ${url.searchParams.get('error')}`, false);
    const c = db.prepare('SELECT * FROM connections WHERE id = ?').get(st.conn_id); if (!c) return page('Connection not authorized', 'The connection was deleted.', false);
    try {
      await tokenRequest(c, JSON.parse(c.config), { grant_type: 'authorization_code', code: url.searchParams.get('code') || '', redirect_uri: redirectUri(), code_verifier: st.verifier });
      ctx.auditLog?.('connection.authorized', { appId: c.app_id, target: c.name });
      return page('Connected', `“${c.name}” is connected. You can close this tab.`, true);
    } catch (e) { db.prepare('UPDATE connections SET last_error = ? WHERE id = ?').run(String(e.message).slice(0, 300), c.id); return page('Connection not authorized', e.message, false); }
  }
  return { handle };
};
