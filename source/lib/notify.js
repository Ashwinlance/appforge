// Feature #49 – notifications: in-app (bell), Web Push to phones/desktops, and SMS.
//   GET  /api/notifications?limit=        { unread, items }            POST /api/notifications/read { ids } | { all: true }
//   GET  /api/notifications/push-key      VAPID public key             POST/DELETE /api/notifications/push-subscriptions
//   POST /api/notifications/test-push     a test notification to yourself
//   GET  /sw.js                            the service worker that shows pushed notifications
//   GET  /api/admin/sms                    SMS log (admins)
// Sources: the workflow actions "Notify people" { to, title, message, push } and "Send SMS" { to, message }, and
// approvals (the next approver; the requester when decided). Only people with access to the app are notified.
// Push: VAPID keys from VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY or generated into DATA_DIR/vapid.json. Push addresses come
// from browsers, so only https endpoints of the known push services are used (SSRF protection), sent through the
// guarded HTTP client. SMS: Twilio (TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, SMS_FROM); without them messages are only
// logged. At most SMS_PER_HOUR (default 100) messages per app per hour.
const fs = require('node:fs');
const path = require('node:path');

module.exports = function notify(ctx) {
  const { db, send, readBody, HttpError, need, log } = ctx;
  const { request } = require('./netguard');
  db.exec(`
    CREATE TABLE IF NOT EXISTS notifications (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id TEXT NOT NULL, app_id TEXT, title TEXT NOT NULL, body TEXT,
      link TEXT, created_at INTEGER NOT NULL, read_at INTEGER);
    CREATE INDEX IF NOT EXISTS notifications_by_user ON notifications(user_id, id);
    CREATE TABLE IF NOT EXISTS push_subs (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id TEXT NOT NULL, endpoint TEXT NOT NULL UNIQUE, p256dh TEXT NOT NULL, auth TEXT NOT NULL,
      created_at INTEGER NOT NULL, last_ok INTEGER, fails INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE IF NOT EXISTS sms_log (id INTEGER PRIMARY KEY AUTOINCREMENT, app_id TEXT, to_addr TEXT NOT NULL, body TEXT NOT NULL, status TEXT NOT NULL, error TEXT, created_at INTEGER NOT NULL);`);
  const KEEP_DAYS = 90;
  setInterval(() => db.prepare('DELETE FROM notifications WHERE created_at < ?').run(Date.now() - KEEP_DAYS * 864e5), 6 * 3600e3).unref();

  // ---------- Web Push ----------
  let vapid = null;
  function keys() {
    if (vapid) return vapid;
    if (process.env.VAPID_PUBLIC_KEY && process.env.VAPID_PRIVATE_KEY) return (vapid = { publicKey: process.env.VAPID_PUBLIC_KEY, privateKey: process.env.VAPID_PRIVATE_KEY });
    const file = path.join(ctx.dataDir, 'vapid.json');
    if (!fs.existsSync(file)) { fs.mkdirSync(ctx.dataDir, { recursive: true }); fs.writeFileSync(file, JSON.stringify(require('web-push').generateVAPIDKeys()), { mode: 0o600, flag: 'wx' }); }
    return (vapid = JSON.parse(fs.readFileSync(file, 'utf8')));
  }
  const PUSH_HOSTS = /(^|\.)(fcm\.googleapis\.com|android\.googleapis\.com|push\.services\.mozilla\.com|notify\.windows\.com|push\.apple\.com)$/i;
  function pushAllowed(endpoint) {
    let u; try { u = new URL(endpoint); } catch { return false; }
    if (process.env.PUSH_ALLOW_ANY_HOST === 'true') return /^https?:$/.test(u.protocol);   // local testing only
    return u.protocol === 'https:' && PUSH_HOSTS.test(u.hostname);
  }
  const subject = () => { const m = /<([^>]+)>/.exec(process.env.MAIL_FROM || '') || [null, process.env.MAIL_FROM]; return m[1] && /@/.test(m[1]) ? 'mailto:' + m[1].trim() : ctx.appUrl.startsWith('https:') ? ctx.appUrl : 'mailto:admin@localhost'; };
  async function pushTo(userIds, payload) {
    const subs = userIds.length ? db.prepare(`SELECT * FROM push_subs WHERE user_id IN (${userIds.map(() => '?').join(',')})`).all(...userIds) : [];
    const k = keys(); let sent = 0;
    for (const s of subs) {
      if (!pushAllowed(s.endpoint)) continue;
      try {
        const d = require('web-push').generateRequestDetails({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, JSON.stringify(payload),
          { vapidDetails: { subject: subject(), publicKey: k.publicKey, privateKey: k.privateKey }, TTL: 86400, urgency: 'normal' });
        const r = await request(d.method, d.endpoint, { body: d.body, headers: d.headers, timeoutMs: 10000, maxBytes: 65536 });
        if (r.status === 404 || r.status === 410) db.prepare('DELETE FROM push_subs WHERE id = ?').run(s.id);           // the browser unsubscribed
        else if (r.status >= 200 && r.status < 300) { db.prepare('UPDATE push_subs SET last_ok = ?, fails = 0 WHERE id = ?').run(Date.now(), s.id); sent++; }
        else db.prepare('UPDATE push_subs SET fails = fails + 1 WHERE id = ?').run(s.id);
      } catch (e) { db.prepare('UPDATE push_subs SET fails = fails + 1 WHERE id = ?').run(s.id); log.warn('push failed', { err: e }); }
    }
    db.prepare('DELETE FROM push_subs WHERE fails >= 10').run();
    return sent;
  }

  // ---------- in-app (+ push) ----------
  const linkUrl = (link) => (link?.appId ? `${ctx.appUrl}/?app=${encodeURIComponent(link.appId)}${link.formId ? `&form=${encodeURIComponent(link.formId)}&record=${encodeURIComponent(link.recordId || '')}` : ''}` : link?.page ? `${ctx.appUrl}/?page=${encodeURIComponent(link.page)}` : `${ctx.appUrl}/`);
  // Create notifications; push goes out after the current transaction (rolled-back ones are never pushed).
  ctx.notify = ({ userIds, appId = null, title, body = '', link = null, push = true }) => {
    // Only staff accounts that can open the app (portal customers get emails instead – the portal has no bell).
    const ids = [...new Set((userIds || []).filter(Boolean))].filter((id) => { const u = db.prepare('SELECT * FROM users WHERE id = ?').get(id); return u && u.role !== 'portal' && (!appId || ctx.canSeeApp(u, appId)); });
    if (!ids.length) return 0;
    const now = Date.now(), made = [];
    for (const u of ids) made.push(db.prepare('INSERT INTO notifications (user_id, app_id, title, body, link, created_at) VALUES (?, ?, ?, ?, ?, ?)').run(u, appId, String(title).slice(0, 200), String(body || '').slice(0, 2000), link ? JSON.stringify(link) : null, now).lastInsertRowid);
    if (push && !ctx.quiet) setImmediate(() => {   // ctx.quiet: app tests (#50) run without pushing
      const still = made.filter((id) => db.prepare('SELECT 1 FROM notifications WHERE id = ?').get(id));
      if (!still.length) return;
      const users = db.prepare(`SELECT DISTINCT user_id FROM notifications WHERE id IN (${still.map(() => '?').join(',')})`).all(...still).map((r) => r.user_id);
      pushTo(users, { title: String(title).slice(0, 200), body: String(body || '').slice(0, 300), url: linkUrl(link) }).catch((e) => log.warn('push failed', { err: e }));
    });
    return ids.length;
  };

  // ---------- SMS ----------
  const phone = (s) => { const t = String(s || '').replace(/[\s().-]/g, ''); return /^\+?[1-9]\d{7,14}$/.test(t) ? (t.startsWith('+') ? t : '+' + t) : null; };
  async function sendSms(appId, to, body) {
    const perHour = +process.env.SMS_PER_HOUR || 100;
    if (db.prepare("SELECT COUNT(*) AS n FROM sms_log WHERE app_id = ? AND created_at > ? AND status != 'refused'").get(appId, Date.now() - 3600e3).n >= perHour) throw new Error(`this app reached its limit of ${perHour} SMS an hour`);
    const sid = process.env.TWILIO_ACCOUNT_SID, token = process.env.TWILIO_AUTH_TOKEN, from = process.env.SMS_FROM;
    const text = String(body || '').slice(0, 1000);
    if (!sid || !token || !from) { db.prepare('INSERT INTO sms_log (app_id, to_addr, body, status, error, created_at) VALUES (?, ?, ?, ?, ?, ?)').run(appId, to, text, 'logged', 'SMS is not set up (TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, SMS_FROM), so it was only logged', Date.now()); return 'logged'; }
    const base = (process.env.SMS_API_BASE || 'https://api.twilio.com').replace(/\/+$/, '');
    const form = `To=${encodeURIComponent(to)}&From=${encodeURIComponent(from)}&Body=${encodeURIComponent(text)}`;
    // Count this message before sending: messages sent at the same moment must not all pass the hourly limit.
    const row = db.prepare('INSERT INTO sms_log (app_id, to_addr, body, status, error, created_at) VALUES (?, ?, ?, ?, ?, ?)').run(appId, to, text, 'sending', null, Date.now()).lastInsertRowid;
    let r;
    try { r = await request('POST', `${base}/2010-04-01/Accounts/${encodeURIComponent(sid)}/Messages.json`, { body: form, headers: { 'Content-Type': 'application/x-www-form-urlencoded', Authorization: 'Basic ' + Buffer.from(`${sid}:${token}`).toString('base64') }, timeoutMs: 15000 }); }
    catch (e) { db.prepare("UPDATE sms_log SET status = 'failed', error = ? WHERE id = ?").run(String(e.code || e.message).slice(0, 300), row); throw e; }
    const ok = r.status >= 200 && r.status < 300;
    db.prepare('UPDATE sms_log SET status = ?, error = ? WHERE id = ?').run(ok ? 'sent' : 'failed', ok ? null : `HTTP ${r.status}${r.body?.message ? ': ' + r.body.message : ''}`, row);
    if (!ok) throw new Error(`SMS to ${to} failed (HTTP ${r.status})`);
    return 'sent';
  }

  // ---------- workflow actions (run after the save; results in Recent runs) ----------
  function recipients(x, spec) {
    const out = new Set(), users = db.prepare('SELECT * FROM users').all();
    for (const raw of String(spec || '').split(/[,;\n]+/).map((s) => s.trim()).filter(Boolean)) {
      if (raw === '@creator') { if (x.rec.createdBy) out.add(x.rec.createdBy); continue; }
      const role = /^role:(admin|developer|user)$/i.exec(raw);
      if (role) { users.filter((u) => u.role === role[1].toLowerCase()).forEach((u) => out.add(u.id)); continue; }
      let email = raw;
      if (raw.startsWith('$')) { const f = x.form.fields.find((y) => y.name === raw.slice(1)); email = f ? String(x.rec.data[f.name] || '') : ''; }
      const u = users.find((y) => y.email.toLowerCase() === email.toLowerCase()); if (u) out.add(u.id);
    }
    return [...out].filter((id) => { const u = users.find((y) => y.id === id); return u && u.role !== 'portal' && ctx.canSeeApp(u, x.appId); });
  }
  ctx.extraActions = Object.assign(ctx.extraActions || {}, {
    async notify(x) {
      const ids = recipients(x, x.ac.to);
      if (!ids.length) throw new Error(`nobody with access to the app in "${x.ac.to || ''}"`);
      const n = ctx.notify({ userIds: ids, appId: x.appId, title: ctx.fillTemplate(x.ac.title || x.wf.name, x), body: ctx.fillTemplate(x.ac.message || '', x),
        link: x.rec.id && x.event !== 'delete' ? { appId: x.appId, formId: x.form.id, recordId: x.rec.id } : { appId: x.appId }, push: x.ac.push !== false });
      return `notified ${n} ${n === 1 ? 'person' : 'people'}${x.ac.push !== false ? ' (in the app and by push)' : ''}`;
    },
    async sms(x) {
      const nums = [];
      for (const raw of String(x.ac.to || '').split(/[,;\n]+/).map((s) => s.trim()).filter(Boolean)) {
        const v = raw.startsWith('$') ? String(x.rec.data[x.form.fields.find((y) => y.name === raw.slice(1))?.name] || '') : raw;
        const p = phone(v); if (p) nums.push(p);
      }
      if (!nums.length) throw new Error(`no valid phone number in "${x.ac.to || ''}" (use international format, e.g. +919876543210)`);
      const res = []; for (const n of [...new Set(nums)].slice(0, 10)) res.push(await sendSms(x.appId, n, ctx.fillTemplate(x.ac.message || '', x)));
      return `SMS ${res.every((r) => r === 'logged') ? 'logged (not set up)' : 'sent'} to ${res.length} number${res.length === 1 ? '' : 's'}`;
    },
  });

  // ---------- endpoints ----------
  const SW = path.join(__dirname, '..', 'public', 'sw.js');
  async function handle(req, res, parts, url, me) {
    if (parts[0] === 'sw.js' && parts.length === 1 && req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8', 'Service-Worker-Allowed': '/', 'Cache-Control': 'no-cache' });
      return res.end(fs.readFileSync(SW)), true;
    }
    if (parts[0] === 'api' && parts[1] === 'admin' && parts[2] === 'sms' && req.method === 'GET') {
      if (!me) throw new HttpError(401, 'Not signed in'); need(me.role === 'admin', 'Only admins can see the SMS log');
      return send(res, 200, db.prepare('SELECT * FROM sms_log ORDER BY id DESC LIMIT 200').all()), true;
    }
    if (parts[0] !== 'api' || parts[1] !== 'notifications') return false;
    if (!me) throw new HttpError(401, 'Not signed in');
    const m = req.method;
    if (parts.length === 2 && m === 'GET') {
      const limit = Math.min(Math.max(0, +url.searchParams.get('limit') || 50), 200);
      const items = limit ? db.prepare('SELECT * FROM notifications WHERE user_id = ? ORDER BY id DESC LIMIT ?').all(me.id, limit) : [];
      const names = new Map(db.prepare('SELECT id, name FROM apps').all().map((a) => [a.id, a.name]));
      return send(res, 200, { unread: db.prepare('SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND read_at IS NULL').get(me.id).n,
        items: items.map((n) => ({ id: n.id, title: n.title, body: n.body, app: n.app_id ? names.get(n.app_id) || null : null, appId: n.app_id, link: n.link ? JSON.parse(n.link) : null, at: n.created_at, read: !!n.read_at })),
        push: !!db.prepare('SELECT 1 FROM push_subs WHERE user_id = ?').get(me.id) }), true;
    }
    if (parts[2] === 'read' && m === 'POST') {
      const b = await readBody(req);
      if (b.all) db.prepare('UPDATE notifications SET read_at = ? WHERE user_id = ? AND read_at IS NULL').run(Date.now(), me.id);
      else for (const id of [].concat(b.ids || []).slice(0, 500)) db.prepare('UPDATE notifications SET read_at = ? WHERE id = ? AND user_id = ? AND read_at IS NULL').run(Date.now(), +id, me.id);
      return send(res, 200, { ok: true }), true;
    }
    if (parts[2] === 'push-key' && m === 'GET') return send(res, 200, { publicKey: keys().publicKey }), true;
    if (parts[2] === 'push-subscriptions') {
      const b = await readBody(req);
      if (m === 'DELETE') { db.prepare('DELETE FROM push_subs WHERE endpoint = ? AND user_id = ?').run(String(b.endpoint || ''), me.id); return send(res, 200, { ok: true }), true; }
      if (m === 'POST') {
        if (!pushAllowed(b.endpoint)) throw new HttpError(400, 'That push address is not from a known browser push service');
        if (!/^[\w-]{40,200}$/.test(b.keys?.p256dh || '') || !/^[\w-]{10,60}$/.test(b.keys?.auth || '')) throw new HttpError(400, 'Invalid push keys');
        db.prepare('INSERT INTO push_subs (user_id, endpoint, p256dh, auth, created_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(endpoint) DO UPDATE SET user_id = excluded.user_id, p256dh = excluded.p256dh, auth = excluded.auth, fails = 0')
          .run(me.id, b.endpoint, b.keys.p256dh, b.keys.auth, Date.now());
        if (db.prepare('SELECT COUNT(*) AS n FROM push_subs WHERE user_id = ?').get(me.id).n > 20) db.prepare('DELETE FROM push_subs WHERE user_id = ? AND id NOT IN (SELECT id FROM push_subs WHERE user_id = ? ORDER BY id DESC LIMIT 20)').run(me.id, me.id);
        return send(res, 201, { ok: true }), true;
      }
    }
    if (parts[2] === 'test-push' && m === 'POST') {
      ctx.rateLimit('testpush|' + me.id, 5, 60e3, 'Wait a minute before testing again');
      const n = await pushTo([me.id], { title: 'AppForge', body: 'Notifications reach this device.', url: ctx.appUrl + '/' });
      return send(res, 200, { sent: n }), true;
    }
    throw new HttpError(404, 'No such endpoint');
  }
  return { handle, pushTo };
};
