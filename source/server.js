// AppForge server: serves the builder UI, stores apps + records in SQLite, handles users and roles.
// Needs Node 22.13+ (built-in node:sqlite).
// Run: node server.js   Settings: environment variables or config/local.json – see documentation/CONFIGURATION.md
//
// Roles:
//   admin     – everything, plus managing users
//   developer – create/edit/delete apps (forms, reports, workflows, pages) and all their data.
//               Trusted: formulas they write run on the server.
//   user      – only apps an admin shared with them; can view, add and edit records,
//               and delete only records they created. Cannot change app design.
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const https = require('node:https');
const { DatabaseSync } = require('node:sqlite');
const { AsyncLocalStorage } = require('node:async_hooks');
const als = new AsyncLocalStorage(); // per-request context: who is acting (used by the audit trail)
const config = require('./lib/config');
const settings = config.load(__dirname);               // must run before any setting is read
const log = require('./lib/log');
const VERSION = require('./package.json').version || '0.0.0';
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const UPLOAD_DIR = path.join(DATA_DIR, 'uploads');
fs.mkdirSync(UPLOAD_DIR, { recursive: true });
log.init(process.env.LOG_DIR || path.join(DATA_DIR, 'logs'));

const PORT = +process.env.PORT || 5178;
const HOST = process.env.HOST || '127.0.0.1';
// Behind a reverse proxy (nginx, Caddy, IIS…) set TRUST_PROXY=true so the visitor's address and HTTPS come from the
// proxy's X-Forwarded-For / X-Forwarded-Proto headers. Without it those headers are ignored, so they can't be spoofed.
const TRUST_PROXY = process.env.TRUST_PROXY === 'true';
function clientIp(req) {
  if (TRUST_PROXY) { const xff = String(req.headers['x-forwarded-for'] || '').split(',').map((x) => x.trim()).filter(Boolean); if (xff.length) return xff[xff.length - 1]; }
  return req.socket.remoteAddress;
}
const isHttps = (req) => !!req.socket.encrypted || (TRUST_PROXY && String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim() === 'https');
const SESSION_DAYS = 7;
const ROLES = ['admin', 'developer', 'user', 'portal']; // portal = external customer; only sees /portal/:app
const DB_PATH = process.env.DB || path.join(__dirname, 'appforge.db');
const db = new DatabaseSync(DB_PATH);
// SQL functions called by the record-history triggers (lib/audit.js fills in the real ones). They must exist before
// any statement touching `records` is prepared: a database that already has the triggers can't be opened otherwise.
const sqlFns = { af_actor_id: () => null, af_actor_name: () => 'system', af_audit_on: () => 0, af_now: () => Date.now() };
for (const name of Object.keys(sqlFns)) db.function(name, (...a) => sqlFns[name](...a));

db.exec(`
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;
PRAGMA busy_timeout = 5000; -- wait up to 5 s instead of failing when the file is briefly busy (script reader, backups, antivirus)
CREATE TABLE IF NOT EXISTS apps (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  definition TEXT NOT NULL,          -- JSON: forms, reports, workflows, pages
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS records (
  id TEXT PRIMARY KEY,
  app_id TEXT NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
  form_id TEXT NOT NULL,
  data TEXT NOT NULL,                -- JSON: field link name -> value
  created_at INTEGER NOT NULL,
  updated_at INTEGER
);
CREATE INDEX IF NOT EXISTS records_by_form ON records(app_id, form_id, created_at);
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE COLLATE NOCASE,
  name TEXT NOT NULL,
  password TEXT NOT NULL,            -- scrypt: salt:hash (hex)
  role TEXT NOT NULL,
  api_key_hash TEXT UNIQUE,          -- sha256 of the user's API key, if one was generated
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS app_access (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  app_id TEXT NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
  PRIMARY KEY (user_id, app_id)
);
`);
db.exec(`
CREATE TABLE IF NOT EXISTS workflow_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  app_id TEXT NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
  workflow_id TEXT, workflow_name TEXT, record_id TEXT, event TEXT,
  ok INTEGER NOT NULL, detail TEXT, at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS runs_by_app ON workflow_runs(app_id, id);
CREATE TABLE IF NOT EXISTS approvals (
  id TEXT PRIMARY KEY,
  app_id TEXT NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
  process_id TEXT NOT NULL,          -- approval process id inside the app definition
  form_id TEXT NOT NULL,
  record_id TEXT NOT NULL REFERENCES records(id) ON DELETE CASCADE,
  level INTEGER NOT NULL DEFAULT 0,  -- current approval level (0-based)
  status TEXT NOT NULL DEFAULT 'pending', -- pending | approved | rejected
  requested_by TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  history TEXT NOT NULL DEFAULT '[]' -- JSON: [{level, by, decision, comment, at}]
);
CREATE INDEX IF NOT EXISTS approvals_by_status ON approvals(status, created_at);
CREATE INDEX IF NOT EXISTS approvals_by_app ON approvals(app_id, created_at);
CREATE TABLE IF NOT EXISTS schedule_state (
  app_id TEXT NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
  workflow_id TEXT NOT NULL,
  sig TEXT NOT NULL,                 -- schedule settings when next_run_at was computed
  next_run_at INTEGER,               -- repeating schedules only
  last_run_at INTEGER,
  created_at INTEGER NOT NULL,       -- date-based schedules only fire for dates after this
  PRIMARY KEY (app_id, workflow_id)
);
CREATE TABLE IF NOT EXISTS schedule_done (  -- date-based runs already made, so each fires once per date
  workflow_id TEXT NOT NULL,
  record_id TEXT NOT NULL REFERENCES records(id) ON DELETE CASCADE,
  due_at INTEGER NOT NULL,
  PRIMARY KEY (workflow_id, record_id, due_at)
);
CREATE TABLE IF NOT EXISTS emails (  -- outgoing mail queue and log; one row per recipient
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  app_id TEXT,
  kind TEXT NOT NULL,                -- workflow | approval | reset | test
  to_addr TEXT NOT NULL,
  subject TEXT NOT NULL,
  text TEXT NOT NULL,
  html TEXT,
  status TEXT NOT NULL DEFAULT 'queued', -- queued | sent | failed | logged (no mail server set up)
  error TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  next_try_at INTEGER NOT NULL,
  sent_at INTEGER
);
CREATE INDEX IF NOT EXISTS emails_queue ON emails(status, next_try_at);
CREATE INDEX IF NOT EXISTS emails_by_app ON emails(app_id, created_at);
CREATE TABLE IF NOT EXISTS password_resets (
  token_hash TEXT PRIMARY KEY,       -- sha256 of the emailed token; the token itself is never stored
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL,
  used INTEGER NOT NULL DEFAULT 0
);
`);
// Migration for databases created before users existed.
if (!db.prepare('PRAGMA table_info(records)').all().some((c) => c.name === 'created_by'))
  db.exec('ALTER TABLE records ADD COLUMN created_by TEXT');
if (!db.prepare('PRAGMA table_info(users)').all().some((c) => c.name === 'lang'))
  db.exec('ALTER TABLE users ADD COLUMN lang TEXT');   // interface language (#47)
db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(Date.now());

const q = {
  apps: db.prepare('SELECT * FROM apps ORDER BY rowid'),
  appsFor: db.prepare('SELECT apps.* FROM apps JOIN app_access ON app_access.app_id = apps.id WHERE app_access.user_id = ? ORDER BY apps.rowid'),
  app: db.prepare('SELECT * FROM apps WHERE id = ?'),
  upsertApp: db.prepare(`INSERT INTO apps (id, name, definition, updated_at) VALUES (?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET name = excluded.name, definition = excluded.definition, updated_at = excluded.updated_at`),
  delApp: db.prepare('DELETE FROM apps WHERE id = ?'),
  appRecords: db.prepare('SELECT * FROM records WHERE app_id = ? ORDER BY created_at, rowid'),
  formRecords: db.prepare('SELECT * FROM records WHERE app_id = ? AND form_id = ? ORDER BY created_at, rowid LIMIT ? OFFSET ?'),
  formCount: db.prepare('SELECT COUNT(*) AS n FROM records WHERE app_id = ? AND form_id = ?'),
  formCounts: db.prepare('SELECT form_id, COUNT(*) AS n FROM records WHERE app_id = ? GROUP BY form_id'),
  record: db.prepare('SELECT * FROM records WHERE id = ? AND app_id = ? AND form_id = ?'),
  recordAny: db.prepare('SELECT * FROM records WHERE id = ?'),
  upsertRec: db.prepare(`INSERT INTO records (id, app_id, form_id, data, created_at, updated_at, created_by) VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET form_id = excluded.form_id, data = excluded.data, updated_at = excluded.updated_at
    WHERE records.app_id = excluded.app_id`),
  delRec: db.prepare('DELETE FROM records WHERE id = ? AND app_id = ?'),

  userCount: db.prepare('SELECT COUNT(*) AS n FROM users'),
  adminCount: db.prepare("SELECT COUNT(*) AS n FROM users WHERE role = 'admin'"),
  users: db.prepare('SELECT * FROM users ORDER BY created_at'),
  user: db.prepare('SELECT * FROM users WHERE id = ?'),
  userByEmail: db.prepare('SELECT * FROM users WHERE email = ?'),
  firstAdmin: db.prepare("SELECT * FROM users WHERE role = 'admin' ORDER BY created_at, rowid LIMIT 1"),   // automatic sign-in
  userByKey: db.prepare('SELECT * FROM users WHERE api_key_hash = ?'),
  insertUser: db.prepare('INSERT INTO users (id, email, name, password, role, created_at) VALUES (?, ?, ?, ?, ?, ?)'),
  updateUser: db.prepare('UPDATE users SET email = ?, name = ?, role = ? WHERE id = ?'),
  setPassword: db.prepare('UPDATE users SET password = ? WHERE id = ?'),
  setApiKey: db.prepare('UPDATE users SET api_key_hash = ? WHERE id = ?'),
  delUser: db.prepare('DELETE FROM users WHERE id = ?'),
  access: db.prepare('SELECT app_id FROM app_access WHERE user_id = ?'),
  hasAccess: db.prepare('SELECT 1 FROM app_access WHERE user_id = ? AND app_id = ?'),
  clearAccess: db.prepare('DELETE FROM app_access WHERE user_id = ?'),
  grant: db.prepare('INSERT OR IGNORE INTO app_access (user_id, app_id) VALUES (?, ?)'),
  newSession: db.prepare('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)'),
  session: db.prepare('SELECT * FROM sessions WHERE token_hash = ? AND expires_at > ?'),
  delSession: db.prepare('DELETE FROM sessions WHERE token_hash = ?'),
  delUserSessions: db.prepare('DELETE FROM sessions WHERE user_id = ? AND token_hash != ?'),
  logRun: db.prepare('INSERT INTO workflow_runs (app_id, workflow_id, workflow_name, record_id, event, ok, detail, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'),
  runs: db.prepare('SELECT * FROM workflow_runs WHERE app_id = ? ORDER BY id DESC LIMIT ?'),
  newApproval: db.prepare('INSERT INTO approvals (id, app_id, process_id, form_id, record_id, requested_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'),
  approval: db.prepare('SELECT * FROM approvals WHERE id = ?'),
  appApprovals: db.prepare('SELECT * FROM approvals WHERE app_id = ? ORDER BY created_at, rowid'),
  recordApproval: db.prepare('SELECT * FROM approvals WHERE record_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1'),
  pendingApprovals: db.prepare("SELECT * FROM approvals WHERE status = 'pending' ORDER BY created_at LIMIT 500"),
  myApprovals: db.prepare('SELECT * FROM approvals WHERE requested_by = ? OR history LIKE ? ORDER BY updated_at DESC LIMIT 30'),
  updateApproval: db.prepare('UPDATE approvals SET level = ?, status = ?, history = ?, updated_at = ? WHERE id = ?'),
  people: db.prepare("SELECT id, name, email, role FROM users WHERE role != 'portal' ORDER BY name"),
  schedState: db.prepare('SELECT * FROM schedule_state WHERE app_id = ? AND workflow_id = ?'),
  appSchedStates: db.prepare('SELECT * FROM schedule_state WHERE app_id = ?'),
  putSched: db.prepare(`INSERT INTO schedule_state (app_id, workflow_id, sig, next_run_at, last_run_at, created_at) VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(app_id, workflow_id) DO UPDATE SET sig = excluded.sig, next_run_at = excluded.next_run_at, created_at = excluded.created_at`),
  setSchedRun: db.prepare('UPDATE schedule_state SET next_run_at = ?, last_run_at = ? WHERE app_id = ? AND workflow_id = ?'),
  schedDone: db.prepare('SELECT 1 FROM schedule_done WHERE workflow_id = ? AND record_id = ? AND due_at = ?'),
  markDone: db.prepare('INSERT OR IGNORE INTO schedule_done (workflow_id, record_id, due_at) VALUES (?, ?, ?)'),
  insertEmail: db.prepare('INSERT INTO emails (app_id, kind, to_addr, subject, text, html, created_at, next_try_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'),
  dueEmails: db.prepare("SELECT * FROM emails WHERE status = 'queued' AND next_try_at <= ? ORDER BY id LIMIT ?"),
  markEmail: db.prepare('UPDATE emails SET status = ?, error = ?, attempts = ?, next_try_at = ?, sent_at = ? WHERE id = ?'),
  redactEmail: db.prepare("UPDATE emails SET text = '(reset link removed after sending)', html = NULL WHERE id = ?"),
  emailLog: db.prepare('SELECT id, app_id, kind, to_addr, subject, status, error, attempts, created_at, sent_at, CASE WHEN kind = \'reset\' THEN NULL ELSE text END AS text FROM emails ORDER BY id DESC LIMIT ?'),
  emailById: db.prepare('SELECT * FROM emails WHERE id = ?'),
  retryEmail: db.prepare("UPDATE emails SET status = 'queued', error = NULL, attempts = 0, next_try_at = ? WHERE id = ?"),
  appEmailsSince: db.prepare('SELECT COUNT(*) AS n FROM emails WHERE app_id = ? AND created_at > ?'),
  newReset: db.prepare('INSERT INTO password_resets (token_hash, user_id, expires_at) VALUES (?, ?, ?)'),
  reset: db.prepare('SELECT * FROM password_resets WHERE token_hash = ?'),
  useResets: db.prepare('UPDATE password_resets SET used = 1 WHERE user_id = ?'),
  pruneRuns: db.prepare('DELETE FROM workflow_runs WHERE app_id = ? AND id <= (SELECT id FROM workflow_runs WHERE app_id = ? ORDER BY id DESC LIMIT 1 OFFSET 1000)'),
};

