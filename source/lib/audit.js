// Feature #36 – record history and audit trail.
// • Record history: SQLite triggers on `records` write every create / change / delete to record_history, with
//   the old and new data. Because it's done by the database, no code path (sync, REST, portal, workflows,
//   schedules, approvals, imports) can skip it. Who made the change comes from the request context
//   (AsyncLocalStorage): the signed-in user, or "system" for schedules and other background work.
// • Audit log: security and admin events (sign-ins, failed sign-ins, user and role changes, API keys, app design
//   changes, deletions, backups/restores, approval decisions…), written by audit(action, details).
// Both are kept for AUDIT_RETENTION_DAYS (default 365).
//   GET /api/apps/:app/records/:id/history       – anyone who can see the app
//   GET /api/admin/audit?action=&user=&q=&limit= – admins
const { AsyncLocalStorage } = require('node:async_hooks');

module.exports = function audit(ctx) {
  const { db, send, HttpError, need, log } = ctx;
  const als = ctx.als || (ctx.als = new AsyncLocalStorage());
  let paused = false;                                     // true while a backup is being restored
  const actor = () => { const s = als.getStore(); return s?.me ? s.me : s?.system ? { id: null, name: s.system } : { id: null, name: 'system' }; };
  // server.js registered these names when it opened the database (so existing triggers compile); fill them in here
  const fns = { af_actor_id: () => actor().id ?? null, af_actor_name: () => actor().name ?? 'system', af_audit_on: () => (paused ? 0 : 1), af_now: () => Date.now() };
  if (ctx.sqlFns) Object.assign(ctx.sqlFns, fns); else for (const [k, f] of Object.entries(fns)) db.function(k, f);
  db.exec(`
    CREATE TABLE IF NOT EXISTS record_history (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      record_id TEXT NOT NULL, app_id TEXT NOT NULL, form_id TEXT,
      action TEXT NOT NULL,                 -- create | update | delete
      old_data TEXT, new_data TEXT,
      actor_id TEXT, actor_name TEXT, at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS record_history_rec ON record_history(record_id, id);
    CREATE INDEX IF NOT EXISTS record_history_app ON record_history(app_id, id);
    CREATE TABLE IF NOT EXISTS audit_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      at INTEGER NOT NULL, action TEXT NOT NULL,
      actor_id TEXT, actor_name TEXT, ip TEXT,
      app_id TEXT, target TEXT, details TEXT
    );
    CREATE INDEX IF NOT EXISTS audit_log_at ON audit_log(at);
    CREATE INDEX IF NOT EXISTS audit_log_action ON audit_log(action, at);
    DROP TRIGGER IF EXISTS records_history_ins;
    DROP TRIGGER IF EXISTS records_history_upd;
    DROP TRIGGER IF EXISTS records_history_del;
    CREATE TRIGGER records_history_ins AFTER INSERT ON records WHEN af_audit_on() = 1 BEGIN
      INSERT INTO record_history (record_id, app_id, form_id, action, new_data, actor_id, actor_name, at)
      VALUES (NEW.id, NEW.app_id, NEW.form_id, 'create', NEW.data, af_actor_id(), af_actor_name(), af_now());
    END;
    CREATE TRIGGER records_history_upd AFTER UPDATE ON records WHEN af_audit_on() = 1 AND (OLD.data IS NOT NEW.data OR OLD.form_id IS NOT NEW.form_id) BEGIN
      INSERT INTO record_history (record_id, app_id, form_id, action, old_data, new_data, actor_id, actor_name, at)
      VALUES (NEW.id, NEW.app_id, NEW.form_id, 'update', OLD.data, NEW.data, af_actor_id(), af_actor_name(), af_now());
    END;
    CREATE TRIGGER records_history_del AFTER DELETE ON records WHEN af_audit_on() = 1 BEGIN
      INSERT INTO record_history (record_id, app_id, form_id, action, old_data, actor_id, actor_name, at)
      VALUES (OLD.id, OLD.app_id, OLD.form_id, 'delete', OLD.data, af_actor_id(), af_actor_name(), af_now());
    END;
  `);
  const ins = db.prepare('INSERT INTO audit_log (at, action, actor_id, actor_name, ip, app_id, target, details) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
  // details must never contain passwords, tokens or record contents
  ctx.auditLog = (action, { appId = null, target = null, ...details } = {}) => {
    try {
      const s = als.getStore(), a = actor();
      ins.run(Date.now(), action, a.id, a.name, s?.ip ?? null, appId, target == null ? null : String(target).slice(0, 200), Object.keys(details).length ? JSON.stringify(details).slice(0, 4000) : null);
    } catch (e) { log.error('audit write failed', { err: e, action }); }
  };
  ctx.pauseHistory = (on) => { paused = on; };
  const RETAIN = Math.max(1, +process.env.AUDIT_RETENTION_DAYS || 365) * 864e5;
  const prune = () => { const cut = Date.now() - RETAIN; db.prepare('DELETE FROM record_history WHERE at < ?').run(cut); db.prepare('DELETE FROM audit_log WHERE at < ?').run(cut); };
  prune(); setInterval(prune, 6 * 3600e3).unref();

  const diff = (o, n) => {
    const a = o ? JSON.parse(o) : {}, b = n ? JSON.parse(n) : {}, out = {};
    for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) if (JSON.stringify(a[k]) !== JSON.stringify(b[k])) out[k] = [a[k] ?? null, b[k] ?? null];
    return out;
  };
  async function handle(req, res, parts, url, me) {
    if (parts[0] !== 'api') return false;
    // GET /api/apps/:app/records/:id/history
    if (parts[1] === 'apps' && parts[3] === 'records' && parts[5] === 'history' && req.method === 'GET') {
      if (!me) throw new HttpError(401, 'Not signed in');
      need(me.role !== 'portal' && ctx.canSeeApp(me, parts[2]), 'You do not have access to this app');
      const rows = db.prepare('SELECT * FROM record_history WHERE app_id = ? AND record_id = ? ORDER BY id DESC LIMIT 200').all(parts[2], parts[4]);
      const def = JSON.parse(ctx.liveRow?.(db.prepare('SELECT * FROM apps WHERE id = ?').get(parts[2]), me)?.definition || '{"forms":[]}');
      // Record-level permissions (#31): the record must be visible to this user; a deleted record's history only to builders/standard users.
      const cur = db.prepare('SELECT * FROM records WHERE id = ? AND app_id = ?').get(parts[4], parts[2]);
      if (ctx.canSeeRecordRow && !ctx.canBuild(me)) {
        if (cur ? !ctx.canSeeRecordRow(me, def, parts[2], cur) : rows[0] && ctx.perms?.policy(me, def, parts[2], rows[0].form_id).view !== 'all') throw new HttpError(404, 'Record not found');
      }
      const allowed = ctx.visibleFieldNames?.(me, def, rows[0]?.form_id, parts[2]);   // field-level permissions (#31)
      return send(res, 200, rows.map((r) => {
        let changes = diff(r.old_data, r.new_data);
        if (allowed) changes = Object.fromEntries(Object.entries(changes).filter(([k]) => allowed.has(k)));
        return { id: r.id, action: r.action, at: r.at, by: r.actor_name, byId: r.actor_id, changes };
      })), true;
    }
    if (parts[1] === 'admin' && parts[2] === 'audit' && req.method === 'GET') {
      if (!me) throw new HttpError(401, 'Not signed in');
      need(me.role === 'admin', 'Only admins can see the audit log');
      const where = [], args = [];
      const action = url.searchParams.get('action'), user = url.searchParams.get('user'), text = url.searchParams.get('q'), before = +url.searchParams.get('before') || 0;
      if (action) { where.push('action = ?'); args.push(action); }
      if (user) { where.push('(actor_id = ? OR actor_name = ?)'); args.push(user, user); }
      if (text) { where.push('(target LIKE ? OR details LIKE ? OR actor_name LIKE ?)'); args.push(`%${text}%`, `%${text}%`, `%${text}%`); }
      if (before) { where.push('id < ?'); args.push(before); }
      const limit = Math.min(+url.searchParams.get('limit') || 100, 500);
      const rows = db.prepare(`SELECT * FROM audit_log ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY id DESC LIMIT ?`).all(...args, limit);
      const actions = db.prepare('SELECT DISTINCT action FROM audit_log ORDER BY action').all().map((r) => r.action);
      return send(res, 200, { actions, entries: rows.map((r) => ({ ...r, details: r.details ? JSON.parse(r.details) : null })) }), true;
    }
    return false;
  }
  return { handle };
};
