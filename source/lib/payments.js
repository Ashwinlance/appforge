// Feature #48 – payments: collect money for a record with Stripe Checkout or a Razorpay Payment Link.
// App definition: payments: [{ id, name, formId, provider: 'stripe'|'razorpay', amountField, currency, description,
//   statusField, linkField }]
//   POST /api/apps/:app/payments/:cfg/link { recordId }   → a payment page address for that record (reused while pending)
//   GET  /api/apps/:app/payments[?record=]                 → payments (builders: all; others: records they can see)
//   GET  /api/payments/status                              → which providers are set up, test or live (builders)
//   POST /api/payments/webhook/stripe | razorpay           → the provider tells us a payment succeeded / expired
//   GET  /pay/done, /pay/cancelled                         → where payers land afterwards
// Workflow action "Create a payment link" { payment: cfgId } saves the address into the record (linkField).
// Only a webhook with a valid signature marks a payment paid – never the browser's return to /pay/done. The amount and
// currency are checked against what was asked. Secrets come from the server settings and never reach browsers.
// Live keys are refused unless PAYMENTS_ALLOW_LIVE=true, so a test setup can't take real money by mistake.
const crypto = require('node:crypto');
const { request } = require('./netguard');
const ZERO_DECIMAL = new Set(['JPY', 'KRW', 'VND', 'CLP', 'PYG', 'UGX', 'XAF', 'XOF', 'RWF', 'KMF', 'GNF', 'MGA', 'BIF', 'DJF', 'VUV', 'XPF']);