class HttpError extends Error { constructor(status, msg) { super(msg); this.status = status; } }
const tx = (fn) => { db.exec('BEGIN'); try { const r = fn(); db.exec('COMMIT'); return r; } catch (e) { db.exec('ROLLBACK'); throw e; } };
const newId = () => crypto.randomBytes(5).toString('hex');
const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');
const recOut = (r) => ({ id: r.id, createdAt: r.created_at, updatedAt: r.updated_at ?? undefined, createdBy: r.created_by ?? undefined, data: JSON.parse(r.data) });

// ---------- passwords, sessions, permissions ----------
function hashPassword(pw) {
  const salt = crypto.randomBytes(16);
  return salt.toString('hex') + ':' + crypto.scryptSync(pw, salt, 64).toString('hex');
}
function checkPassword(pw, stored) {
  const [salt, hash] = String(stored || '').split(':');
  if (!salt || !/^[0-9a-f]{128}$/.test(hash || '')) return false;   // e.g. single-sign-on accounts have no password (#37)
  const got = crypto.scryptSync(pw, Buffer.from(salt, 'hex'), 64);
  return crypto.timingSafeEqual(got, Buffer.from(hash, 'hex'));
}
function validPassword(pw) { if (typeof pw !== 'string' || pw.length < 8) throw new HttpError(400, 'Password must be at least 8 characters'); }
function validUser(b, partial) {
  if (!partial || 'email' in b) if (!/^\S+@\S+\.\S+$/.test(b.email || '')) throw new HttpError(400, 'Enter a valid email');
  if (!partial || 'name' in b) if (!String(b.name || '').trim()) throw new HttpError(400, 'Name is required');
  if (!partial || 'role' in b) if (!ROLES.includes(b.role)) throw new HttpError(400, 'Role must be admin, developer, user or portal');
}
const userOut = (u) => ({ id: u.id, email: u.email, name: u.name, role: u.role, lang: u.lang || null, twoFactor: !!ctx.auth2?.has2fa(u.id), hasApiKey: !!u.api_key_hash, createdAt: u.created_at, apps: q.access.all(u.id).map((r) => r.app_id) });

function cookies(req) { return Object.fromEntries((req.headers.cookie || '').split(';').map((c) => c.trim().split('=')).filter((p) => p[0]).map(([k, ...v]) => [k, v.join('=')])); }
function startSession(req, res, user) {
  const token = crypto.randomBytes(32).toString('hex');
  q.newSession.run(sha256(token), user.id, Date.now() + SESSION_DAYS * 864e5);
  const secure = isHttps(req) ? '; Secure' : '';
  res.setHeader('Set-Cookie', `af_session=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${SESSION_DAYS * 86400}${secure}`);
  return token;
}
function currentUser(req) {
  const auth = req.headers.authorization || '';
  if (auth.startsWith('Bearer ')) { const u = q.userByKey.get(sha256(auth.slice(7).trim())); if (!u) throw new HttpError(401, 'Invalid API key'); req.viaKey = true; return u; }
  const tok = cookies(req).af_session;
  const s = tok && q.session.get(sha256(tok), Date.now());
  if (!s) return autoUser(req);
  req.sessionHash = s.token_hash;
  return q.user.get(s.user_id);
}
// Automatic sign-in on this computer (AUTO_LOGIN, see lib/config.js). A request with no session is treated as the
// local admin (or the AUTO_LOGIN account) only when it comes from this machine AND is addressed to localhost /
// 127.0.0.1 – so never from another device, never through a proxy (auto sign-in is off with TRUST_PROXY), and never
// for a web page that points its own host name at this machine (DNS rebinding). Not for portal accounts, and not for
// an account with two-step sign-in (that person asked for a second factor).
const AUTO_LOGIN = config.autoLogin();
const LOOPBACK_IPS = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);
const LOCAL_HOST_NAMES = new Set(['localhost', '127.0.0.1', '::1']);
function autoUser(req) {
  if (!AUTO_LOGIN || !LOOPBACK_IPS.has(req.socket.remoteAddress)) return null;
  const host = String(req.headers.host || '').toLowerCase().replace(/:\d+$/, '').replace(/^\[(.*)\]$/, '$1');
  if (!LOCAL_HOST_NAMES.has(host)) return null;
  const u = AUTO_LOGIN === 'admin' ? q.firstAdmin.get() : q.userByEmail.get(AUTO_LOGIN);
  if (!u || u.role === 'portal' || ctx.auth2?.has2fa?.(u.id)) return null;
  req.autoLogin = true;
  return u;
}
const canBuild = (u) => u.role === 'admin' || u.role === 'developer';
const canSeeApp = (u, appId) => canBuild(u) || (u.role === 'user' && !!q.hasAccess.get(u.id, appId));
function need(cond, msg = 'You do not have permission to do that') { if (!cond) throw new HttpError(403, msg); }

// Simple brute-force protection: 10 failed logins per IP+email locks that pair for 15 minutes.
const failures = new Map();
function loginGuard(key) { const f = failures.get(key); if (f && f.n >= 10 && f.until > Date.now()) throw new HttpError(429, 'Too many attempts. Try again in 15 minutes.'); }
const limits = new Map(); // key -> timestamps of recent requests
function rateLimit(key, max, ms, msg) {
  const now = Date.now(), recent = (limits.get(key) || []).filter((t) => t > now - ms);
  if (recent.length >= max) throw new HttpError(429, msg);
  limits.set(key, [...recent, now]);
}
function loginFailed(key) { const f = failures.get(key) || { n: 0 }; f.n++; f.until = Date.now() + 15 * 60e3; failures.set(key, f); }

// ---------- apps and records ----------
const approvalLevels = (p) => (p?.levels || []).filter((l) => l.length);
function apOut(row, def) {
  const p = (def.approvals || []).find((x) => x.id === row.process_id);
  return { id: row.id, status: row.status, level: row.level, levels: approvalLevels(p).length, process: p ? p.name : '(deleted process)' };
}
// Forms with more records than LARGE_FORM_THRESHOLD are not sent with the app (#45): app.large[formId] = true,
// and the browser asks the server for pages, totals and groups instead (lib/query.js).
function fullApp(row) {
  const app = { ...JSON.parse(row.definition), id: row.id, name: row.name, records: {}, large: {} };
  if (row.publishing) { app.env = row.env || 'draft'; if (row.version) app.version = row.version; }
  const byId = new Map();
  for (const f of app.forms || []) app.records[f.id] = [];
  const big = q.formCounts.all(row.id).filter((c) => c.n > ctx.query.THRESHOLD && (app.forms || []).some((f) => f.id === c.form_id)).map((c) => c.form_id);
  for (const id of big) app.large[id] = true;
  const recs = big.length ? db.prepare(`SELECT * FROM records WHERE app_id = ? AND form_id NOT IN (${big.map(() => '?').join(',')}) ORDER BY created_at, rowid`).all(row.id, ...big) : q.appRecords.all(row.id);
  for (const r of recs) { const o = recOut(r); byId.set(o.id, o); (app.records[r.form_id] ||= []).push(o); }
  for (const a of q.appApprovals.all(row.id)) { const o = byId.get(a.record_id); if (o) o.approval = apOut(a, app); } // latest request wins
  return app;
}
function withApproval(rec, def) { const a = q.recordApproval.get(rec.id); if (a) rec.approval = apOut(a, def); return rec; }
const NUMERIC = ['number', 'decimal', 'currency', 'rating'];
const isEmpty = (v) => v === '' || v == null || (Array.isArray(v) && !v.length);
// Links in URL fields are rendered as clickable; only web and mail links are allowed (no javascript:, data:…).
const SAFE_URL = /^(https?:\/\/|mailto:)/i;
// Checks and normalises one value for its field type; throws a 400 with a readable message.
function cleanValue(f, v) {
  if (ctx.fieldTypes?.has(f.type)) return ctx.cleanFieldValue(f, v);   // file, image, subform, richtext, signature, address (lib/fields.js)
  if (NUMERIC.includes(f.type) && v !== '' && v != null) { v = Number(v); if (Number.isNaN(v)) throw new HttpError(400, `${f.label} must be a number`); }
  if (f.type === 'checkbox') v = v === true || v === 'true';
  if (f.type === 'multiselect') v = [].concat(v ?? []);
  if (f.type === 'email' && v && !/^\S+@\S+\.\S+$/.test(v)) throw new HttpError(400, `${f.label} must be a valid email`);
  if (f.type === 'url' && v && !SAFE_URL.test(String(v).trim())) throw new HttpError(400, `${f.label} must be a web address starting with http:// or https://`);
  return v;
}
// For the REST API and the portal: `input` may be partial. `defaults` fills field defaults on new records.
function cleanData(form, input, existing = {}, { defaults = false } = {}) {
  const data = { ...existing };
  for (const f of form.fields) {
    if (f.type === 'formula') continue;
    if (f.name in input) data[f.name] = cleanValue(f, input[f.name]);
    else if (defaults && !isEmpty(f.default) && isEmpty(data[f.name])) data[f.name] = cleanValue(f, coerce(f, f.default));
  }
  for (const f of form.fields) if (f.required && f.type !== 'formula' && isEmpty(data[f.name])) throw new HttpError(400, `${f.label} is mandatory`);
  computeFormulas(form, data);
  return data;
}
// For the builder's sync. Keys that aren't fields are dropped and formulas are recomputed here (never trusted
// from the browser). On an edit, fields not sent keep their current value (send '' to clear one). New records
// must have every mandatory field; an edit may leave one empty only if it was already empty (e.g. added later).
function cleanSync(form, input, prev) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new HttpError(400, `${form.name}: record data must be an object`);
  try {
    const data = {};
    for (const f of form.fields) {
      if (f.type === 'formula') continue;
      if (f.name in input) data[f.name] = cleanValue(f, input[f.name]);
      else if (prev && f.name in prev) data[f.name] = prev[f.name];          // edit: fields not sent keep their value
      else if (!prev && !isEmpty(f.default)) data[f.name] = cleanValue(f, coerce(f, f.default));
    }
    for (const f of form.fields)
      if (f.required && f.type !== 'formula' && isEmpty(data[f.name]) && (!prev || !isEmpty(prev[f.name]))) throw new HttpError(400, `${f.label} is mandatory`);
    computeFormulas(form, data);
    return data;
  } catch (e) { throw e instanceof HttpError ? new HttpError(400, `${form.name}: ${e.message}`) : e; }
}
const sameData = (a, b) => { const keys = new Set([...Object.keys(a), ...Object.keys(b || {})]); for (const k of keys) if (JSON.stringify(a[k]) !== JSON.stringify(b?.[k])) return false; return true; };
// Formulas use AppForge's own expression language (public/formula.js): it can only compute values, never run
// code, so a formula can't reach the server or other users' browsers. Same engine in the browser.
const Formula = require('./public/formula.js');
function computeFormulas(form, data) {
  const vals = {};
  for (const f of form.fields) { const v = data[f.name]; vals[f.name] = v !== '' && v != null && typeof v !== 'boolean' && !Array.isArray(v) && !Number.isNaN(Number(v)) ? Number(v) : v; }
  for (const f of form.fields.filter((x) => x.type === 'formula' && x.formula)) data[f.name] = vals[f.name] = Formula.evaluate(f.formula, vals);
}

