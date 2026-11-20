// Feature #48 – payments with Stripe Checkout and Razorpay Payment Links, against local mocks of both APIs (test keys
// only; no real accounts). Webhooks are signed exactly as the providers sign them.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const crypto = require('node:crypto');
const { startServer, seed, uid, wait } = require('./helpers');

const calls = []; let n = 0;
const mock = http.createServer((req, res) => {
  const c = []; req.on('data', (d) => c.push(d)); req.on('end', () => {
    const raw = Buffer.concat(c).toString(); res.setHeader('Content-Type', 'application/json');
    if (req.url === '/v1/checkout/sessions') {
      const b = Object.fromEntries(new URLSearchParams(raw)); calls.push({ p: 'stripe', auth: req.headers.authorization, idem: req.headers['idempotency-key'], b });
      if (b['line_items[0][price_data][unit_amount]'] === '666') { res.statusCode = 400; return res.end(JSON.stringify({ error: { message: 'Amount too small' } })); }
      const id = 'cs_test_' + ++n; return res.end(JSON.stringify({ id, url: `https://checkout.stripe.com/c/pay/${id}` }));
    }
    if (req.url === '/v1/payment_links') {
      const b = JSON.parse(raw); calls.push({ p: 'razorpay', auth: req.headers.authorization, b });
      const id = 'plink_' + ++n; return res.end(JSON.stringify({ id, short_url: `https://rzp.io/i/${id}`, status: 'created' }));
    }
    res.statusCode = 404; res.end('{}');
  });
});
const ENV = { STRIPE_SECRET_KEY: 'sk_test_mock123', STRIPE_WEBHOOK_SECRET: 'whsec_test_abc', RAZORPAY_KEY_ID: 'rzp_test_key', RAZORPAY_KEY_SECRET: 'rzp_secret', RAZORPAY_WEBHOOK_SECRET: 'rzp_hook_secret', ALLOW_PRIVATE_WEBHOOKS: 'true' };
let srv, S, def, inv, stripeCfg, rzpCfg, outsider;
const stripeHook = async (event, { secret = ENV.STRIPE_WEBHOOK_SECRET, t = Math.floor(Date.now() / 1000) } = {}) => {
  const body = JSON.stringify(event), sig = crypto.createHmac('sha256', secret).update(`${t}.${body}`).digest('hex');
  return fetch(srv.base + '/api/payments/webhook/stripe', { method: 'POST', headers: { 'Content-Type': 'application/json', 'Stripe-Signature': `t=${t},v1=${sig}` }, body });
};
const rzpHook = async (event, { secret = ENV.RAZORPAY_WEBHOOK_SECRET, id = 'evt_' + uid() } = {}) => {
  const body = JSON.stringify(event);
  return fetch(srv.base + '/api/payments/webhook/razorpay', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Razorpay-Signature': crypto.createHmac('sha256', secret).update(body).digest('hex'), 'X-Razorpay-Event-Id': id }, body });
};
before(async () => {
  await new Promise((r) => mock.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${mock.address().port}`;
  srv = await startServer({ ...ENV, STRIPE_API_BASE: base, RAZORPAY_API_BASE: base }); S = await seed(srv);
  def = (await S.admin('GET', `/api/apps/${S.appId}`)).body; delete def.records; delete def.large;
  inv = { id: uid(), name: 'Invoices', fields: [{ id: uid(), type: 'text', label: 'Number', name: 'Number' }, { id: uid(), type: 'currency', label: 'Amount', name: 'Amount' },
    { id: uid(), type: 'dropdown', label: 'Payment', name: 'Payment', options: ['Unpaid', 'Awaiting payment', 'Paid'] }, { id: uid(), type: 'url', label: 'Pay link', name: 'Pay_link' }, { id: uid(), type: 'text', label: 'Log', name: 'Log' }] };
  def.forms.push(inv);
  stripeCfg = { id: 'pcS', name: 'Pay by card', formId: inv.id, provider: 'stripe', amountField: 'Amount', currency: 'inr', description: 'Invoice {{Number}}', statusField: 'Payment', linkField: 'Pay_link' };
  rzpCfg = { id: 'pcR', name: 'Pay by UPI', formId: inv.id, provider: 'razorpay', amountField: 'Amount', currency: 'INR', description: 'Invoice {{Number}}', statusField: 'Payment', linkField: 'Pay_link' };
  def.payments = [stripeCfg, rzpCfg];
  def.workflows = [{ id: uid(), name: 'When paid', formId: inv.id, event: 'edit', cond: { field: 'Payment', op: '=', value: 'Paid' }, actions: [{ type: 'set', field: 'Log', value: 'thanked' }] }];
  assert.equal((await S.admin('POST', `/api/apps/${S.appId}/sync`, { definition: def })).status, 200);
  const P = 'T' + crypto.randomUUID(); await S.admin('POST', '/api/users', { name: 'Olive', email: 'olive@t.local', password: P, role: 'user', apps: [] });
  outsider = srv.client(); await outsider('POST', '/api/login', { email: 'olive@t.local', password: P });
});
after(async () => { mock.close(); await srv.stop(); });
const newInvoice = async (data) => (await S.user('POST', `/api/apps/${S.appId}/forms/Invoices/records`, { data })).body;
const getRec = async (id) => (await S.admin('GET', `/api/apps/${S.appId}/forms/Invoices/records/${id}`)).body;
const link = (cfg, recordId, c = S.user) => c('POST', `/api/apps/${S.appId}/payments/${cfg}/link`, { recordId });

let card;
test('#48 Stripe Checkout: a payment link for the record’s amount, saved into the record and reused while unpaid', async () => {
  const rec = await newInvoice({ Number: 'INV-1', Amount: 1499.5, Payment: 'Unpaid' });
  const r = await link('pcS', rec.id);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  card = r.body;
  assert.equal(card.url, `https://checkout.stripe.com/c/pay/cs_test_${n}`); assert.equal(card.status, 'pending'); assert.equal(card.amount, 1499.5); assert.equal(card.currency, 'INR');
  const c = calls.at(-1);
  assert.equal(c.auth, 'Bearer sk_test_mock123'); assert.equal(c.idem, card.id);
  assert.equal(c.b['line_items[0][price_data][unit_amount]'], '149950', 'in paise');
  assert.equal(c.b['line_items[0][price_data][currency]'], 'inr'); assert.equal(c.b['line_items[0][price_data][product_data][name]'], 'Invoice INV-1');
  assert.equal(c.b.mode, 'payment'); assert.equal(c.b['metadata[appforge_payment]'], card.id); assert.match(c.b.success_url, /\/pay\/done$/);
  const saved = await getRec(rec.id);
  assert.equal(saved.data.Pay_link, card.url); assert.equal(saved.data.Payment, 'Awaiting payment');
  assert.equal((await link('pcS', rec.id)).body.id, card.id, 'the same link again');
  assert.equal(calls.length, 1);
  // returning to /pay/done changes nothing – only the signed webhook does
  const done = await fetch(srv.base + '/pay/done'); assert.equal(done.status, 200); assert.match(await done.text(), /being confirmed/);
  assert.equal((await getRec(rec.id)).data.Payment, 'Awaiting payment');
  card.recordId = rec.id;
});

test('#48 Stripe webhook: only a correctly signed, recent event with the right amount marks it paid; then workflows run', async () => {
  const ev = (over = {}) => ({ id: 'evt_' + uid(), type: 'checkout.session.completed', data: { object: { id: `cs_test_1`, payment_status: 'paid', amount_total: 149950, currency: 'inr', payment_intent: 'pi_1', ...over } } });
  assert.equal((await stripeHook(ev(), { secret: 'whsec_wrong' })).status, 400, 'wrong secret');
  assert.equal((await stripeHook(ev(), { t: Math.floor(Date.now() / 1000) - 3600 })).status, 400, 'replayed old event');
  const forged = await fetch(srv.base + '/api/payments/webhook/stripe', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(ev()) });
  assert.equal(forged.status, 400, 'unsigned');
  assert.equal((await getRec(card.recordId)).data.Payment, 'Awaiting payment');
  // a different amount is not accepted as paid
  assert.deepEqual(await (await stripeHook(ev({ amount_total: 100 }))).json(), { ok: true, mismatch: true });
  let p = (await S.admin('GET', `/api/apps/${S.appId}/payments?record=${card.recordId}`)).body[0];
  assert.equal(p.status, 'mismatch'); assert.match(p.detail, /expected ₹1,499.50/);
  // the real one (a fresh link for the same record, since the mismatched one is no longer pending)
  const again = (await link('pcS', card.recordId)).body;
  const good = { id: 'evt_' + uid(), type: 'checkout.session.completed', data: { object: { id: again.url.split('/').pop(), payment_status: 'paid', amount_total: 149950, currency: 'inr', payment_intent: 'pi_2' } } };
  assert.equal((await stripeHook(good)).status, 200);
  const rec = await getRec(card.recordId);
  assert.equal(rec.data.Payment, 'Paid');
  assert.equal(rec.data.Log, 'thanked', 'the "edit" workflow ran');
  p = (await S.admin('GET', `/api/apps/${S.appId}/payments?record=${card.recordId}`)).body.find((x) => x.id === again.id);
  assert.equal(p.status, 'paid'); assert.ok(p.paidAt); assert.equal(p.detail, 'payment pi_2');
  // the same event delivered twice is acknowledged and ignored
  assert.deepEqual(await (await stripeHook(good)).json(), { ok: true, duplicate: true });
  // an expired event can't undo a payment
  await stripeHook({ id: 'evt_' + uid(), type: 'checkout.session.expired', data: { object: { id: good.data.object.id } } });
  assert.equal((await S.admin('GET', `/api/apps/${S.appId}/payments?record=${card.recordId}`)).body.find((x) => x.id === again.id).status, 'paid');
  // nobody can ask a paid record for money again
  assert.equal((await link('pcS', card.recordId)).status, 409);
  // the person who asked is notified; the audit log has it
  const inbox = (await S.user('GET', '/api/notifications')).body;
  assert.ok(inbox.items.some((x) => x.title === 'Payment received: ₹1,499.50'));
  assert.ok((await S.admin('GET', '/api/admin/audit?action=payment.paid')).body.entries.length >= 1);
});

test('#48 Razorpay Payment Link: created with basic auth in paise; the signed webhook marks it paid', async () => {
  const rec = await newInvoice({ Number: 'INV-2', Amount: 250 });
  const r = (await link('pcR', rec.id)).body;
  assert.match(r.url, /^https:\/\/rzp\.io\/i\/plink_\d+$/);
  const c = calls.at(-1);
  assert.equal(c.auth, 'Basic ' + Buffer.from('rzp_test_key:rzp_secret').toString('base64'));
  assert.deepEqual({ amount: c.b.amount, currency: c.b.currency, reference_id: c.b.reference_id, description: c.b.description, accept_partial: c.b.accept_partial }, { amount: 25000, currency: 'INR', reference_id: r.id, description: 'Invoice INV-2', accept_partial: false });
  const plink = r.url.split('/').pop();
  const ev = { event: 'payment_link.paid', payload: { payment_link: { entity: { id: plink, amount: 25000, amount_paid: 25000, currency: 'INR', status: 'paid', reference_id: r.id, payments: [{ payment_id: 'pay_RZ1' }] } } } };
  assert.equal((await rzpHook(ev, { secret: 'nope' })).status, 400);
  assert.equal((await getRec(rec.id)).data.Payment, 'Awaiting payment');
  const id = 'evt_' + uid();
  assert.equal((await rzpHook(ev, { id })).status, 200);
  assert.equal((await getRec(rec.id)).data.Payment, 'Paid');
  assert.deepEqual(await (await rzpHook(ev, { id })).json(), { ok: true, duplicate: true });
  // events about payments that aren't ours are acknowledged and ignored
  assert.deepEqual(await (await rzpHook({ event: 'payment_link.paid', payload: { payment_link: { entity: { id: 'plink_other' } } } })).json(), { ok: true, ignored: true });
});

test('#48 a workflow creates the link; access, amounts and settings are checked', async () => {
  const d = (await S.admin('GET', `/api/apps/${S.appId}`)).body; delete d.records; delete d.large;
  d.workflows.push({ id: uid(), name: 'Bill', formId: inv.id, event: 'create', cond: null, actions: [{ type: 'payment_link', payment: 'pcR' }] });
  await S.admin('POST', `/api/apps/${S.appId}/sync`, { definition: d });
  const rec = await newInvoice({ Number: 'INV-3', Amount: 99 });
  let got; for (let i = 0; i < 80 && !got?.data.Pay_link; i++) { await wait(100); got = await getRec(rec.id); }
  assert.match(got.data.Pay_link, /^https:\/\/rzp\.io\/i\//); assert.equal(got.data.Payment, 'Awaiting payment');
  const runs = (await S.admin('GET', `/api/apps/${S.appId}/workflow-runs?limit=20`)).body;
  assert.ok(runs.some((r) => r.ok && /payment link for ₹99.00 \(razorpay\)/.test(r.detail)));
  // zero / missing amount, unknown setting, outsider, provider error, not signed in
  const zero = await newInvoice({ Number: 'INV-0', Amount: 0 });
  assert.match((await link('pcS', zero.id)).body.error, /Amount must be more than 0/);
  assert.equal((await link('nope', zero.id)).status, 404);
  assert.equal((await link('pcS', zero.id, outsider)).status, 403);
  assert.equal((await link('pcS', zero.id, srv.client())).status, 401);
  const bad = await newInvoice({ Number: 'INV-X', Amount: 6.66 });
  const e = await link('pcS', bad.id); assert.equal(e.status, 502); assert.match(e.body.error, /Stripe refused the payment: Amount too small/);
  // the server keeps only known settings and providers
  const st = (await S.admin('GET', `/api/apps/${S.appId}`)).body.payments.find((x) => x.id === 'pcS');
  assert.equal(st.currency, 'INR'); assert.equal(st.provider, 'stripe');
});

test('#48 provider status for builders: test mode, webhook address – and no secrets', async () => {
  const s = (await S.dev('GET', '/api/payments/status')).body;
  assert.equal(s.stripe.configured, true); assert.equal(s.stripe.mode, 'test'); assert.equal(s.razorpay.mode, 'test');
  assert.match(s.stripe.webhookUrl, /\/api\/payments\/webhook\/stripe$/);
  const text = JSON.stringify(s); for (const v of Object.values(ENV)) if (v.length > 4 && v !== 'true') assert.ok(!text.includes(v), 'secret leaked: ' + v);
  assert.equal((await S.user('GET', '/api/payments/status')).status, 403);
  const list = JSON.stringify((await S.admin('GET', `/api/apps/${S.appId}/payments`)).body);
  assert.ok(!list.includes('sk_test') && !list.includes('rzp_secret'));
});

test('#48 live keys are refused unless live payments are switched on; not set up gives a clear error', async () => {
  const live = await startServer({ STRIPE_SECRET_KEY: 'sk_live_xyz', STRIPE_WEBHOOK_SECRET: 'whsec_x' }); const L = await seed(live);
  try {
    const d = (await L.admin('GET', `/api/apps/${L.appId}`)).body; delete d.records; delete d.large;
    d.payments = [{ id: 'p1', name: 'Pay', formId: L.ord.id, provider: 'stripe', amountField: 'Qty' }, { id: 'p2', name: 'UPI', formId: L.ord.id, provider: 'razorpay', amountField: 'Qty' }];
    await L.admin('POST', `/api/apps/${L.appId}/sync`, { definition: d });
    const o = (await L.admin('POST', `/api/apps/${L.appId}/forms/Orders/records`, { data: { Qty: 2 } })).body;
    const r = await L.admin('POST', `/api/apps/${L.appId}/payments/p1/link`, { recordId: o.id });
    assert.equal(r.status, 503); assert.match(r.body.error, /live payments are off \(set PAYMENTS_ALLOW_LIVE=true/);
    assert.equal((await L.admin('GET', '/api/payments/status')).body.stripe.mode, 'live');
    const r2 = await L.admin('POST', `/api/apps/${L.appId}/payments/p2/link`, { recordId: o.id });
    assert.equal(r2.status, 503); assert.match(r2.body.error, /Razorpay is not set up on the server \(RAZORPAY_KEY_ID/);
    assert.equal((await fetch(live.base + '/api/payments/webhook/razorpay', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).status, 503);
  } finally { await live.stop(); }
});

test('#48 two requests at the same moment get one link, not two checkouts', async () => {
  const rec = await newInvoice({ Number: 'INV-C', Amount: 10 });
  const stripeCalls = () => calls.filter((c) => c.p === 'stripe').length, before = stripeCalls();
  const [a, b] = await Promise.all([link('pcS', rec.id), link('pcS', rec.id)]);
  assert.equal(a.body.id, b.body.id, JSON.stringify([a.body, b.body])); assert.equal(stripeCalls(), before + 1);
});
