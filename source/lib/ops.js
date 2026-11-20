// Operations: health check, system metrics, log viewer, backup and restore.
//   GET  /health                               – public; status of the database, mail queue and scheduler
//   GET  /api/admin/system                     – admin; counts, request stats, memory, settings warnings
//   GET  /api/admin/logs?level=warn&limit=200  – admin; recent log entries
//   GET  /api/admin/backups                    – admin; list backups
//   POST /api/admin/backups                    – admin; back up now
//   POST /api/admin/backups/:name/restore      – admin; restore (a safety backup of the current data is taken first)
//   DELETE /api/admin/backups/:name            – admin
// A backup is a folder BACKUP_DIR/<name>/ holding a consistent copy of the database (SQLite online backup),
// a copy of uploaded files, and manifest.json with SHA-256 checksums. Automatic backups run daily at
// BACKUP_HOUR (default 2, server time) and the newest BACKUP_KEEP (default 14) automatic ones are kept.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const os = require('node:os');
const sqlite = require('node:sqlite');

module.exports = function ops(ctx) {
  const { db, send, readBody, HttpError, need, log } = ctx;
  const BACKUP_DIR = process.env.BACKUP_DIR || path.join(ctx.dataDir, 'backups');
  const KEEP = Math.max(1, +process.env.BACKUP_KEEP || 14);
  const HOUR = Number.isFinite(+process.env.BACKUP_HOUR) && process.env.BACKUP_HOUR !== '' ? +process.env.BACKUP_HOUR : 2;
  fs.mkdirSync(BACKUP_DIR, { recursive: true });
  const NAME = /^[a-z][a-z-]*-\d{8}-\d{6}(-\d+)?$/;          // manual-…, auto-…, pre-restore-…
  const started = Date.now();
  const sha = (f) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
  const userTables = (d, schema = 'main') => d.prepare(`SELECT name FROM ${schema}.sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'`).all().map((r) => r.name);

  // ---- request statistics (fed by server.js for every request) ----
  const stats = { total: 0, byClass: { '2xx': 0, '3xx': 0, '4xx': 0, '5xx': 0 }, window: [] };
  ctx.recordRequest = (status, ms) => {
    stats.total++; stats.byClass[`${String(status)[0]}xx`] = (stats.byClass[`${String(status)[0]}xx`] || 0) + 1;
    stats.window.push([Date.now(), ms, status]);
    const cut = Date.now() - 5 * 60e3; while (stats.window.length && stats.window[0][0] < cut) stats.window.shift();
  };

  // ---- backups ----
  function copyDir(from, to) {
    if (!fs.existsSync(from)) return 0;
    let n = 0; fs.mkdirSync(to, { recursive: true });
    for (const e of fs.readdirSync(from, { withFileTypes: true })) {
      const a = path.join(from, e.name), b = path.join(to, e.name);
      if (e.isDirectory()) n += copyDir(a, b); else if (e.isFile()) { fs.copyFileSync(a, b); n++; }
    }
    return n;
  }
  function stamp() { const d = new Date(), p = (n) => String(n).padStart(2, '0'); return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`; }
  async function createBackup(kind = 'manual', by = null) {
    let name = `${kind}-${stamp()}`, i = 1;
    while (fs.existsSync(path.join(BACKUP_DIR, name))) name = `${kind}-${stamp()}-${i++}`;
    const dir = path.join(BACKUP_DIR, name), tmp = dir + '.partial';
    fs.mkdirSync(tmp, { recursive: true });
    try {
      await sqlite.backup(db, path.join(tmp, 'appforge.db'));                 // consistent online copy
      const files = copyDir(ctx.uploadDir, path.join(tmp, 'uploads'));
      const counts = {};
      const b = new sqlite.DatabaseSync(path.join(tmp, 'appforge.db'), { readOnly: true });
      for (const t of userTables(b)) counts[t] = b.prepare(`SELECT COUNT(*) AS n FROM "${t}"`).get().n;
      b.close();
      const manifest = { name, kind, createdAt: new Date().toISOString(), createdBy: by, version: ctx.version, tables: counts, uploads: files, sha256: sha(path.join(tmp, 'appforge.db')) };
      fs.writeFileSync(path.join(tmp, 'manifest.json'), JSON.stringify(manifest, null, 2));
      fs.renameSync(tmp, dir);                                                  // only complete backups get a real name
      log.info('backup created', { backup: name, kind, records: counts.records ?? 0, files });
      return manifest;
    } catch (e) { fs.rmSync(tmp, { recursive: true, force: true }); log.error('backup failed', { err: e }); throw e; }
  }
  function listBackups() {
    return fs.readdirSync(BACKUP_DIR).filter((n) => NAME.test(n)).map((n) => {
      try {
        const m = JSON.parse(fs.readFileSync(path.join(BACKUP_DIR, n, 'manifest.json'), 'utf8'));
        const size = fs.statSync(path.join(BACKUP_DIR, n, 'appforge.db')).size;
        return { ...m, size };
      } catch { return { name: n, broken: true }; }
    }).sort((a, b) => (a.name < b.name ? 1 : -1));
  }
  function pruneAuto() {
    const auto = listBackups().filter((b) => b.kind === 'auto');
    for (const b of auto.slice(KEEP)) fs.rmSync(path.join(BACKUP_DIR, b.name), { recursive: true, force: true });
  }
  // Restore runs inside the live database: every table is emptied and refilled from the backup in one
  // transaction, so it either fully happens or not at all. Sign-in sessions are kept (so the admin stays
  // signed in) except those of users that no longer exist after the restore.
  async function restoreBackup(name, by) {
    if (!NAME.test(name)) throw new HttpError(400, 'Invalid backup name');
    const dir = path.join(BACKUP_DIR, name), file = path.join(dir, 'appforge.db');
    if (!fs.existsSync(file)) throw new HttpError(404, 'Backup not found');
    const m = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
    if (sha(file) !== m.sha256) throw new HttpError(409, 'Backup file is damaged (checksum mismatch) – not restored');
    const safety = await createBackup('pre-restore', by);
    db.exec('PRAGMA foreign_keys = OFF');
    ctx.pauseHistory?.(true);                 // the restore itself isn't a record change
    db.prepare('ATTACH DATABASE ? AS bk').run(file);
    try {
      const mine = new Set(userTables(db)), theirs = userTables(db, 'bk');
      db.exec('BEGIN');
      try {
        for (const t of theirs) {
          if (!mine.has(t) || t === 'sessions') continue;
          const cols = db.prepare(`PRAGMA main.table_info("${t}")`).all().map((c) => c.name);
          const have = new Set(db.prepare(`PRAGMA bk.table_info("${t}")`).all().map((c) => c.name));
          const shared = cols.filter((c) => have.has(c)).map((c) => `"${c}"`).join(', ');
          db.exec(`DELETE FROM main."${t}"`);
          db.exec(`INSERT INTO main."${t}" (${shared}) SELECT ${shared} FROM bk."${t}"`);
        }
        for (const t of mine) if (!theirs.includes(t) && t !== 'sessions') db.exec(`DELETE FROM main."${t}"`); // tables newer than the backup
        db.exec('DELETE FROM sessions WHERE user_id NOT IN (SELECT id FROM users)');
        const bad = db.prepare('PRAGMA foreign_key_check').all();
        if (bad.length) throw new Error(`restored data has ${bad.length} broken references`);
        db.exec('COMMIT');
      } catch (e) { db.exec('ROLLBACK'); throw e; }
    } finally { db.exec('DETACH DATABASE bk'); db.exec('PRAGMA foreign_keys = ON'); ctx.pauseHistory?.(false); }
    // uploaded files: replace with the backup's copy
    fs.rmSync(ctx.uploadDir, { recursive: true, force: true });
    copyDir(path.join(dir, 'uploads'), ctx.uploadDir);
    fs.mkdirSync(ctx.uploadDir, { recursive: true });
    ctx.afterRestore?.();
    log.warn('backup restored', { backup: name, by, safetyBackup: safety.name });
    ctx.auditLog?.('backup.restored', { target: name, safetyBackup: safety.name });
    return { restored: name, safetyBackup: safety.name };
  }
  // daily automatic backup
  let lastAutoDay = '';
  setInterval(async () => {
    const d = new Date(), today = d.toISOString().slice(0, 10);
    if (d.getHours() === HOUR && lastAutoDay !== today) {
      lastAutoDay = today;
      try { await createBackup('auto'); pruneAuto(); } catch { /* logged in createBackup */ }
    }
  }, 60e3).unref();

  // ---- health and metrics ----
  function health() {
    const checks = {};
    try { db.prepare('SELECT 1').get(); checks.database = 'ok'; } catch (e) { checks.database = 'error: ' + e.message; }
    const failedMail = db.prepare("SELECT COUNT(*) AS n FROM emails WHERE status = 'failed' AND created_at > ?").get(Date.now() - 3600e3).n;
    checks.email = failedMail ? `${failedMail} failed in the last hour` : 'ok';
    const tick = ctx.schedulerLastTick?.();
    checks.scheduler = tick && Date.now() - tick < 120e3 ? 'ok' : 'not run in the last 2 minutes';
    const ok = checks.database === 'ok';
    return { status: ok ? (Object.values(checks).every((v) => v === 'ok') ? 'ok' : 'degraded') : 'down', checks, version: ctx.version, uptimeSec: Math.round((Date.now() - started) / 1000), time: new Date().toISOString() };
  }
  function system() {
    const c = (t, w = '') => db.prepare(`SELECT COUNT(*) AS n FROM ${t} ${w}`).get().n;
    const win = stats.window, ms = win.map((x) => x[1]).sort((a, b) => a - b);
    const dbFile = ctx.dbPath, size = (f) => { try { return fs.statSync(f).size; } catch { return 0; } };
    return {
      health: health(), warnings: ctx.config.warnings(), settingsFile: ctx.settingsFile,
      counts: { apps: c('apps'), records: c('records'), users: c('users'), sessions: c('sessions', `WHERE expires_at > ${Date.now()}`), queuedEmails: c('emails', "WHERE status = 'queued'"), failedEmails: c('emails', "WHERE status = 'failed'") },
      requests: { total: stats.total, byClass: stats.byClass, last5min: win.length, p50ms: ms[Math.floor(ms.length * 0.5)] ?? 0, p95ms: ms[Math.floor(ms.length * 0.95)] ?? 0, errors5xxLast5min: win.filter((x) => x[2] >= 500).length },
      process: { node: process.version, platform: `${os.platform()} ${os.release()}`, memoryMB: Math.round(process.memoryUsage().rss / 1048576), uptimeSec: Math.round(process.uptime()), pid: process.pid },
      storage: { databaseMB: +((size(dbFile) + size(dbFile + '-wal')) / 1048576).toFixed(2), uploadsMB: +(dirSize(ctx.uploadDir) / 1048576).toFixed(2), backups: listBackups().length },
    };
  }
  function dirSize(d) { if (!fs.existsSync(d)) return 0; let s = 0; for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); s += e.isDirectory() ? dirSize(p) : fs.statSync(p).size; } return s; }

  async function handle(req, res, parts, url, me) {
    if (parts.length === 1 && parts[0] === 'health' && req.method === 'GET') {
      const h = health(); send(res, h.status === 'down' ? 503 : 200, h); return true;
    }
    if (parts[0] !== 'api' || parts[1] !== 'admin' || !['system', 'logs', 'backups'].includes(parts[2])) return false;   // other /api/admin/… pages belong to other modules
    if (!me) throw new HttpError(401, 'Not signed in');
    need(me.role === 'admin', 'Only admins can see system settings');
    const [, , what, name, action] = parts, m = req.method;
    if (what === 'system' && m === 'GET') return send(res, 200, system()), true;
    if (what === 'logs' && m === 'GET') return send(res, 200, log.recent(Math.min(+url.searchParams.get('limit') || 200, 1000), url.searchParams.get('level') || undefined)), true;
    if (what === 'backups') {
      if (!name && m === 'GET') return send(res, 200, { dir: BACKUP_DIR, keep: KEEP, hour: HOUR, backups: listBackups() }), true;
      if (!name && m === 'POST') { const b = await createBackup('manual', me.email); ctx.auditLog?.('backup.created', { target: b.name }); return send(res, 201, b), true; }
      if (name && action === 'restore' && m === 'POST') { await readBody(req); return send(res, 200, await restoreBackup(name, me.email)), true; }
      if (name && !action && m === 'DELETE') {
        if (!NAME.test(name) || !fs.existsSync(path.join(BACKUP_DIR, name))) throw new HttpError(404, 'Backup not found');
        fs.rmSync(path.join(BACKUP_DIR, name), { recursive: true, force: true }); log.info('backup deleted', { backup: name, by: me.email }); ctx.auditLog?.('backup.deleted', { target: name });
        return send(res, 204), true;
      }
    }
    throw new HttpError(404, 'No such endpoint');
  }
  return { handle, createBackup, restoreBackup, listBackups, health };
};