// ---------- email ----------
// Settings come from the environment, so no mail password is ever stored in the database:
//   SMTP_HOST, SMTP_PORT (587), SMTP_SECURE (true for port 465), SMTP_USER, SMTP_PASS,
//   MAIL_FROM ("AppForge <no-reply@example.com>"), APP_URL (the address people open AppForge at, for links).
// Without SMTP_HOST, emails are still queued and shown in the admin Email log, marked "logged" instead of sent.
const MAIL = {
  host: process.env.SMTP_HOST || '', port: +process.env.SMTP_PORT || 587, secure: process.env.SMTP_SECURE === 'true',
  user: process.env.SMTP_USER || '', pass: process.env.SMTP_PASS || '', from: process.env.MAIL_FROM || 'AppForge <no-reply@localhost>',
};
const APP_URL = (process.env.APP_URL || `http://${HOST === '0.0.0.0' ? 'localhost' : HOST}:${PORT}`).replace(/\/+$/, '');
const EMAIL_RE = /^[^\s@<>()",;:]+@[^\s@<>()",;:]+\.[^\s@<>()",;:]+$/;
const MAX_RECIPIENTS = 20, APP_EMAILS_PER_HOUR = 500;
let transport;
function mailer() {
  if (!MAIL.host) return null;
  if (!transport) {
    const nodemailer = require('nodemailer');
    transport = nodemailer.createTransport({ host: MAIL.host, port: MAIL.port, secure: MAIL.secure, auth: MAIL.user ? { user: MAIL.user, pass: MAIL.pass } : undefined, connectionTimeout: 15e3, greetingTimeout: 15e3, socketTimeout: 30e3 });
  }
  return transport;
}
const htmlEsc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const htmlWrap = (bodyHtml, footer) => `<div style="font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;font-size:15px;line-height:1.5;color:#1c2230;max-width:560px">${bodyHtml}<hr style="border:0;border-top:1px solid #e3e6eb;margin:24px 0 8px"><div style="font-size:12px;color:#667085">${htmlEsc(footer)}</div></div>`;
const linkify = (s) => htmlEsc(s).replace(/\n/g, '<br>').replace(/(https?:\/\/[^\s<]+)/g, '<a href="$1">$1</a>');

// Queues one email per valid, distinct recipient (inside the caller's transaction when there is one).
function queueEmail({ appId = null, kind, to, subject, text, footer = 'Sent by AppForge', attach = null }) {
  const list = [...new Set([].concat(to).map((x) => String(x || '').trim().toLowerCase()).filter((x) => EMAIL_RE.test(x)))];
  if (!list.length) return 0;
  if (list.length > MAX_RECIPIENTS) throw new Error(`Too many recipients (${list.length}); the limit is ${MAX_RECIPIENTS}`);
  if (appId && kind === 'workflow' && q.appEmailsSince.get(appId, Date.now() - 3600e3).n + list.length > APP_EMAILS_PER_HOUR)
    throw new Error(`This app reached its limit of ${APP_EMAILS_PER_HOUR} emails per hour`);
  const subj = String(subject || '(no subject)').replace(/[\r\n]+/g, ' ').slice(0, 250), now = Date.now();
  const html = htmlWrap(linkify(text), footer);
  for (const addr of list) {
    const info = q.insertEmail.run(appId, kind, addr, subj, String(text), html, now, now);
    if (attach) db.prepare('UPDATE emails SET attach = ? WHERE id = ?').run(JSON.stringify(attach), info.lastInsertRowid);   // e.g. a record PDF (#46)
  }
  return list.length;
}
let mailBusy = false;
async function processMail() {
  if (mailBusy) return;
  mailBusy = true;
  try {
    for (const e of q.dueEmails.all(Date.now(), 25)) {
      let t;
      try { t = mailer(); } catch (err) { q.markEmail.run('failed', 'Mail sender could not load: ' + err.message, e.attempts, e.next_try_at, null, e.id); continue; }
      if (!t) { q.markEmail.run('logged', 'Email isn\'t set up on this server (no SMTP_HOST), so it was logged instead of sent', e.attempts, e.next_try_at, null, e.id); continue; }
      try {
        // Attachments are made when sending (a record PDF shows the record as it is now). If one can't be made –
        // e.g. the record was deleted – the email still goes, with a line saying so.
        let attachments, text = e.text, html = e.html;
        if (e.attach) {
          try { attachments = await ctx.emailAttachments(e.app_id, JSON.parse(e.attach)); }
          catch (err) { text += `\n\n(The PDF attachment could not be created: ${err.message})`; html = null; }
        }
        await t.sendMail({ from: MAIL.from, to: e.to_addr, subject: e.subject, text, html: html || undefined, attachments });
        q.markEmail.run('sent', null, e.attempts + 1, e.next_try_at, Date.now(), e.id);
        if (e.kind === 'reset') q.redactEmail.run(e.id); // don't keep a working reset link in the log
      } catch (err) {
        const a = e.attempts + 1; // retry after 2, 4 minutes, then give up
        q.markEmail.run(a >= 3 ? 'failed' : 'queued', String(err.message).slice(0, 300), a, Date.now() + 2 ** a * 60e3, null, e.id);
      }
    }
  } catch (err) { log.error('mail queue failed', { err }); } finally { mailBusy = false; }
}
const kickMail = () => setImmediate(processMail);
setInterval(processMail, 30e3).unref();
setTimeout(processMail, 2000).unref();

// Text for one field value in an email (lookups show the referenced record's name).
function fieldText(def, f, v) {
  if (v == null || v === '') return '';
  if (f?.type === 'lookup') {
    const r = q.recordAny.get(String(v)), tf = (def.forms || []).find((x) => x.id === f.lookupForm)?.fields.find((x) => x.type !== 'lookup');
    return r && tf ? String(JSON.parse(r.data)[tf.name] ?? '') : '';
  }
  if (f?.type === 'checkbox') return v ? 'Yes' : 'No';
  // Messages and emails show money in the app's currency (#47) and newer field types as readable text (#34)
  if (f?.type === 'currency' && Number.isFinite(Number(v))) { const r = { locale: '', currency: 'INR', ...(def.region || {}) }; try { return new Intl.NumberFormat(r.locale || 'en-IN', { style: 'currency', currency: r.currency }).format(Number(v)); } catch { return String(v); } }
  if (f?.type === 'richtext') return require('./public/richtext.js').toText(v);
  if (f?.type === 'address' && typeof v === 'object') return ['street', 'city', 'state', 'postal', 'country'].map((k) => v[k]).filter(Boolean).join(', ');
  if ((f?.type === 'file' || f?.type === 'image') && typeof v === 'object') return v.name || '';
  if (f?.type === 'signature') return 'Signed';
  if (f?.type === 'subform') return `${Array.isArray(v) ? v.length : 0} rows`;
  return Array.isArray(v) ? v.join(', ') : String(v);
}
// Replaces {{Field_name}} (or {{Field label}}), {{app}}, {{form}} and {{link}} in a template.
function fillTemplate(tpl, { def, form, rec, appName }) {
  return String(tpl || '').replace(/\{\{\s*([^}]+?)\s*\}\}/g, (all, key) => {
    if (key === 'app') return appName || '';
    if (key === 'form') return form?.name || '';
    if (key === 'link') return APP_URL + '/';
    const f = form?.fields.find((x) => x.name === key || x.label === key);
    return f ? fieldText(def, f, rec?.data?.[f.name]) : all;
  });
}
const recordSummary = (def, form, rec) => form.fields.slice(0, 8).map((f) => `${f.label}: ${fieldText(def, f, rec.data[f.name]) || '–'}`).join('\n');
// "a@x.com, $Email, @creator" -> addresses. $Field reads an email field of the record; @creator is whoever created it.
function resolveRecipients(spec, form, rec) {
  return String(spec || '').split(/[\s,;]+/).filter(Boolean).map((t) => {
    if (t === '@creator') return rec.createdBy ? q.user.get(rec.createdBy)?.email : null;
    if (t.startsWith('$')) { const f = form.fields.find((x) => x.name === t.slice(1)); return f ? String(rec.data[f.name] ?? '') : null; }
    return t;
  }).filter((x) => x && EMAIL_RE.test(String(x).trim()));
}
// Approval emails: approvers when a step is waiting for them, the requester when it's decided.
function approvalEmails(appId, def, p, form, rec, { level, status, requestedBy, comment, decidedBy }) {
  // In-app + push notifications (#49) – independent of the email setting
  if (form && rec) {
    if (status === 'pending') ctx.notify?.({ userIds: approvalLevels(p)[level] || [], appId, title: `Approval needed: ${p.name}`, body: `${form.name}: ${recordSummary(def, form, rec).split('\n').slice(0, 3).join(' · ')}`, link: { page: 'inbox' } });
    else ctx.notify?.({ userIds: [requestedBy], appId, title: `${p.name}: ${status}`, body: `Your request in ${form.name} was ${status}${decidedBy ? ` by ${decidedBy}` : ''}.${comment ? ' “' + comment + '”' : ''}`, link: { appId, formId: form.id, recordId: rec.id } });
  }
  if (p.notify === false || !form || !rec) return;
  const appName = q.app.get(appId)?.name || 'AppForge', footer = `Sent by ${appName} (AppForge)`;
  const summary = recordSummary(def, form, rec);
  if (status === 'pending') {
    const approvers = (approvalLevels(p)[level] || []).map((id) => q.user.get(id)).filter(Boolean);
    const who = q.user.get(requestedBy)?.name || 'Someone';
    queueEmail({ appId, kind: 'approval', to: approvers.map((u) => u.email), footer,
      subject: `Approval needed: ${p.name}`,
      text: `${who} added a new record to ${form.name} that needs your approval${approvalLevels(p).length > 1 ? ` (step ${level + 1} of ${approvalLevels(p).length})` : ''}.\n\n${summary}\n\nApprove or reject it under "My approvals":\n${APP_URL}/` });
  } else {
    const requester = q.user.get(requestedBy);
    if (!requester) return;
    const where = requester.role === 'portal' ? `${APP_URL}/portal/${encodeURIComponent(appId)}` : `${APP_URL}/`;
    queueEmail({ appId, kind: 'approval', to: requester.email, footer,
      subject: `${p.name}: ${status}`,
      text: `Your request in ${form.name} was ${status}${decidedBy ? ` by ${decidedBy}` : ''}.${comment ? `\n\nComment: ${comment}` : ''}\n\n${summary}\n\n${where}` });
  }
}

// ---------- webhooks ----------
// SSRF-protected outgoing HTTP lives in lib/netguard.js (shared with the script workers).
const { isPrivateIp, guardedLookup, postWebhook } = require('./lib/netguard');

// ---------- workflows: run on the server for every create / edit / delete ----------
function matches(c, data) {
  if (!c || !c.field) return true;
  const v = data[c.field], w = c.value, n = Number(v), m = Number(w);
  switch (c.op) {
    case '=': return String(v) == w; case '!=': return String(v) != w;
    case '>': return n > m; case '<': return n < m; case '>=': return n >= m; case '<=': return n <= m;
    case 'contains': return String(v ?? '').toLowerCase().includes(String(w).toLowerCase());
    case 'empty': return v == null || v === ''; case 'not empty': return !(v == null || v === '');
  }
  return true;
}
function coerce(f, v) {
  if (!f || Array.isArray(v)) return v;
  if (f.type === 'checkbox') return v === true || v === 'true';
  if (NUMERIC.includes(f.type)) return v === '' || v == null ? '' : Number(v);
  if (f.type === 'multiselect') return String(v ?? '').split(';').map((s) => s.trim()).filter(Boolean);
  return v;
}
const logRun = (appId, wf, recId, event, ok, detail) => q.logRun.run(appId, wf.id ?? null, wf.name ?? null, recId ?? null, event, ok ? 1 : 0, String(detail || '').slice(0, 500), Date.now());

