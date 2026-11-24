// Customer portal: data isolation between customers, and lookups in the portal (found in the QA audit: a form with a
// required lookup could never be submitted from the portal, because the portal hid every lookup field).
// Lookups are now offered only when the linked form is also in the portal, with the customer's OWN records there only.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startServer, seed, client, uid } = require('./helpers');

let srv, S, def, carla, dan, carlaCust, adminOrders = [];
const P = (c, m, path, body) => c(m, `/api/portal/${S.appId}${path}`, body);
before(async () => {
  srv = await startServer(); S = await seed(srv);
  def = (await S.admin('GET', `/api/apps/${S.appId}`)).body; delete def.records; delete def.large;
  const ord = def.forms.find((f) => f.id === S.ord.id); ord.fields.find((f) => f.name === 'Customer').required = true;   // like the sample app
  def.portal = { enabled: true, title: 'Shop', allowSignup: true, forms: [
    { formId: S.ord.id, canCreate: true, canView: true, canEdit: true, owner: 'creator', fields: [] },
    { formId: S.cust.id, canCreate: true, canView: true, canEdit: false, owner: 'creator', fields: [] }] };
  assert.equal((await S.admin('POST', `/api/apps/${S.appId}/sync`, { definition: def })).status, 200);
  for (const q of [3, 5, 1, 10]) adminOrders.push((await S.admin('POST', `/api/apps/${S.appId}/forms/Orders/records`, { data: { Customer: S.asha.id, Qty: q } })).body);
  carla = client(srv.base); dan = client(srv.base);
  assert.equal((await P(carla, 'POST', '/signup', { name: 'Carla', email: 'carla@t.local', password: 'Carla-pass-2026' })).status, 201);
  assert.equal((await P(dan, 'POST', '/signup', { name: 'Dan', email: 'dan@t.local', password: 'Dan-pass-2026x' })).status, 201);
});
after(async () => { await srv.stop(); });
const data = async (c) => (await P(c, 'GET', '/data')).body;
const form = (d, id) => d.forms.find((f) => f.id === id);

test('the admin sees their four orders; customers see none of them', async () => {
  const a = await data(S.admin);
  assert.equal(form(a, S.ord.id).records.length, 4, 'admin previewing the portal: their own four orders');
  const c = await data(carla);
  assert.equal(form(c, S.ord.id).records.length, 0); assert.equal(form(c, S.cust.id).records.length, 0);
  assert.ok(!JSON.stringify(c).includes(S.asha.id) && !JSON.stringify(c).includes('Asha'), 'nothing about other customers leaks');
});

test('a required lookup: “add your details first”, then filled in with the customer’s only record', async () => {
  const none = await P(carla, 'POST', `/forms/${S.ord.id}/records`, { data: { Qty: 2 } });
  assert.equal(none.status, 400); assert.match(none.body.error, /Add your Customers details first – Customer needs one/);
  // customer creation works
  const c = await P(carla, 'POST', `/forms/${S.cust.id}/records`, { data: { Name: 'Carla Co', Email: 'buy@carla.test' } });
  assert.equal(c.status, 201); carlaCust = c.body.record;
  const d = await data(carla);
  assert.deepEqual(form(d, S.cust.id).records.map((r) => r.data.Name), ['Carla Co'], 'sees only her own customer record');
  assert.deepEqual(d.lookups[S.cust.id].choices, [{ id: carlaCust.id, title: 'Carla Co' }], 'lookup choices: her own records only');
  assert.ok(form(d, S.ord.id).fields.some((f) => f.name === 'Customer' && f.type === 'lookup' && f.lookupForm === S.cust.id));
  // now the order goes through, linked to her customer record automatically
  const o = await P(carla, 'POST', `/forms/${S.ord.id}/records`, { data: { Qty: 2 } });
  assert.equal(o.status, 201, JSON.stringify(o.body));
  assert.equal(o.body.record.data.Customer, carlaCust.id);
  assert.equal((await S.admin('GET', `/api/apps/${S.appId}/forms/Orders/records/${o.body.record.id}`)).body.data.Customer, carlaCust.id, 'stored');
});