module.exports = function payments(ctx) {
  const { db, send, readBody, HttpError, need, canBuild, log } = ctx;
  db.exec(`
CREATE TABLE IF NOT EXISTS payments (
  id TEXT PRIMARY KEY, app_id TEXT NOT NULL, form_id TEXT NOT NULL, record_id TEXT NOT NULL, config_id TEXT NOT NULL,
  provider TEXT NOT NULL, provider_ref TEXT, url TEXT, amount INTEGER NOT NULL, currency TEXT NOT NULL,
  status TEXT NOT NULL, detail TEXT, created_by TEXT, created_at INTEGER NOT NULL, paid_at INTEGER);
CREATE INDEX IF NOT EXISTS payments_record ON payments (record_id);
CREATE INDEX IF NOT EXISTS payments_app ON payments (app_id, created_at);
CREATE TABLE IF NOT EXISTS payment_events (provider TEXT NOT NULL, event_id TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (provider, event_id));`);

  // ---------- providers ----------
  const env = (k) => (process.env[k] || '').trim();
  const PROVIDERS = {
    stripe: {
      label: 'Stripe', key: () => env('STRIPE_SECRET_KEY'), hook: () => env('STRIPE_WEBHOOK_SECRET'),
      base: () => (env('STRIPE_API_BASE') || 'https://api.stripe.com').replace(/\/+$/, ''),
      live: (k) => /^(sk|rk)_live_/.test(k), settings: 'STRIPE_SECRET_KEY, STRIPE_WEBHOOK_SECRET',
    },
    razorpay: {
      label: 'Razorpay', key: () => env('RAZORPAY_KEY_ID') && env('RAZORPAY_KEY_SECRET') ? env('RAZORPAY_KEY_ID') : '', hook: () => env('RAZORPAY_WEBHOOK_SECRET'),
      base: () => (env('RAZORPAY_API_BASE') || 'https://api.razorpay.com').replace(/\/+$/, ''),
      live: (k) => /^rzp_live_/.test(k), settings: 'RAZORPAY_KEY_ID, RAZORPAY_KEY_SECRET, RAZORPAY_WEBHOOK_SECRET',
    },
  };
  const status = () => Object.fromEntries(Object.entries(PROVIDERS).map(([id, p]) => {
    const k = p.key();
    return [id, { label: p.label, configured: !!k, webhook: !!p.hook(), mode: k ? (p.live(k) ? 'live' : 'test') : null,
      liveAllowed: env('PAYMENTS_ALLOW_LIVE') === 'true', webhookUrl: `${ctx.appUrl}/api/payments/webhook/${id}`, settings: p.settings }];
  }));
  function ready(id) {
    const p = PROVIDERS[id]; if (!p) throw new HttpError(400, 'Unknown payment provider');
    const k = p.key(); if (!k) throw new HttpError(503, `${p.label} is not set up on the server (${p.settings})`);
    if (p.live(k) && env('PAYMENTS_ALLOW_LIVE') !== 'true') throw new HttpError(503, `${p.label} has a live key, but live payments are off (set PAYMENTS_ALLOW_LIVE=true to take real money)`);
    return p;
  }
  const minor = (v, cur) => ZERO_DECIMAL.has(cur) ? Math.round(v) : Math.round(v * 100);
  const major = (n, cur) => ZERO_DECIMAL.has(cur) ? n : n / 100;
  const money = (n, cur) => { try { return new Intl.NumberFormat('en', { style: 'currency', currency: cur }).format(major(n, cur)); } catch { return `${major(n, cur)} ${cur}`; } };

  async function providerLink(pay, description) {
    const p = ready(pay.provider);
    if (pay.provider === 'stripe') {
      const b = new URLSearchParams({ mode: 'payment', 'line_items[0][quantity]': '1', 'line_items[0][price_data][currency]': pay.currency.toLowerCase(),
        'line_items[0][price_data][unit_amount]': String(pay.amount), 'line_items[0][price_data][product_data][name]': description.slice(0, 250),
        success_url: `${ctx.appUrl}/pay/done`, cancel_url: `${ctx.appUrl}/pay/cancelled`, client_reference_id: pay.id, 'metadata[appforge_payment]': pay.id });
      const r = await request('POST', `${p.base()}/v1/checkout/sessions`, { body: b.toString(), timeoutMs: 15000,
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', Authorization: 'Bearer ' + p.key(), 'Idempotency-Key': pay.id } });
      if (r.status >= 300 || !r.body?.url) throw new HttpError(502, `Stripe refused the payment: ${r.body?.error?.message || 'HTTP ' + r.status}`);
      return { ref: r.body.id, url: r.body.url };
    }
    const r = await request('POST', `${p.base()}/v1/payment_links`, { timeoutMs: 15000,
      body: JSON.stringify({ amount: pay.amount, currency: pay.currency, accept_partial: false, description: description.slice(0, 2048), reference_id: pay.id, notes: { appforge_payment: pay.id }, callback_url: `${ctx.appUrl}/pay/done`, callback_method: 'get' }),
      headers: { 'Content-Type': 'application/json', Authorization: 'Basic ' + Buffer.from(`${env('RAZORPAY_KEY_ID')}:${env('RAZORPAY_KEY_SECRET')}`).toString('base64') } });
    if (r.status >= 300 || !r.body?.short_url) throw new HttpError(502, `Razorpay refused the payment: ${r.body?.error?.description || 'HTTP ' + r.status}`);
    return { ref: r.body.id, url: r.body.short_url };
  }

  // ---------- creating a payment for a record ----------
  const appOf = (appId, me) => { const row = db.prepare('SELECT * FROM apps WHERE id = ?').get(appId); if (!row) throw new HttpError(404, 'App not found'); return { ...JSON.parse(ctx.liveRow(row, me).definition), id: row.id, name: row.name }; };
  // The value for the status field: for a choice field the first option matching the preferences (in order), else nothing;
  // for a text field the fallback text.
  const choice = (f, prefs, fallback) => { if (!f) return null; if (!['dropdown', 'radio'].includes(f.type)) return fallback; for (const re of prefs) { const o = (f.options || []).find((x) => re.test(x)); if (o) return o; } return null; };
  const PENDING = [/await/i, /pending/i, /^due$|due/i, /^unpaid$/i], PAID = [/^paid$/i, /^(payment received|received|complete|completed|settled)$/i, /^(?!.*(un|not)s*paid).*paid/i];
  function setFields(form, recId, values) {
    const cur = db.prepare('SELECT * FROM records WHERE id = ?').get(recId); if (!cur) return null;
    const v = Object.fromEntries(Object.entries(values).filter(([k, x]) => k && x != null && form.fields.some((f) => f.name === k)));
    if (!Object.keys(v).length) return JSON.parse(cur.data);
    const data = ctx.cleanData(form, v, JSON.parse(cur.data));
    db.prepare('UPDATE records SET data = ?, updated_at = ? WHERE id = ?').run(JSON.stringify(data), Date.now(), cur.id);
    return data;
  }
  // One link at a time per record and setting: two clicks (or a click and a workflow) at the same moment share it.
  const inflight = new Map();
  function createLink(app, cfg, recId, me) {
    const key = cfg.id + '|' + recId;
    if (inflight.has(key)) return inflight.get(key);
    const p = makeLink(app, cfg, recId, me).finally(() => inflight.delete(key));
    inflight.set(key, p); return p;
  }
  async function makeLink(app, cfg, recId, me) {
    const form = (app.forms || []).find((f) => f.id === cfg.formId); if (!form) throw new HttpError(400, 'The payment’s form no longer exists');
    const row = db.prepare('SELECT * FROM records WHERE id = ? AND app_id = ? AND form_id = ?').get(String(recId), app.id, form.id);
    if (me) { const p = ctx.perms.policy(me, app, app.id, form.id); need(row && ctx.perms.canSee(p, me, row), `No ${form.name} record that you can see`); }
    if (!row) throw new HttpError(404, 'Record not found');
    const data = JSON.parse(row.data), cur = String(cfg.currency || app.region?.currency || 'INR').toUpperCase();
    if (!/^[A-Z]{3}$/.test(cur)) throw new HttpError(400, 'The currency must be a 3-letter code such as INR');
    const v = Number(data[cfg.amountField]);
    if (!Number.isFinite(v) || v <= 0) throw new HttpError(400, `${form.fields.find((f) => f.name === cfg.amountField)?.label || 'The amount'} must be more than 0 to ask for a payment`);
    const amount = minor(v, cur);
    if (amount > 1e10) throw new HttpError(400, 'That amount is too large');
    // an unpaid link for the same amount is reused (no duplicate checkouts for one record)
    const open = db.prepare("SELECT * FROM payments WHERE record_id = ? AND config_id = ? AND status = 'pending' AND amount = ? AND currency = ? AND created_at > ? ORDER BY created_at DESC LIMIT 1").get(row.id, cfg.id, amount, cur, Date.now() - 23 * 3600e3);
    if (open) return out(open);
    if (db.prepare("SELECT 1 FROM payments WHERE record_id = ? AND config_id = ? AND status = 'paid'").get(row.id, cfg.id) && !cfg.repeat) throw new HttpError(409, 'This record is already paid');
    const pay = { id: 'pay_' + crypto.randomBytes(9).toString('base64url'), provider: cfg.provider, amount, currency: cur };
    const description = ctx.fillTemplate(cfg.description || `${app.name}: ${form.name}`, { def: app, form, rec: { data }, appName: app.name }).trim() || app.name;
    const { ref, url } = await providerLink(pay, description);
    db.prepare("INSERT INTO payments (id, app_id, form_id, record_id, config_id, provider, provider_ref, url, amount, currency, status, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)")
      .run(pay.id, app.id, form.id, row.id, cfg.id, cfg.provider, ref, url, amount, cur, me?.id || null, Date.now());
    const st = form.fields.find((f) => f.name === cfg.statusField);
    setFields(form, row.id, { [cfg.linkField]: url, [cfg.statusField]: choice(st, PENDING, 'Awaiting payment') });
    ctx.auditLog?.('payment.link', { appId: app.id, target: `${form.name} / ${row.id}`, provider: cfg.provider, amount: money(amount, cur) });
    return out(db.prepare('SELECT * FROM payments WHERE id = ?').get(pay.id));
  }
  const out = (p) => ({ id: p.id, recordId: p.record_id, formId: p.form_id, config: p.config_id, provider: p.provider, url: p.url, amount: major(p.amount, p.currency), currency: p.currency,
    display: money(p.amount, p.currency), status: p.status, detail: p.detail, createdAt: p.created_at, paidAt: p.paid_at });

  // ---------- when the provider says it's paid ----------
  function settle(p, status, detail) {
    if (p.status === 'paid') return;   // a paid payment never goes back
    db.prepare('UPDATE payments SET status = ?, detail = ?, paid_at = ? WHERE id = ?').run(status, detail || null, status === 'paid' ? Date.now() : null, p.id);
    if (status !== 'paid') return;
    const row = db.prepare('SELECT * FROM apps WHERE id = ?').get(p.app_id); if (!row) return;
    const app = { ...JSON.parse(ctx.liveRow(row, null).definition), id: row.id, name: row.name };
    const cfg = (app.payments || []).find((c) => c.id === p.config_id), form = (app.forms || []).find((f) => f.id === p.form_id);
    ctx.auditLog?.('payment.paid', { appId: app.id, target: `${form?.name || ''} / ${p.record_id}`, provider: p.provider, amount: money(p.amount, p.currency) });
    if (!cfg || !form) return;
    const st = form.fields.find((f) => f.name === cfg.statusField);
    const data = setFields(form, p.record_id, { [cfg.statusField]: choice(st, PAID, 'Paid') }); if (!data) return;
    // "edit" workflows run for the payment, acting as the person who asked for it (or the record's creator / an admin)
    const rec = db.prepare('SELECT * FROM records WHERE id = ?').get(p.record_id);
    const actor = db.prepare('SELECT * FROM users WHERE id = ?').get(p.created_by || rec.created_by) || db.prepare("SELECT * FROM users WHERE role = 'admin' ORDER BY rowid LIMIT 1").get();
    try { const run = new ctx.WorkflowRun(app.id, app, actor); run.fire(form, ctx.recOut(rec), 'edit'); run.finish(); }
    catch (e) { log.error('workflows after a payment failed', { err: e }); }
    const who = [p.created_by, rec.created_by].filter(Boolean);
    ctx.notify?.({ userIds: [...new Set(who)], appId: app.id, title: `Payment received: ${money(p.amount, p.currency)}`, body: `${form.name} · ${p.provider === 'stripe' ? 'Stripe' : 'Razorpay'}`, link: { appId: app.id, formId: form.id, recordId: rec.id } });
  }
  const same = (a, b) => { const x = Buffer.from(String(a)), y = Buffer.from(String(b)); return x.length === y.length && crypto.timingSafeEqual(x, y); };
  function rawBody(req, max = 262144) {
    return new Promise((resolve, reject) => { const c = []; let n = 0; req.on('data', (d) => { n += d.length; if (n > max) { reject(new HttpError(413, 'Body too large')); req.destroy(); } else c.push(d); }); req.on('end', () => resolve(Buffer.concat(c))); req.on('error', reject); });
  }
  const firstTime = (provider, id) => { if (!id) return true; try { db.prepare('INSERT INTO payment_events (provider, event_id, at) VALUES (?, ?, ?)').run(provider, String(id).slice(0, 200), Date.now()); return true; } catch { return false; } };
  async function webhook(req, res, provider) {
    const p = PROVIDERS[provider]; if (!p) throw new HttpError(404, 'No such endpoint');
    const secret = p.hook(); if (!secret) throw new HttpError(503, `${p.label} webhooks are not set up (${provider === 'stripe' ? 'STRIPE_WEBHOOK_SECRET' : 'RAZORPAY_WEBHOOK_SECRET'})`);
    ctx.rateLimit('payhook|' + provider, 300, 60e3, 'Too many webhook calls');
    const raw = await rawBody(req);
    if (provider === 'stripe') {
      const parts = String(req.headers['stripe-signature'] || '').split(',').map((x) => x.trim().split('='));
      const t = parts.find(([k]) => k === 't')?.[1], v1 = parts.filter(([k]) => k === 'v1').map(([, v]) => v);
      const expect = t && crypto.createHmac('sha256', secret).update(`${t}.${raw.toString('utf8')}`).digest('hex');
      if (!t || !v1.some((v) => same(v, expect))) throw new HttpError(400, 'Invalid signature');
      if (Math.abs(Date.now() / 1000 - Number(t)) > 300) throw new HttpError(400, 'Signature too old');
    } else {
      const sig = String(req.headers['x-razorpay-signature'] || '');
      if (!sig || !same(sig, crypto.createHmac('sha256', secret).update(raw).digest('hex'))) throw new HttpError(400, 'Invalid signature');
    }
    let ev; try { ev = JSON.parse(raw.toString('utf8')); } catch { throw new HttpError(400, 'Invalid JSON'); }
    if (!firstTime(provider, provider === 'stripe' ? ev.id : req.headers['x-razorpay-event-id'])) return send(res, 200, { ok: true, duplicate: true });
    let obj, ref, status, paid, cur;
    if (provider === 'stripe') {
      obj = ev.data?.object || {}; ref = obj.id; cur = String(obj.currency || '').toUpperCase(); paid = obj.amount_total;
      status = { 'checkout.session.completed': obj.payment_status === 'paid' ? 'paid' : null, 'checkout.session.async_payment_succeeded': 'paid', 'checkout.session.async_payment_failed': 'failed', 'checkout.session.expired': 'expired' }[ev.type];
    } else {
      obj = ev.payload?.payment_link?.entity || {}; ref = obj.id; cur = String(obj.currency || '').toUpperCase(); paid = obj.amount_paid;
      status = { 'payment_link.paid': 'paid', 'payment_link.expired': 'expired', 'payment_link.cancelled': 'cancelled' }[ev.event];
    }
    const pay = ref && db.prepare('SELECT * FROM payments WHERE provider = ? AND provider_ref = ?').get(provider, String(ref));
    if (!status || !pay) return send(res, 200, { ok: true, ignored: true });   // other events, or not ours: acknowledge
    if (status === 'paid' && (Number(paid) !== pay.amount || cur !== pay.currency)) {
      db.prepare("UPDATE payments SET status = 'mismatch', detail = ? WHERE id = ? AND status != 'paid'").run(`paid ${money(Number(paid) || 0, cur || pay.currency)}, expected ${money(pay.amount, pay.currency)}`, pay.id);
      log.warn('payment amount mismatch', { payment: pay.id });
      return send(res, 200, { ok: true, mismatch: true });
    }
    settle(pay, status, provider === 'stripe' ? obj.payment_intent && `payment ${obj.payment_intent}` : obj.payments?.[0]?.payment_id && `payment ${obj.payments[0].payment_id}`);
    return send(res, 200, { ok: true });
  }

  // ---------- workflow action ----------
  ctx.extraActions = Object.assign(ctx.extraActions || {}, {
    async payment_link(x) {
      const app = { ...x.def, id: x.appId, name: x.appName }, cfg = (app.payments || []).find((c) => c.id === x.ac.payment);
      if (!cfg) throw new Error('the payment setting was deleted');
      if (x.event === 'delete') throw new Error('a deleted record can’t be paid');
      const p = await createLink(app, cfg, x.rec.id, null);
      return `payment link for ${p.display} (${cfg.provider}): ${p.url}`;
    },
  });

  const page = (title, text) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title>
<style>body{font-family:system-ui,sans-serif;background:#f6f7f9;color:#1c2230;display:grid;place-items:center;min-height:100vh;margin:0;padding:16px}div{background:#fff;padding:28px 32px;border-radius:10px;max-width:420px;box-shadow:0 1px 3px rgba(0,0,0,.1)}@media (prefers-color-scheme:dark){body{background:#12151c;color:#e6e8ee}div{background:#1b1f29}}</style></head><body><div><h1 style="margin-top:0;font-size:22px">${title}</h1><p>${text}</p></div></body></html>`;
  async function handle(req, res, parts, url, me) {
    if (req.method === 'GET' && parts[0] === 'pay' && parts.length === 2 && ['done', 'cancelled'].includes(parts[1])) {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'" });
      res.end(parts[1] === 'done' ? page('Thank you', 'Your payment is being confirmed. You can close this page – you’ll see it as paid shortly.') : page('Payment cancelled', 'Nothing was charged. You can use the same payment link again later.'));
      return true;
    }
    if (parts[0] !== 'api') return false;
    if (parts[1] === 'payments') {
      if (parts[2] === 'webhook' && req.method === 'POST' && parts.length === 4) return webhook(req, res, parts[3]).then(() => true);
      if (parts[2] === 'status' && req.method === 'GET') { if (!me) throw new HttpError(401, 'Not signed in'); need(canBuild(me), 'Only admins and developers can see payment settings'); return send(res, 200, status()), true; }
      throw new HttpError(404, 'No such endpoint');
    }
    if (parts[1] !== 'apps' || parts[3] !== 'payments') return false;
    if (!me) throw new HttpError(401, 'Not signed in');
    need(me.role !== 'portal' && ctx.canSeeApp(me, parts[2]), 'You do not have access to this app');
    const app = appOf(parts[2], me);
    if (parts.length === 4 && req.method === 'GET') {
      const rid = url.searchParams.get('record');
      const rows = rid ? db.prepare('SELECT * FROM payments WHERE app_id = ? AND record_id = ? ORDER BY created_at DESC LIMIT 50').all(app.id, rid)
        : db.prepare('SELECT * FROM payments WHERE app_id = ? ORDER BY created_at DESC LIMIT ?').all(app.id, Math.min(500, +url.searchParams.get('limit') || 100));
      const visible = canBuild(me) ? rows : rows.filter((p) => { const f = (app.forms || []).find((x) => x.id === p.form_id), r = db.prepare('SELECT * FROM records WHERE id = ?').get(p.record_id); return f && r && ctx.perms.canSee(ctx.perms.policy(me, app, app.id, f.id), me, r); });
      return send(res, 200, visible.map(out)), true;
    }
    if (parts.length === 6 && parts[5] === 'link' && req.method === 'POST') {
      const cfg = (app.payments || []).find((c) => c.id === parts[4]); if (!cfg) throw new HttpError(404, 'Payment setting not found');
      ctx.rateLimit('paylink|' + me.id, 30, 10 * 60e3, 'Too many payment links – wait a few minutes.');
      const b = await readBody(req);
      return send(res, 200, await createLink(app, cfg, b.recordId, me)), true;
    }
    throw new HttpError(404, 'No such endpoint');
  }
  return { handle, status };
};