class WorkflowRun {
  constructor(appId, def, me) { Object.assign(this, { appId, def, me, messages: [], changed: new Map(), hooks: [], after: [], extra: [] }); }
  form(idOrName) { return (this.def.forms || []).find((f) => f.id === idOrName || f.name === idOrName); }
  appName() { return this._appName ??= q.app.get(this.appId)?.name || 'AppForge'; }
  // rec: {id, createdAt, updatedAt, createdBy, data}; event: 'create' | 'edit' | 'delete'
  fire(form, rec, event, depth = 0) {
    for (const wf of this.def.workflows || []) {
      if (wf.formId !== form.id || wf.enabled === false) continue;
      if (!(wf.event === event || (wf.event === 'both' && event !== 'delete'))) continue;
      if (!matches(wf.cond, rec.data)) continue;
      this.runActions(form, rec, wf, wf.actions, event, depth);
    }
    if (event === 'create') this.requestApprovals(form, rec);
  }
  // New records that match an approval process's condition wait for approval, starting at level 1.
  requestApprovals(form, rec) {
    for (const p of this.def.approvals || []) {
      const levels = (p.levels || []).filter((l) => l.length);
      if (p.formId !== form.id || p.enabled === false || !levels.length || !matches(p.cond, rec.data)) continue;
      const id = newId(), now = Date.now();
      q.newApproval.run(id, this.appId, p.id, form.id, rec.id, this.me.id, now, now);
      rec.approval = { id, status: 'pending', process: p.name, level: 0, levels: levels.length };
      this.changed.set(rec.id, { rec, formId: form.id });
      this.messages.push(`Sent for approval: ${p.name}`);
      logRun(this.appId, { id: p.id, name: p.name }, rec.id, 'create', true, 'approval requested');
      try { approvalEmails(this.appId, this.def, p, form, rec, { level: 0, status: 'pending', requestedBy: this.me.id }); }
      catch (e) { logRun(this.appId, { id: p.id, name: p.name }, rec.id, 'create', false, 'approval email: ' + e.message); }
    }
  }
  // Runs one action list (a workflow's, or an approval's on-approve / on-reject list) against a record.
  runActions(form, rec, wf, actions, event, depth = 0) {
      const notes = []; let dirty = false;
      try {
        for (const ac of actions || []) {
          if (ac.type === 'set' && event !== 'delete') {
            rec.data[ac.field] = coerce(form.fields.find((x) => x.name === ac.field), ac.value); dirty = true; notes.push(`set ${ac.field}`);
          } else if (ac.type === 'alert') {
            this.messages.push(String(ac.message ?? ''));
          } else if (ac.type === 'script') {
            // Scripts run in the QuickJS sandbox (lib/scripting.js), never in Node itself.
            if (ac.after) {
              if (rec.id) this.after.push({ code: String(ac.code || ''), form, recId: rec.id, wf, event });
              notes.push('script will run after save');
            } else {
              const out = ctx.scripting.runSync({ code: String(ac.code || ''), record: rec.data, appId: this.appId, def: this.def });
              this.messages.push(...out.messages);
              if (out.error) throw new Error(`script error${out.error.line ? ` on line ${out.error.line}` : ''}: ${out.error.message}`);
              if (event !== 'delete' && JSON.stringify(out.record) !== JSON.stringify(rec.data)) { rec.data = out.record; dirty = true; }
              notes.push('script ran');
            }
          } else if (ac.type === 'create') {
            const t = this.form(ac.formId);
            if (!t) throw new Error('Target form for "create record" no longer exists');
            const d = {};
            for (const line of String(ac.map || '').split('\n')) {
              const i = line.indexOf('='); if (i < 0) continue;
              const k = line.slice(0, i).trim(), src = line.slice(i + 1).trim(); if (!k) continue;
              d[k] = coerce(t.fields.find((x) => x.name === k), src.startsWith('$') ? rec.data[src.slice(1)] : src);
            }
            computeFormulas(t, d);
            const nr = { id: newId(), createdAt: Date.now(), createdBy: this.me.id, data: d };
            q.upsertRec.run(nr.id, this.appId, t.id, JSON.stringify(d), nr.createdAt, null, this.me.id);
            this.changed.set(nr.id, { rec: nr, formId: t.id });
            notes.push(`created ${t.name} record`);
            if (depth < 3) this.fire(t, nr, 'create', depth + 1); else notes.push('nested workflows stopped at depth 3');
          } else if (ac.type === 'webhook') {
            if (!/^https?:\/\//i.test(ac.url || '')) throw new Error('Webhook URL must start with http:// or https://');
            this.hooks.push({ url: ac.url, wf, event, form, rec }); // sent after the transaction commits
            notes.push('webhook queued');
          } else if (ac.type === 'email') {
            const to = resolveRecipients(ac.to, form, rec);
            if (!to.length) throw new Error(`No valid email address in "${ac.to || ''}" for this record`);
            const appName = this.appName(), ctx = { def: this.def, form, rec, appName };
            const n = queueEmail({ appId: this.appId, kind: 'workflow', to, footer: `Sent by ${appName} (AppForge) – workflow "${wf.name}"`,
              subject: fillTemplate(ac.subject, ctx), text: fillTemplate(ac.body, ctx),
              attach: ac.attachPdf && rec.id ? [{ kind: 'record-pdf', formId: form.id, recordId: rec.id, template: ac.attachPdf }] : null });
            notes.push(`email queued to ${n} recipient(s)`);
          } else if (ctx.extraActions?.[ac.type]) {
            // Connector actions (#33: Slack, Teams, Call an API) – sent after the save, like webhooks
            this.extra.push({ ac, wf, event, form, rec, appId: this.appId, def: this.def, appName: this.appName(), me: this.me });
            notes.push(`${ac.type} queued`);
          }
        }
        if (event === 'delete' || !rec.id) dirty = false; // "once" schedules run without a record
        if (dirty) {
          computeFormulas(form, rec.data);
          q.upsertRec.run(rec.id, this.appId, form.id, JSON.stringify(rec.data), rec.createdAt, rec.updatedAt ?? null, rec.createdBy ?? this.me.id);
          this.changed.set(rec.id, { rec, formId: form.id });
        }
        logRun(this.appId, wf, rec.id, event, true, notes.join('; ') || 'ok');
      } catch (e) {
        logRun(this.appId, wf, rec.id, event, false, e.message);
        this.messages.push(`Workflow "${wf.name}" failed: ${e.message}`);
      }
  }
  changedRecords() { return [...this.changed.values()].map(({ rec, formId }) => ({ ...ctx.perms.outRec(this.me, this.def, this.appId, formId, rec), formId })); }
  // Call after COMMIT: webhooks are fire-and-forget and never hold the database transaction open.
  finish() {
    kickMail(); // emails queued during the transaction go out now
    // "After save" scripts: may call external services, so they run outside the save; their record changes are
    // saved afterwards in their own step (and appear in the record history like any other change).
    if (this.after.length) (async () => {
      for (const a of this.after) {
        const recRow = q.recordAny.get(a.recId); if (!recRow) continue;
        const before = JSON.parse(recRow.data);
        const out = await ctx.scripting.runAsync({ code: a.code, record: before, appId: this.appId, def: this.def });
        const calls = out.http.map((h) => `${h.method} ${h.url} → ${h.status ?? h.error}`).join('; ');
        if (out.error) { logRun(this.appId, a.wf, a.recId, a.event, false, `after-save script error${out.error.line ? ` on line ${out.error.line}` : ''}: ${out.error.message}${calls ? ' · ' + calls : ''}`); continue; }
        try {
          if (a.event !== 'delete' && JSON.stringify(out.record) !== JSON.stringify(before)) {
            const cur = q.recordAny.get(a.recId); if (!cur) continue;
            const data = cleanSync(a.form, out.record, JSON.parse(cur.data));
            q.upsertRec.run(a.recId, this.appId, a.form.id, JSON.stringify(data), cur.created_at, Date.now(), cur.created_by);
          }
          logRun(this.appId, a.wf, a.recId, a.event, true, `after-save script ran${calls ? ' · ' + calls : ''}${out.messages.length ? ' · ' + out.messages.join(' · ') : ''}`);
        } catch (e) { logRun(this.appId, a.wf, a.recId, a.event, false, 'after-save script could not save: ' + e.message); }
      }
    })().catch((e) => log.error('after-save scripts failed', { err: e }));
    for (const x of this.extra) {
      ctx.extraActions[x.ac.type](x)
        .then((detail) => logRun(this.appId, x.wf, x.rec.id, x.event, true, detail))
        .catch((e) => logRun(this.appId, x.wf, x.rec.id, x.event, false, `${x.ac.type} failed: ${e.code && e.code !== 'EBLOCKED' ? e.code : e.message}`));
    }
    for (const h of this.hooks) {
      const body = JSON.stringify({ event: h.event, app: this.appId, form: h.form.name, workflow: h.wf.name, record: { id: h.rec.id, data: h.rec.data }, at: new Date().toISOString() });
      postWebhook(h.url, body)
        .then((status) => logRun(this.appId, h.wf, h.rec.id, h.event, status >= 200 && status < 300, `webhook ${h.url} → HTTP ${status}`))
        .catch((e) => logRun(this.appId, h.wf, h.rec.id, h.event, false, `webhook ${h.url} failed: ${e.code && e.code !== 'EBLOCKED' ? e.code : e.message}`));
    }
    q.pruneRuns.run(this.appId, this.appId);
  }
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', (c) => { size += c.length; if (size > 20e6) { reject(new HttpError(413, 'Body too large')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => { try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks)) : {}); } catch { reject(new HttpError(400, 'Invalid JSON')); } });
    req.on('error', reject);
  });
}
const send = (res, status, body) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(body === undefined ? '' : JSON.stringify(body)); };