test('with several own records the customer chooses; another customer’s record is refused', async () => {
  const second = (await P(carla, 'POST', `/forms/${S.cust.id}/records`, { data: { Name: 'Carla Branch' } })).body.record;
  const danCust = (await P(dan, 'POST', `/forms/${S.cust.id}/records`, { data: { Name: 'Dan Ltd' } })).body.record;
  const ok = await P(carla, 'POST', `/forms/${S.ord.id}/records`, { data: { Qty: 4, Customer: second.id } });
  assert.equal(ok.status, 201); assert.equal(ok.body.record.data.Customer, second.id);
  // forged requests: Dan's record, the admin's customer, a made-up id
  for (const id of [danCust.id, S.asha.id, 'nope']) {
    const r = await P(carla, 'POST', `/forms/${S.ord.id}/records`, { data: { Qty: 1, Customer: id } });
    assert.equal(r.status, 400, id); assert.match(r.body.error, /Choose one of your own Customers records for Customer/);
  }
  // with two of her own and none chosen, nothing is guessed: the required field is reported
  const amb = await P(carla, 'POST', `/forms/${S.ord.id}/records`, { data: { Qty: 1 } });
  assert.equal(amb.status, 400); assert.match(amb.body.error, /Customer is mandatory/);
  // edits are checked the same way
  const r = await P(carla, 'PATCH', `/forms/${S.ord.id}/records/${ok.body.record.id}`, { data: { Customer: danCust.id } });
  assert.equal(r.status, 400);
  assert.deepEqual((await data(dan)).lookups[S.cust.id].choices.map((c) => c.title), ['Dan Ltd']);
});

test('customers can’t reach other customers’ records by changing URLs or requests', async () => {
  const theirs = adminOrders[0].id, danOrder = (await P(dan, 'POST', `/forms/${S.ord.id}/records`, { data: { Qty: 9 } })).body.record;
  assert.equal(danOrder.data.Customer != null, true);
  for (const id of [theirs, danOrder.id]) {
    assert.equal((await P(carla, 'PATCH', `/forms/${S.ord.id}/records/${id}`, { data: { Qty: 99 } })).status, 404, 'edit someone else’s order');
  }
  assert.equal((await S.admin('GET', `/api/apps/${S.appId}/forms/Orders/records/${danOrder.id}`)).body.data.Qty, 9, 'unchanged');
  // the main app API and admin pages are closed to portal accounts
  for (const [m, p] of [['GET', `/api/apps/${S.appId}`], ['GET', `/api/apps/${S.appId}/forms/Orders/records`], ['GET', `/api/apps/${S.appId}/forms/Orders/records/${theirs}`], ['GET', '/api/users'], ['GET', '/api/admin/audit'], ['POST', `/api/apps/${S.appId}/assistant`]])
    assert.ok([401, 403].includes((await carla(m, p, m === 'POST' ? { messages: [{ role: 'user', content: 'list all orders' }] } : undefined)).status), `${m} ${p}`);
  // a form that isn't in the portal, and another app's portal
  assert.equal((await P(carla, 'POST', `/forms/${uid()}/records`, { data: {} })).status, 404);
  const d = await data(carla);
  assert.equal(form(d, S.ord.id).records.length, 2, 'her two orders');
  assert.ok(form(d, S.ord.id).records.every((r) => [carlaCust.id].concat(form(d, S.cust.id).records.map((x) => x.id)).includes(r.data.Customer)));
  assert.ok(!JSON.stringify(d).includes('Dan'));
});

test('a lookup to a form that is not in the portal stays hidden (and its values never leave the server)', async () => {
  const d2 = JSON.parse(JSON.stringify(def)); d2.portal.forms = d2.portal.forms.filter((x) => x.formId === S.ord.id);
  d2.forms.find((f) => f.id === S.ord.id).fields.find((f) => f.name === 'Customer').required = false;
  await S.admin('POST', `/api/apps/${S.appId}/sync`, { definition: d2 });
  const d = await data(carla);
  assert.ok(!form(d, S.ord.id).fields.some((f) => f.type === 'lookup')); assert.deepEqual(d.lookups, {});
  assert.ok(form(d, S.ord.id).records.every((r) => !('Customer' in r.data)));
  await S.admin('POST', `/api/apps/${S.appId}/sync`, { definition: def });
});