// ---------- auth & user endpoints ----------
async function authApi(req, res, parts, me) {
  const m = req.method, p = parts.slice(1).join('/');
  if (p === 'me' && m === 'GET') {
    if (!me) return send(res, 401, { error: 'Not signed in', needsSetup: q.userCount.get().n === 0 });
    return send(res, 200, { ...userOut(me), ...(req.autoLogin ? { autoLogin: true } : {}) });   // signed in automatically on this computer
  }
  if (p === 'setup' && m === 'POST') {
    const b = await readBody(req);
    const user = tx(() => {
      if (q.userCount.get().n > 0) throw new HttpError(409, 'Setup is already done');
      validUser({ ...b, role: 'admin' }); validPassword(b.password);
      const id = newId(); q.insertUser.run(id, b.email.trim(), b.name.trim(), hashPassword(b.password), 'admin', Date.now());
      setActor({ id, name: b.name.trim() }); audit('auth.setup', { target: b.email.trim() });
      return q.user.get(id);
    });
    startSession(req, res, user);
    return send(res, 201, userOut(user));
  }
  if (p === 'login' && m === 'POST') {
    const b = await readBody(req);
    const key = clientIp(req) + '|' + String(b.email).toLowerCase();
    loginGuard(key);
    const u = q.userByEmail.get(String(b.email || '').trim());
    if (!u || !checkPassword(String(b.password || ''), u.password)) { loginFailed(key); audit('auth.login_failed', { target: String(b.email || '').slice(0, 120) }); throw new HttpError(401, 'Wrong email or password'); }
    failures.delete(key);
    if (ctx.auth2?.needsSecondFactor(u)) return send(res, 200, ctx.auth2.ticket(u));   // #37: the code from their authenticator app comes next
    setActor(u); audit('auth.login', { target: u.email, via: 'password' });
    startSession(req, res, u);
    return send(res, 200, userOut(u));
  }
  if (p === 'logout' && m === 'POST') {
    if (req.sessionHash) q.delSession.run(req.sessionHash);
    if (me) audit('auth.logout', { target: me.email });
    res.setHeader('Set-Cookie', 'af_session=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0');
    return send(res, 204);
  }
  // Forgot password: emails a one-hour, single-use link. The answer is the same whether or not the
  // account exists, so this can't be used to find out who has an account.
  if (p === 'forgot' && m === 'POST') {
    rateLimit('forgot|' + clientIp(req), 5, 15 * 60e3, 'Too many reset requests. Try again in 15 minutes.');
    const b = await readBody(req);
    const u = q.userByEmail.get(String(b.email || '').trim());
    if (u) {
      const token = crypto.randomBytes(32).toString('hex');
      q.newReset.run(sha256(token), u.id, Date.now() + 3600e3);
      const portalApp = u.role === 'portal' ? q.access.all(u.id)[0]?.app_id : null;
      const link = portalApp ? `${APP_URL}/portal/${encodeURIComponent(portalApp)}?reset=${token}` : `${APP_URL}/?reset=${token}`;
      queueEmail({ kind: 'reset', to: u.email, subject: 'Reset your password',
        text: `Hi ${u.name},\n\nSomeone (hopefully you) asked to reset your password. Open this link within 1 hour to choose a new one:\n${link}\n\nIf it wasn't you, ignore this email – your password stays the same.` });
      kickMail();
    }
    return send(res, 200, { ok: true });
  }
  if (p === 'reset' && m === 'POST') {
    rateLimit('reset|' + clientIp(req), 10, 15 * 60e3, 'Too many attempts. Try again in 15 minutes.');
    const b = await readBody(req);
    const r = q.reset.get(sha256(String(b.token || '')));
    if (!r || r.used || r.expires_at < Date.now()) throw new HttpError(400, 'This reset link is invalid or has expired. Ask for a new one.');
    validPassword(b.password);
    tx(() => { q.useResets.run(r.user_id); q.setPassword.run(hashPassword(b.password), r.user_id); q.delUserSessions.run(r.user_id, ''); }); // signs out every device
    const u = q.user.get(r.user_id);
    setActor(u); audit('auth.password_reset', { target: u.email });
    startSession(req, res, u);
    return send(res, 200, userOut(u));
  }
  if (!me) throw new HttpError(401, 'Not signed in');
  // Admin email page: settings status, log, test, retry.
  if (parts[1] === 'email') {
    need(me.role === 'admin', 'Only admins can see email settings');
    if (parts.length === 2 && m === 'GET') {
      return send(res, 200, { configured: !!MAIL.host, host: MAIL.host ? `${MAIL.host}:${MAIL.port}` : '', from: MAIL.from, appUrl: APP_URL,
        log: q.emailLog.all(100).map((e) => ({ ...e, app: e.app_id ? q.app.get(e.app_id)?.name || '(deleted app)' : '' })) });
    }
    if (parts[2] === 'test' && m === 'POST') {
      queueEmail({ kind: 'test', to: me.email, subject: 'AppForge test email', text: `Hi ${me.name},\n\nThis is a test email from AppForge at ${APP_URL}. If you can read it, email is working.` });
      kickMail();
      return send(res, 200, { ok: true, to: me.email });
    }
    if (parts[3] === 'retry' && m === 'POST') {
      const e = q.emailById.get(+parts[2]);
      if (!e || !['failed', 'logged'].includes(e.status)) throw new HttpError(400, 'Only failed or logged emails can be retried');
      if (e.kind === 'reset') throw new HttpError(400, 'Password reset emails can\'t be resent – ask for a new link instead');
      q.retryEmail.run(Date.now(), e.id); kickMail();
      return send(res, 200, { ok: true });
    }
    throw new HttpError(404, 'No such endpoint');
  }
  if (p === 'me/password' && m === 'POST') {
    const b = await readBody(req);
    if (!checkPassword(String(b.current || ''), me.password)) throw new HttpError(400, 'Current password is wrong');
    validPassword(b.password);
    q.setPassword.run(hashPassword(b.password), me.id);
    audit('auth.password_changed', { target: me.email });
    q.delUserSessions.run(me.id, req.sessionHash || ''); // sign out other devices
    return send(res, 200, { ok: true });
  }
  if (p === 'me/apikey' && m === 'POST') {
    const key = 'af_' + crypto.randomBytes(24).toString('hex');
    q.setApiKey.run(sha256(key), me.id);
    audit('apikey.created', { target: me.email });
    return send(res, 200, { apiKey: key }); // shown once; only the hash is stored
  }
  // The person's interface language (#47)
  if (p === 'me/lang' && m === 'PUT') {
    const b = await readBody(req), lang = String(b.lang || '');
    if (!['en', 'hi', 'es', 'fr', 'de'].includes(lang)) throw new HttpError(400, 'Unknown language');
    db.prepare('UPDATE users SET lang = ? WHERE id = ?').run(lang, me.id);
    return send(res, 200, { ok: true, lang });
  }
  if (p === 'me/apikey' && m === 'DELETE') { q.setApiKey.run(null, me.id); audit('apikey.revoked', { target: me.email }); return send(res, 204); }

  if (parts[1] === 'users') {
    need(me.role === 'admin', 'Only admins can manage users');
    const id = parts[2];
    if (!id && m === 'GET') return send(res, 200, q.users.all().map(userOut));
    if (!id && m === 'POST') {
      const b = await readBody(req);
      validUser(b); validPassword(b.password);
      if (q.userByEmail.get(b.email.trim())) throw new HttpError(409, 'A user with that email already exists');
      const uid = newId();
      tx(() => { q.insertUser.run(uid, b.email.trim(), b.name.trim(), hashPassword(b.password), b.role, Date.now()); for (const a of b.apps || []) if (q.app.get(a)) q.grant.run(uid, a); });
      audit('user.created', { target: b.email.trim(), role: b.role, apps: b.apps || [] });
      return send(res, 201, userOut(q.user.get(uid)));
    }
    const u = id && q.user.get(id);
    if (!u) throw new HttpError(404, 'User not found');
    if (m === 'PATCH') {
      const b = await readBody(req);
      validUser(b, true);
      const next = { email: (b.email ?? u.email).trim(), name: (b.name ?? u.name).trim(), role: b.role ?? u.role };
      const clash = q.userByEmail.get(next.email); if (clash && clash.id !== u.id) throw new HttpError(409, 'A user with that email already exists');
      tx(() => {
        if (u.role === 'admin' && next.role !== 'admin' && q.adminCount.get().n === 1) throw new HttpError(400, 'There must be at least one admin');
        q.updateUser.run(next.email, next.name, next.role, u.id);
        if (b.password) { validPassword(b.password); q.setPassword.run(hashPassword(b.password), u.id); }
        if (b.apps) { q.clearAccess.run(u.id); for (const a of b.apps) if (q.app.get(a)) q.grant.run(u.id, a); }
      });
      audit('user.updated', { target: next.email, role: next.role, roleChanged: u.role !== next.role ? [u.role, next.role] : undefined, passwordSet: !!b.password || undefined, apps: b.apps });
      return send(res, 200, userOut(q.user.get(u.id)));
    }
    if (m === 'DELETE') {
      need(u.id !== me.id, 'You cannot delete your own account');
      audit('user.deleted', { target: u.email, role: u.role });
      q.delUser.run(u.id);
      return send(res, 204);
    }
  }
  throw new HttpError(404, 'No such endpoint');
}

// When the design changes, move the data on the server (it may hold far more records than the browser has):
// a renamed field's values move to the new name. (Records of a removed form are kept – hidden, and back if the
// form is restored; the Delete form button removes them explicitly.)
function migrateData(appId, oldDef, newDef) {
  const newForms = new Map((newDef.forms || []).map((f) => [f.id, f]));
  const safe = (n) => /^[^"\\\u0000-\u001f]+$/.test(n);
  ctx.pauseHistory?.(true);                 // bulk moves aren't edits by a person; the design change is audited
  try {
    for (const of of oldDef.forms || []) {
      const nf = newForms.get(of.id);
      if (!nf) continue;
      for (const ox of of.fields || []) {
        const nx = nf.fields?.find((x) => x.id === ox.id);
        if (!nx || nx.name === ox.name || !safe(nx.name) || !safe(ox.name) || nf.fields.some((x) => x !== nx && x.name === ox.name)) continue;
        const from = `$."${ox.name}"`, to = `$."${nx.name}"`;
        db.prepare('UPDATE records SET data = json_remove(json_set(data, ?, json(data -> ?)), ?) WHERE app_id = ? AND form_id = ? AND json_type(data, ?) IS NOT NULL')
          .run(to, from, from, appId, of.id, from);
      }
    }
  } finally { ctx.pauseHistory?.(false); }
}

// ---------- app endpoints ----------
async function appsApi(req, res, parts, url, me) {
  const [, , appId, sub, formId, , recId] = parts; // /api/apps/:app/forms/:form/records/:rec
  const m = req.method;
  need(me.role !== 'portal', 'Portal accounts can only use the customer portal');

  const preview = url.searchParams.get('env');   // builders: ?env=staging|production previews that version (#41)
  if (parts.length === 2 && m === 'GET') return send(res, 200, (canBuild(me) ? q.apps.all() : q.appsFor.all(me.id)).map((r) => ctx.perms.filterApp(fullApp(ctx.liveRow(r, me, preview)), me)));
  const draftRow = appId && q.app.get(appId), row = draftRow && ctx.liveRow(draftRow, me, preview);
  if (row) need(canSeeApp(me, appId), 'You do not have access to this app');

  if (parts.length === 3 && m === 'GET') { if (!row) throw new HttpError(404, 'App not found'); return send(res, 200, ctx.perms.filterApp(fullApp(row), me)); }
  if (parts.length === 3 && m === 'DELETE') { need(canBuild(me)); audit('app.deleted', { appId, target: row?.name }); q.delApp.run(appId); return send(res, 204); }

  // Bulk sync used by the builder UI: { definition?, upserts:[{id,formId,createdAt,updatedAt,data}], deletes:[id] }
  if (parts.length === 4 && sub === 'sync' && m === 'POST') {
    const b = await readBody(req);
    const run = tx(() => {
      let def;
      if (b.definition) {
        need(canBuild(me), 'Only admins and developers can change app design');
        const { name, forms = [], reports = [], workflows = [], pages = [], approvals = [], portal = null, functions = [], permissions = null, templates = [], region = null, translations = null, agents = [], payments = [], tests = [], testsBeforePublish = false } = b.definition;
        def = { forms, reports, workflows, pages, approvals, portal, functions, permissions, templates, region, translations, agents: Array.isArray(agents) ? agents.filter((g) => g && typeof g.id === 'string').slice(0, 50).map((g) => ({ id: g.id, name: String(g.name || 'Agent').slice(0, 100), instructions: String(g.instructions || '').slice(0, 8000), tools: g.tools === 'write' ? 'write' : 'read' })) : [],
          payments: Array.isArray(payments) ? payments.filter((g) => g && typeof g.id === 'string').slice(0, 50).map((g) => ({ id: g.id, name: String(g.name || '').slice(0, 100) || 'Payment', formId: String(g.formId || '').slice(0, 100), provider: g.provider === 'razorpay' ? 'razorpay' : 'stripe', amountField: String(g.amountField || '').slice(0, 100), currency: String(g.currency || '').slice(0, 3).toUpperCase(), description: String(g.description || '').slice(0, 500), statusField: String(g.statusField || '').slice(0, 100), linkField: String(g.linkField || '').slice(0, 100) })) : [],
          // #50: app tests – plain data (field values and expectations), size-limited
          tests: Array.isArray(tests) ? tests.filter((t) => t && typeof t.id === 'string' && JSON.stringify(t).length <= 20000).slice(0, 200).map((t) => ({ id: t.id, name: String(t.name || 'Test').slice(0, 200), formId: String(t.formId || ''), event: t.event === 'edit' ? 'edit' : 'create',
            start: t.start && typeof t.start === 'object' && !Array.isArray(t.start) ? t.start : {}, input: t.input && typeof t.input === 'object' && !Array.isArray(t.input) ? t.input : {}, expect: t.expect && typeof t.expect === 'object' && !Array.isArray(t.expect) ? t.expect : {} })) : [],
          testsBeforePublish: testsBeforePublish === true };
        if (draftRow && !draftRow.publishing) migrateData(appId, JSON.parse(draftRow.definition), def);
        q.upsertApp.run(appId, String(name || 'Untitled'), JSON.stringify(def), Date.now());
        auditDesign(appId, String(name || 'Untitled'), !draftRow, me);
      } else if (!row) throw new HttpError(404, 'App not found');
      else def = JSON.parse(row.definition);
      const run = new WorkflowRun(appId, def, me);
      for (const r of b.upserts || []) {
        const id = String(r.id), prev = q.recordAny.get(id);
        // Record ids are global; a clash means two apps would share a record, so refuse rather than drop it.
        if (prev && prev.app_id !== appId) throw new HttpError(409, `Record id ${id} is already used by another app`);
        const form = run.form(String(r.formId));
        if (!form) throw new HttpError(400, `A record was sent for a form that doesn't exist in this app (${String(r.formId).slice(0, 40)})`);
        const prevData = prev && prev.form_id === form.id ? JSON.parse(prev.data) : null;
        const p = ctx.perms.policy(me, def, appId, form.id);                  // #31: role, record and field permissions
        if (!p.full) {
          if (prev) need(prev.form_id === form.id && ctx.perms.canEdit(p, me, prev), `You can't edit this ${form.name} record`);
          else need(p.create, `You can't add ${form.name} records`);
        }
        const data = cleanSync(form, ctx.perms.guardInput(p, r.data ?? {}, prevData), prevData);
        // With publishing on, the draft and production may name fields differently: keep values this design doesn't know.
        if (draftRow?.publishing && prevData) for (const k of Object.keys(prevData)) if (!(k in data) && !form.fields.some((f) => f.name === k)) data[k] = prevData[k];
        const rec = { id, createdAt: Number(r.createdAt) || Date.now(), updatedAt: r.updatedAt ?? null, createdBy: prev ? prev.created_by : me.id, data };
        q.upsertRec.run(id, appId, form.id, JSON.stringify(data), rec.createdAt, rec.updatedAt, me.id);
        if (!sameData(data, r.data)) run.changed.set(id, { rec, formId: form.id }); // let the browser see the cleaned version
        // A save that also changes app design is a builder action (e.g. renaming a field rewrites every
        // record), so it doesn't fire "edit" workflows. New records still fire "create".
        if (!prev || !b.definition) run.fire(form, rec, prev ? 'edit' : 'create');
      }
      for (const id of b.deletes || []) {
        const r = q.recordAny.get(String(id));
        if (!r || r.app_id !== appId) continue;
        const p = ctx.perms.policy(me, def, appId, r.form_id);
        need(ctx.perms.canDelete(p, me, r), p.delete === 'own' ? 'You can only delete records you created' : "You can't delete this record");
        q.delRec.run(r.id, appId);
        const form = run.form(r.form_id);
        if (form) run.fire(form, recOut(r), 'delete');
      }
      return run;
    });
    run.finish();
    return send(res, 200, { ok: true, messages: run.messages, records: run.changedRecords() });
  }

  if (parts.length === 4 && sub === 'schedules' && m === 'GET') {
    need(canBuild(me));
    const items = q.appSchedStates.all(appId).map((s) => ({ workflowId: s.workflow_id, nextRunAt: s.next_run_at, lastRunAt: s.last_run_at }));
    return send(res, 200, { now: Date.now(), timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone, items });
  }
  // Run a scheduled workflow now: /api/apps/:app/workflows/:wf/run
  if (parts.length === 6 && sub === 'workflows' && parts[5] === 'run' && m === 'POST') {
    need(canBuild(me));
    if (!row) throw new HttpError(404, 'App not found');
    const def = JSON.parse(ctx.liveRow(draftRow, null).definition), wf = (def.workflows || []).find((w) => w.id === parts[4]);
    if (!wf || wf.event !== 'schedule' || !wf.schedule) throw new HttpError(404, 'Scheduled workflow not found');
    const r = wf.schedule.mode === 'date' ? runDateSchedule(appId, def, wf, 0, Date.now()) : runScheduled(appId, def, wf);
    return send(res, 200, r);
  }
  if (parts.length === 4 && sub === 'workflow-runs' && m === 'GET') {
    need(canBuild(me));
    return send(res, 200, q.runs.all(appId, Math.min(+url.searchParams.get('limit') || 50, 500)).map((r) => ({ ...r, ok: !!r.ok })));
  }

  // Public REST API for records
  if (sub === 'forms' && parts[5] === 'records') {
    if (!row) throw new HttpError(404, 'App not found');
    const def = JSON.parse(row.definition);
    const form = (def.forms || []).find((f) => f.id === formId || f.name === formId);
    if (!form) throw new HttpError(404, 'Form not found');
    const p = ctx.perms.policy(me, def, appId, form.id);                     // #31: role, record and field permissions
    const out = (rec) => (p.full ? rec : { ...rec, data: ctx.perms.strip(p, rec.data) });
    if (!recId && m === 'GET') {
      const limit = Math.min(+url.searchParams.get('limit') || 100, 1000), offset = +url.searchParams.get('offset') || 0;
      if (p.full || p.view === 'all') return send(res, 200, { total: q.formCount.get(appId, form.id).n, limit, offset, records: q.formRecords.all(appId, form.id, limit, offset).map((r) => out(withApproval(recOut(r), def))) });
      // Record-level rules are applied by the database (#45), not by loading every record.
      const r = ctx.query.runQuery({ ...def, id: appId }, form, me, { limit, offset });
      return send(res, 200, { total: r.total, limit, offset, records: r.records });
    }
    // Every write below runs the form's workflows in the same transaction; the response includes
    // workflow messages, and the record as it is after workflows changed it.
    const write = (fn) => { const run = new WorkflowRun(appId, def, me); const result = tx(() => fn(run)); run.finish(); return { ...result, messages: run.messages }; };
    if (!recId && m === 'POST') {
      need(p.create, `You can't add ${form.name} records`);
      const b = await readBody(req);
      const rec = { id: newId(), createdAt: Date.now(), updatedAt: null, createdBy: me.id, data: cleanData(form, ctx.perms.guardInput(p, b.data ?? b, null), {}, { defaults: true }) };
      return send(res, 201, write((run) => {
        q.upsertRec.run(rec.id, appId, form.id, JSON.stringify(rec.data), rec.createdAt, null, me.id);
        run.fire(form, rec, 'create');
        return out({ ...rec, updatedAt: undefined });
      }));
    }
    const existing = recId && q.record.get(recId, appId, form.id);
    if (!existing || !ctx.perms.canSee(p, me, existing)) throw new HttpError(404, 'Record not found');
    if (m === 'GET') return send(res, 200, out(withApproval(recOut(existing), def)));
    if (m === 'PATCH' || m === 'PUT') {
      need(ctx.perms.canEdit(p, me, existing), p.edit === 'own' ? 'You can only edit records you created' : `You can't edit ${form.name} records`);
      const b = await readBody(req), prevData = JSON.parse(existing.data);
      const rec = { ...recOut(existing), updatedAt: Date.now(), data: cleanData(form, ctx.perms.guardInput(p, b.data ?? b, prevData), prevData) };
      return send(res, 200, write((run) => {
        q.upsertRec.run(recId, appId, form.id, JSON.stringify(rec.data), rec.createdAt, rec.updatedAt, existing.created_by);
        run.fire(form, rec, 'edit');
        return out(rec);
      }));
    }
    if (m === 'DELETE') {
      need(ctx.perms.canDelete(p, me, existing), p.delete === 'own' ? 'You can only delete records you created' : `You can't delete ${form.name} records`);
      return send(res, 200, write((run) => { q.delRec.run(recId, appId); run.fire(form, recOut(existing), 'delete'); return { ok: true }; }));
    }
  }
  throw new HttpError(404, 'No such endpoint');
}

// ---------- scheduled workflows ----------
// workflow.event === 'schedule', workflow.schedule = {
//   mode: 'each' (every record matching the condition) | 'once' (no record) | 'date' (each record, on a date field)
//   every: 'minutes' | 'hours' | 'daily' | 'weekly' | 'monthly', n, time 'HH:MM', weekday 0-6, day 1-28   (each / once)
//   field, offset (days, negative = before), time                                                        (date)
// }  Times use the server's local time zone.
const SYSTEM = { id: 'system', name: 'Scheduler', role: 'admin' };
const hm = (t) => { const [h, m] = String(t || '09:00').split(':').map(Number); return [h || 0, m || 0]; };
function nextRun(s, from) {
  const d = new Date(from), [h, mi] = hm(s.time);
  switch (s.every) {
    case 'minutes': return from + Math.max(1, +s.n || 15) * 60e3;
    case 'hours': return from + Math.max(1, +s.n || 1) * 3600e3;
    case 'weekly': { const t = new Date(d); t.setHours(h, mi, 0, 0); t.setDate(t.getDate() + ((+s.weekday || 0) - t.getDay() + 7) % 7); if (t <= d) t.setDate(t.getDate() + 7); return +t; }
    case 'monthly': { const day = Math.min(28, Math.max(1, +s.day || 1)); const t = new Date(d.getFullYear(), d.getMonth(), day, h, mi); if (t <= d) t.setMonth(t.getMonth() + 1); return +t; }
    default: { const t = new Date(d); t.setHours(h, mi, 0, 0); if (t <= d) t.setDate(t.getDate() + 1); return +t; } // daily
  }
}
function dueAt(value, type, s) {
  if (!value) return null;
  let t;
  if (type === 'date') { const [y, m, d] = String(value).split('-').map(Number); const [h, mi] = hm(s.time); t = new Date(y, m - 1, d, h, mi); }
  else t = new Date(value);
  t.setDate(t.getDate() + (+s.offset || 0));
  return Number.isNaN(+t) ? null : +t;
}
// Runs a scheduled workflow's actions; recs = the records to run against (default: all matching the condition).
function runScheduled(appId, def, wf, recs) {
  const run = new WorkflowRun(appId, def, SYSTEM);
  const form = run.form(wf.formId);
  if (!form) { logRun(appId, wf, null, 'schedule', false, 'form no longer exists'); return { count: 0, messages: [] }; }
  let count = 0;
  tx(() => {
    if (wf.schedule.mode === 'once') { run.runActions(form, { id: null, data: {} }, wf, wf.actions, 'schedule'); count = 1; return; }
    const list = recs || q.formRecords.all(appId, form.id, 5000, 0).map(recOut).filter((r) => matches(wf.cond, r.data));
    for (const rec of list) { run.runActions(form, rec, wf, wf.actions, 'schedule'); count++; }
  });
  run.finish();
  const msgs = run.messages.length ? ' · ' + run.messages.slice(0, 5).join(' · ') : '';
  logRun(appId, wf, null, 'schedule', true, `scheduled run: ${wf.schedule.mode === 'once' ? 'ran once' : count + ' record(s)'}${msgs}`);
  return { count, messages: run.messages };
}
// Date-based: records whose (date field + offset) has passed, after `since`, and haven't fired for that date yet.
function runDateSchedule(appId, def, wf, since, now) {
  const s = wf.schedule, form = (def.forms || []).find((f) => f.id === wf.formId), fld = form?.fields.find((f) => f.name === s.field);
  if (!fld) { logRun(appId, wf, null, 'schedule', false, 'date field no longer exists'); return { count: 0, messages: [] }; }
  const due = [];
  for (const r of q.formRecords.all(appId, form.id, 100000, 0)) {
    const rec = recOut(r), at = dueAt(rec.data[s.field], fld.type, s);
    if (at == null || at > now || at < since || q.schedDone.get(wf.id, rec.id, at) || !matches(wf.cond, rec.data)) continue;
    q.markDone.run(wf.id, rec.id, at);
    due.push(rec);
  }
  return due.length ? runScheduled(appId, def, wf, due) : { count: 0, messages: [] };
}
const schedSig = (wf) => JSON.stringify([wf.formId, wf.schedule, wf.cond]);
let ticking = false;
let schedulerLastTick = 0;
function schedulerTick() { return als.run({ system: 'scheduler' }, schedulerTickInner); }
function schedulerTickInner() {
  if (ticking) return;
  ticking = true;
  schedulerLastTick = Date.now();
  const now = Date.now();
  try {
    for (const row of q.apps.all()) {
      const def = JSON.parse(ctx.liveRow(row, null).definition);   // production when publishing is on (#41)
      for (const wf of def.workflows || []) {
        if (wf.event !== 'schedule' || wf.enabled === false || !wf.schedule) continue;
        try {
          const st = q.schedState.get(row.id, wf.id), sig = schedSig(wf);
          if (!st || st.sig !== sig) { // new or changed schedule: start counting from now
            q.putSched.run(row.id, wf.id, sig, wf.schedule.mode === 'date' ? null : nextRun(wf.schedule, now), st?.last_run_at ?? null, now);
            continue;
          }
          if (wf.schedule.mode === 'date') { if (runDateSchedule(row.id, def, wf, st.created_at, now).count) q.setSchedRun.run(null, now, row.id, wf.id); }
          else if (st.next_run_at <= now) { q.setSchedRun.run(nextRun(wf.schedule, now), now, row.id, wf.id); runScheduled(row.id, def, wf); }
        } catch (e) { logRun(row.id, wf, null, 'schedule', false, e.message); }
      }
    }
  } catch (e) { log.error('scheduler failed', { err: e }); } finally { ticking = false; }
}
setInterval(schedulerTick, 20e3).unref();
setTimeout(schedulerTick, 1000).unref(); // also catches up once on missed runs after a restart

// ---------- approvals ----------
// GET  /api/approvals                 → { pending: requests waiting on me, recent: ones I requested or decided }
// POST /api/approvals/:id/decide      → { decision: 'approve' | 'reject', comment }
// GET  /api/people                    → users to pick as approvers (admins/developers only)
async function approvalsApi(req, res, parts, me) {
  const m = req.method;
  need(me.role !== 'portal', 'Portal accounts can only use the customer portal');
  if (parts[1] === 'people' && m === 'GET') { need(canBuild(me)); return send(res, 200, q.people.all()); }

  if (parts[1] === 'approvals' && parts.length === 2 && m === 'GET') {
    const defs = new Map();
    const appDef = (id) => { if (!defs.has(id)) { const r = ctx.liveRow(q.app.get(id), null); defs.set(id, r && { name: r.name, ...JSON.parse(r.definition) }); } return defs.get(id); };
    const names = Object.fromEntries(q.people.all().map((u) => [u.id, u.name]));
    const out = (row) => {
      const d = appDef(row.app_id) || {}, p = (d.approvals || []).find((x) => x.id === row.process_id), levels = approvalLevels(p);
      const form = (d.forms || []).find((f) => f.id === row.form_id), rec = q.recordAny.get(row.record_id);
      return {
        id: row.id, status: row.status, level: row.level, levels: levels.length, process: p ? p.name : '(deleted process)',
        app: { id: row.app_id, name: d.name }, form: { id: row.form_id, name: form?.name, fields: (form?.fields || []).map(({ name, label, type, lookupForm }) => ({ name, label, type, lookupForm })) },
        record: rec ? ctx.perms.outRec(me, d, row.app_id, row.form_id, recOut(rec)) : null, requestedBy: names[row.requested_by] || 'Unknown', createdAt: row.created_at, updatedAt: row.updated_at,
        approvers: (levels[row.level] || []).map((id) => names[id] || 'Unknown'),
        history: JSON.parse(row.history).map((h) => ({ ...h, byName: names[h.by] || 'Unknown' })),
        canDecide: row.status === 'pending' && !!p && (me.role === 'admin' || (levels[row.level] || []).includes(me.id)),
      };
    };
    return send(res, 200, {
      pending: q.pendingApprovals.all().map(out).filter((a) => a.canDecide),
      recent: q.myApprovals.all(me.id, `%"by":"${me.id}"%`).map(out),
    });
  }

  if (parts[1] === 'approvals' && parts[3] === 'decide' && m === 'POST') {
    const b = await readBody(req);
    if (!['approve', 'reject'].includes(b.decision)) throw new HttpError(400, 'decision must be "approve" or "reject"');
    const r = tx(() => {
      const row = q.approval.get(parts[2]);
      if (!row) throw new HttpError(404, 'Approval request not found');
      if (row.status !== 'pending') throw new HttpError(409, `Already ${row.status}`);
      const def = JSON.parse(ctx.liveRow(q.app.get(row.app_id), null).definition);
      const p = (def.approvals || []).find((x) => x.id === row.process_id);
      if (!p) throw new HttpError(400, 'This approval process was deleted');
      const levels = approvalLevels(p);
      need(me.role === 'admin' || (levels[row.level] || []).includes(me.id), 'You are not an approver for this step');
      const history = JSON.parse(row.history);
      history.push({ level: row.level, by: me.id, decision: b.decision, comment: String(b.comment || '').slice(0, 1000), at: Date.now() });
      let level = row.level, status = 'pending';
      if (b.decision === 'reject') status = 'rejected'; else if (level + 1 < levels.length) level++; else status = 'approved';
      q.updateApproval.run(level, status, JSON.stringify(history), Date.now(), row.id);
      audit('approval.decided', { appId: row.app_id, target: row.record_id, decision: b.decision, status });

      const run = new WorkflowRun(row.app_id, def, me), recRow = q.recordAny.get(row.record_id), form = run.form(row.form_id);
      if (recRow && form) {
        const rec = recOut(recRow);
        rec.approval = { id: row.id, status, level, levels: levels.length, process: p.name };
        if (status !== 'pending') run.runActions(form, rec, { id: p.id, name: `${p.name} (${status})` }, status === 'approved' ? p.onApprove : p.onReject, status);
        else logRun(row.app_id, { id: p.id, name: p.name }, rec.id, 'approve', true, `level ${row.level + 1} approved by ${me.name}`);
        run.changed.set(rec.id, { rec, formId: form.id });
        // Next level's approvers, or the requester once it's decided.
        try { approvalEmails(row.app_id, def, p, form, rec, { level, status, requestedBy: row.requested_by, comment: String(b.comment || '').trim(), decidedBy: me.name }); }
        catch (e) { logRun(row.app_id, { id: p.id, name: p.name }, rec.id, 'approve', false, 'approval email: ' + e.message); }
      }
      return { run, out: { appId: row.app_id, status, level, levels: levels.length } };
    });
    r.run.finish();
    return send(res, 200, { ...r.out, messages: r.run.messages, records: r.run.changedRecords() });
  }
  throw new HttpError(404, 'No such endpoint');
}

// ---------- customer portal: /portal/:app (page) and /api/portal/:app/... ----------
// app definition.portal = { enabled, title, welcome, allowSignup,
//   forms: [{ formId, canCreate, canView, canEdit, owner: 'creator' | <email field name>, fields: [visible field names], readonly: [field names] }] }
// A portal user sees only records they own: ones they created, or (owner = an email field) ones whose
// email field matches their sign-in email. Lookup fields are never shown – they would expose other records.
function portalOf(appId) {
  const row = appId && ctx.liveRow(q.app.get(appId), null);   // the portal shows production (#41)
  const def = row && JSON.parse(row.definition), p = def?.portal;
  if (!p || !p.enabled) throw new HttpError(404, 'Portal not found');
  return { row, def, p };
}
const portalForms = (def, p) => (p.forms || []).map((pf) => ({ pf, form: (def.forms || []).find((f) => f.id === pf.formId) })).filter((x) => x.form && (x.pf.canCreate || x.pf.canView));
// Lookups are shown only when `lk(field)` says the form they link to is also in the portal (customers then pick from
// their own records there); otherwise they stay hidden.
const visibleFields = (form, pf, lk = () => false) => form.fields.filter((f) => (f.type !== 'lookup' || lk(f)) && f.name !== pf.owner && (!pf.fields?.length || pf.fields.includes(f.name)));
const editable = (f, pf) => f.type !== 'formula' && !(pf.readonly || []).includes(f.name); // shown but not changeable by customers
const ownsRecord =(pf, r, me) => (!pf.owner || pf.owner === 'creator' ? r.createdBy === me.id : String(r.data[pf.owner] ?? '').toLowerCase() === me.email.toLowerCase());
function portalRec(rec, form, pf, def, lk, own) {
  const data = {};
  // a lookup only shows a linked record the customer owns (never another customer's record id)
  for (const f of visibleFields(form, pf, lk)) data[f.name] = f.type === 'lookup' ? (own(f).some((c) => c.id === rec.data[f.name]) ? rec.data[f.name] : null) : rec.data[f.name];
  const o = { id: rec.id, createdAt: rec.createdAt, updatedAt: rec.updatedAt, data };
  const a = q.recordApproval.get(rec.id); if (a) o.approval = apOut(a, def);
  return o;
}
const signups = new Map(); // IP -> {n, until}: at most 20 sign-ups per IP per 15 minutes
async function portalApi(req, res, parts, me) {
  const m = req.method, appId = parts[2], sub = parts.slice(3).join('/');
  const { row, def, p } = portalOf(appId);
  if (sub === 'info' && m === 'GET') return send(res, 200, { name: row.name, title: p.title || row.name, welcome: p.welcome || '', allowSignup: !!p.allowSignup, region: def.region || null, translations: def.translations || null });
  if (sub === 'signup' && m === 'POST') {
    if (!p.allowSignup) throw new HttpError(403, 'Sign-up is closed. Contact us for an account.');
    const ip = clientIp(req), s = signups.get(ip);
    if (s && s.until > Date.now() && s.n >= 20) throw new HttpError(429, 'Too many sign-ups. Try again later.');
    signups.set(ip, { n: (s && s.until > Date.now() ? s.n : 0) + 1, until: Date.now() + 15 * 60e3 });
    const b = await readBody(req);
    validUser({ ...b, role: 'portal' }); validPassword(b.password);
    if (q.userByEmail.get(String(b.email).trim())) throw new HttpError(409, 'An account with this email already exists. Sign in instead.');
    const uid = newId();
    tx(() => { q.insertUser.run(uid, b.email.trim(), b.name.trim(), hashPassword(b.password), 'portal', Date.now()); q.grant.run(uid, appId); });
    const u = q.user.get(uid); setActor(u); audit('portal.signup', { appId, target: u.email }); startSession(req, res, u);
    return send(res, 201, userOut(u));
  }
  if (!me) throw new HttpError(401, 'Not signed in');
  // Portal users need access to this app's portal; admins/developers may open it to preview.
  need(me.role === 'portal' ? !!q.hasAccess.get(me.id, appId) : canBuild(me), 'Your account does not have access to this portal');
  const list = portalForms(def, p);
  // Lookups: offered only when the linked form is also in the portal, and only with the customer's own records there
  // (by that form's ownership rule). The server checks every chosen id, so another customer's record can't be linked.
  const target = (f) => (f.type === 'lookup' ? list.find((x) => x.form.id === f.lookupForm) : null);
  const lk = (f) => !!target(f), ownCache = new Map();
  const own = (f) => {
    const t = target(f); if (!t) return [];
    if (!ownCache.has(t.form.id)) {
      const k = t.form.fields.find((x) => x.type !== 'lookup')?.name;
      ownCache.set(t.form.id, q.formRecords.all(appId, t.form.id, 100000, 0).map(recOut).filter((r) => ownsRecord(t.pf, r, me)).map((r) => ({ id: r.id, title: String(r.data[k] ?? r.id) })));
    }
    return ownCache.get(t.form.id);
  };
  const fixLookups = (form, input, prev = {}) => {
    for (const f of form.fields) {
      if (!target(f)) continue;
      const v = input[f.name], mine = own(f);
      if (v != null && v !== '') { if (!mine.some((c) => c.id === v)) throw new HttpError(400, `Choose one of your own ${target(f).form.name} records for ${f.label}`); }
      else if (f.required && (prev[f.name] == null || prev[f.name] === '') && mine.length === 1) input[f.name] = mine[0].id;   // the only one they have
      else if (f.required && (prev[f.name] == null || prev[f.name] === '') && !mine.length) throw new HttpError(400, `Add your ${target(f).form.name} details first – ${f.label} needs one`);
    }
    return input;
  };

  if (sub === 'data' && m === 'GET') {
    return send(res, 200, {
      title: p.title || row.name, welcome: p.welcome || '', me: { name: me.name, email: me.email, role: me.role },
      forms: list.map(({ pf, form }) => ({
        id: form.id, name: form.name, canCreate: !!pf.canCreate, canView: !!pf.canView, canEdit: !!(pf.canEdit && pf.canView),
        fields: visibleFields(form, pf, lk).map((f) => ({ id: f.id, name: f.name, label: f.label, type: f.type, ...(f.type === 'lookup' ? { lookupForm: f.lookupForm } : {}), required: f.required, options: f.options, default: f.default, max: f.max, subFields: f.subFields, readonly: !editable(f, pf) })),
        records: pf.canView ? q.formRecords.all(appId, form.id, 100000, 0).map(recOut).filter((r) => ownsRecord(pf, r, me)).map((r) => portalRec(r, form, pf, def, lk, own)).reverse() : [],
      })),
      // the customer's own records in linked forms, for lookup choices and display: { formId: { name, choices: [{id, title}] } }
      lookups: Object.fromEntries(list.flatMap(({ pf, form }) => visibleFields(form, pf, lk).filter((f) => f.type === 'lookup')).map((f) => [f.lookupForm, { name: target(f).form.name, choices: own(f) }])),
    });
  }
  const [, formId, , recId] = parts.slice(3); // forms/:form/records/:rec
  const hit = parts[3] === 'forms' && parts[5] === 'records' && list.find((x) => x.form.id === formId);
  if (!hit) throw new HttpError(404, 'No such endpoint');
  const { pf, form } = hit, vis = visibleFields(form, pf, lk);
  const pick = (input) => { const o = {}; for (const f of vis) if (editable(f, pf) && input && f.name in input) o[f.name] = input[f.name]; return o; };
  const write = (rec, event) => {
    const run = new WorkflowRun(appId, def, me);
    tx(() => { q.upsertRec.run(rec.id, appId, form.id, JSON.stringify(rec.data), rec.createdAt, rec.updatedAt ?? null, rec.createdBy); run.fire(form, rec, event); });
    run.finish();
    return { record: portalRec(rec, form, pf, def, lk, own), messages: run.messages };
  };
  if (!recId && m === 'POST') {
    need(pf.canCreate, 'You cannot submit this form');
    const b = await readBody(req), base = {};
    for (const f of form.fields) if (!(vis.includes(f) && editable(f, pf)) && f.default != null && f.default !== '') base[f.name] = coerce(f, f.default);
    if (pf.owner && pf.owner !== 'creator') base[pf.owner] = me.email; // so the customer owns what they submit
    const rec = { id: newId(), createdAt: Date.now(), updatedAt: null, createdBy: me.id, data: cleanData(form, fixLookups(form, pick(b.data), base), base) };
    return send(res, 201, write(rec, 'create'));
  }
  if (recId && (m === 'PATCH' || m === 'PUT')) {
    need(pf.canEdit && pf.canView, 'You cannot edit these records');
    const r = q.record.get(recId, appId, form.id), existing = r && recOut(r);
    if (!existing || !ownsRecord(pf, existing, me)) throw new HttpError(404, 'Record not found');
    const b = await readBody(req);
    const rec = { ...existing, updatedAt: Date.now(), data: cleanData(form, fixLookups(form, pick(b.data), existing.data), existing.data) };
    return send(res, 200, write(rec, 'edit'));
  }
  throw new HttpError(404, 'No such endpoint');
}

// ---------- AI app generator: POST /api/generate { prompt, previous?: { prompt, spec } } ----------
// Returns { spec, app, notes } – a preview only; the browser saves it as a new app if the user accepts.
const generator = require('./generator');
const genUse = new Map(); // user id -> timestamps of recent generations (max 10 per 10 minutes)
async function generateApi(req, res, parts, me) {
  need(canBuild(me), 'Only admins and developers can generate apps');
  if (parts[2] === 'models' && req.method === 'GET') return send(res, 200, await generator.listModels()); // GET /api/generate/models
  if (parts.length !== 2 || req.method !== 'POST') throw new HttpError(404, 'No such endpoint');
  const now = Date.now(), recent = (genUse.get(me.id) || []).filter((t) => t > now - 10 * 60e3);
  if (recent.length >= 10) throw new HttpError(429, 'You have generated 10 apps in the last 10 minutes. Wait a little and try again.');
  const b = await readBody(req);
  const prompt = String(b.prompt || '').trim();
  if (prompt.length < 10) throw new HttpError(400, 'Describe the app in a sentence or more.');
  if (prompt.length > 4000) throw new HttpError(400, 'Keep the description under 4,000 characters.');
  const previous = b.previous && typeof b.previous.prompt === 'string' && b.previous.spec ? { prompt: b.previous.prompt.slice(0, 4000), spec: b.previous.spec } : null;
  // Only a model Ollama actually has installed can be chosen (the name goes to Ollama, so never pass arbitrary text).
  let model;
  if (generator.PROVIDER !== 'anthropic') {
    const { models, running } = await generator.listModels();
    if (!running) throw new HttpError(503, 'Ollama isn\'t running. Start the Ollama app (or run "ollama serve"), then try again.');
    if (b.model) {
      if (!models.some((x) => x.name === b.model)) throw new HttpError(400, `The model "${String(b.model).slice(0, 80)}" isn't installed in Ollama.`);
      model = b.model;
    } else {
      model = (await generator.listModels()).default;      // the best installed model (generator.js PREFERRED)
      if (!models.some((x) => x.name === model)) throw new HttpError(503, 'No AI model is installed in Ollama. Run deploy/ollama/install-model (see documentation/AI_SETUP.md).');
    }
  }
  genUse.set(me.id, [...recent, now]);
  try {
    const spec = await generator.generateSpec(prompt, previous, model);
    const { app, notes } = generator.buildApp(spec, computeFormulas);
    const stats = generator.stats();
    return send(res, 200, { spec, app, notes, model: stats?.model || generator.MODEL, provider: generator.PROVIDER, stats });
  } catch (e) {
    if (e instanceof generator.GeneratorError) throw new HttpError(e.status, e.message);
    throw e;
  }
}

// ---------- audit helpers (#36) ----------
function setActor(u) { const s = als.getStore(); if (s && u) s.me = { id: u.id, name: u.name }; }
function audit(action, details) { ctx.auditLog?.(action, details); }
// Design changes are saved on almost every edit in the builder; log at most one entry per app and person per minute.
const lastDesignAudit = new Map();
function auditDesign(appId, name, created, me) {
  const k = appId + '|' + me.id, now = Date.now();
  if (!created && now - (lastDesignAudit.get(k) || 0) < 60e3) return;
  lastDesignAudit.set(k, now);
  audit(created ? 'app.created' : 'app.design_changed', { appId, target: name });
}

// ---------- modules ----------
// Features added after the core live in lib/*.js. Each gets this shared context and may return a
// `handle(req, res, parts, url, me)` that answers a request (returns true) or passes it on (false).
const ctx = {
  sqlFns, db, q, tx, send, readBody, HttpError, need, canBuild, canSeeApp, newId, sha256, log, config, settingsFile: settings.file,
  version: VERSION, dataDir: DATA_DIR, uploadDir: UPLOAD_DIR, dbPath: DB_PATH, APP_URL, isEmpty,
  recOut, fullApp, withApproval, cleanData, cleanValue, computeFormulas, coerce, matches, logRun, queueEmail, kickMail, WorkflowRun,
  currentUser, startSession, userOut, hashPassword, checkPassword, rateLimit, postWebhook, isPrivateIp, guardedLookup,
  schedulerLastTick: () => schedulerLastTick, als, appUrl: APP_URL, fillTemplate, setActor,
};
ctx.secrets = require("./lib/secrets")(DATA_DIR, log);   // shared encryption of secrets at rest (#33, #37)
const modules = [];
const addModule = (m) => { const mod = m(ctx); if (mod) modules.push(mod); return mod; };
addModule(require('./lib/audit'));      // first: installs the record-history triggers
ctx.scripting = addModule(require('./lib/scripting'));
ctx.ops = addModule(require('./lib/ops'));
ctx.perms = addModule(require('./lib/permissions'));
ctx.query = addModule(require('./lib/query'));
ctx.pdf = addModule(require('./lib/pdf'));
ctx.migrateData = migrateData;
ctx.publishing = addModule(require('./lib/publishing'));
addModule(require('./lib/mcp'));
addModule(require('./lib/integrations'));
addModule(require('./lib/notify'));
addModule(require('./lib/auth2'));   // after integrations: both add workflow actions
addModule(require('./lib/assistant'));
addModule(require('./lib/payments'));
addModule(require('./lib/apptests'));   // #50: runs the app's own tests; publishing can require them   // after notify: adds a workflow action and uses ctx.notify   // after mcp (uses its tools) and notify (adds workflow actions)
addModule(require('./lib/fields'));

// ---------- HTTP ----------
const page = path.join(__dirname, 'appforge.html');
const PUBLIC_DIR = path.join(__dirname, 'public');
const TYPES = { '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml', '.webmanifest': 'application/manifest+json', '.ico': 'image/x-icon', '.woff2': 'font/woff2' };
const TLS = process.env.TLS_CERT && process.env.TLS_KEY;
// Content-Security-Policy: the UI uses inline handlers, so scripts/styles allow 'unsafe-inline', but nothing may
// load from other sites except map tiles, forms can't post elsewhere, and the page can't be framed.
const CSP = "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https://tile.openstreetmap.org; connect-src 'self'; font-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'; object-src 'none'";
function securityHeaders(res) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'same-origin');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(self)');
  if (TLS || TRUST_PROXY) res.setHeader('Strict-Transport-Security', 'max-age=31536000');
}
function serveStatic(res, file) {
  const type = TYPES[path.extname(file)];
  if (!type || !fs.existsSync(file) || !fs.statSync(file).isFile()) return false;
  res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-cache' });
  fs.createReadStream(file).pipe(res);
  return true;
}
async function handler(req, res) {
  const t0 = process.hrtime.bigint();
  let me = null;
  res.on('finish', () => {
    const ms = Number(process.hrtime.bigint() - t0) / 1e6;
    ctx.recordRequest?.(res.statusCode, ms);
    if (res.statusCode >= 500 || ms > 2000 || process.env.LOG_REQUESTS === 'true')
      log[res.statusCode >= 500 ? 'error' : 'info']('request', { method: req.method, path: req.url.split('?')[0].slice(0, 200), status: res.statusCode, ms: Math.round(ms), user: me?.id });
  });
  securityHeaders(res);
  let url, parts;
  try { url = new URL(req.url, 'http://x'); parts = url.pathname.split('/').filter(Boolean).map(decodeURIComponent); }
  catch { return send(res, 400, { error: 'Bad request' }); }
  try {
    if (parts[0] === 'api') {
      // CSRF defence for cookie sessions: same-origin only, JSON bodies only (modules may allow other bodies, e.g. uploads).
      if (req.method !== 'GET') {
        const origin = req.headers.origin;
        if (origin && new URL(origin).host !== req.headers.host) throw new HttpError(403, 'Cross-site request blocked');
        const ct = req.headers['content-type'] || '';
        if (['POST', 'PATCH', 'PUT'].includes(req.method) && !ct.includes('application/json') && !ctx.allowsRawBody?.(parts, ct)) throw new HttpError(415, 'Send JSON');
      }
      me = parts[1] === 'hooks' ? null : currentUser(req);   // incoming webhooks bring their own token (#33)
      // API keys are for integrations: app data, files, approvals and MCP – never account security (password, 2FA,
      // passkeys, keys) or admin pages. Checked before the modules, so it holds for every endpoint.
      if (req.viaKey && !(['apps', 'files', 'approvals', 'people', 'mcp'].includes(parts[1]) || (parts[1] === 'me' && parts.length === 2 && req.method === 'GET')))
        throw new HttpError(403, 'API keys can only be used for app data, files, approvals and MCP');
      setActor(me);
      // The app this request is about (field checks such as uploaded files use it, #34)
      if ((parts[1] === 'apps' || parts[1] === 'portal') && parts[2]) { const st = als.getStore(); if (st) st.appId = parts[2]; }
      for (const m of modules) if (m.handle && await m.handle(req, res, parts, url, me)) return;
      if (parts[1] === 'apps') { if (!me) throw new HttpError(401, 'Not signed in'); return await appsApi(req, res, parts, url, me); }
      if (parts[1] === 'portal') return await portalApi(req, res, parts, me);
      if (parts[1] === 'generate') { if (!me) throw new HttpError(401, 'Not signed in'); return await generateApi(req, res, parts, me); }
      if (parts[1] === 'approvals' || parts[1] === 'people') { if (!me) throw new HttpError(401, 'Not signed in'); return await approvalsApi(req, res, parts, me); }
      return await authApi(req, res, parts, me);
    }
    for (const m of modules) if (m.handle && await m.handle(req, res, parts, url, me)) return;
    if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/appforge.html' || /^\/portal\/[^/]+\/?$/.test(url.pathname))) {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache', 'Content-Security-Policy': CSP });
      return fs.createReadStream(page).pipe(res);
    }
    if (req.method === 'GET' && parts[0] === 'static' && parts.length >= 2) {
      const file = path.join(PUBLIC_DIR, ...parts.slice(1));
      if (file.startsWith(PUBLIC_DIR + path.sep) && serveStatic(res, file)) return;
    }
    send(res, 404, { error: 'Not found' });
  } catch (e) {
    if (!(e instanceof HttpError)) log.error('unhandled error', { err: e, method: req.method, path: req.url.split('?')[0].slice(0, 200) });
    if (!res.headersSent) send(res, e.status || 500, { error: e.status ? e.message : 'Server error' });
  }
}
const withContext = (req, res) => als.run({ me: null, ip: clientIp(req) }, () => handler(req, res));
// Production safety: never send passwords and session cookies in plain text over a network.
const LOCAL_HOSTS = ['127.0.0.1', 'localhost', '::1'];
if (process.env.NODE_ENV === 'production' && !LOCAL_HOSTS.includes(HOST) && !TLS && !TRUST_PROXY && process.env.ALLOW_INSECURE_HTTP !== 'true') {
  console.error(`Refusing to start: NODE_ENV=production and HOST=${HOST} without HTTPS.\nSet TLS_CERT and TLS_KEY, or run behind an HTTPS proxy with TRUST_PROXY=true (and HOST=127.0.0.1).\nTo override (not recommended) set ALLOW_INSECURE_HTTP=true.`);
  process.exit(1);
}
let server;
try {
  server = TLS
    ? https.createServer({ cert: fs.readFileSync(process.env.TLS_CERT), key: fs.readFileSync(process.env.TLS_KEY), minVersion: 'TLSv1.2' }, withContext)
    : http.createServer(withContext);
} catch (e) { console.error(`Can't load the HTTPS certificate or key: ${e.message}`); process.exit(1); }
// Optional: with HTTPS on, also answer plain HTTP on HTTP_REDIRECT_PORT (e.g. 80) with a redirect to HTTPS.
let redirector = null;
if (TLS && process.env.HTTP_REDIRECT_PORT) {
  redirector = http.createServer((req, res) => {
    const host = String(req.headers.host || HOST).replace(/:\d+$/, '').replace(/[^A-Za-z0-9.\-\[\]:]/g, '');
    const base = /^https:\/\//.test(APP_URL) ? APP_URL : `https://${host}${PORT === 443 ? '' : ':' + PORT}`;   // the configured public address wins
    res.writeHead(301, { Location: base + (String(req.url || '/').startsWith('/') ? req.url : '/') }); res.end();
  });
  redirector.on('error', (e) => log.error('HTTP redirect listener failed', { err: e }));
  redirector.listen(+process.env.HTTP_REDIRECT_PORT, HOST);
}
server.on('error', (e) => { console.error(`Can't listen on ${HOST}:${PORT}: ${e.message}`); log.error('listen failed', { err: e }); process.exit(1); });
Promise.all(modules.map((m) => m.ready)).then(() => server.listen(PORT, HOST, () => {
  const where = `${TLS ? 'https' : 'http'}://${HOST}:${PORT}`;
  console.log(`AppForge running at ${where}`);
  for (const w of config.warnings()) console.warn('  ! ' + w);
  log.info('server started', { url: where, version: VERSION, settingsFile: settings.file, node: process.version, warnings: config.warnings() });
}));
// Graceful stop: finish requests in flight, then close the database cleanly.
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => {
  log.info('server stopping', { signal: sig });
  redirector?.close();
  server.close(() => { try { db.close(); } catch {} log.close(); process.exit(0); });
  setTimeout(() => process.exit(0), 5000).unref();
});
process.on('unhandledRejection', (e) => log.error('unhandled promise rejection', { err: e instanceof Error ? e : new Error(String(e)) }));
