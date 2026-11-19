// Feature #31 – custom roles, record-level and field-level permissions, enforced on the server.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startServer, seed, uid, pw } = require('./helpers');

let srv, S, vik, vikU, def, R;
const rec = (data, createdAt = Date.now()) => ({ id: uid(), createdAt, data });
before(async () => {
  srv = await startServer(); S = await seed(srv);
  // a second user, and extra Orders fields: Rep (who handles it), Cost (secret), Discount (read-only for reps)
  const P = pw();
  vikU = (await S.admin('POST', '/api/users', { name: 'Vik', email: 'vik@t.local', password: P, role: 'user', apps: [S.appId] })).body;
  vik = srv.client(); await vik('POST', '/api/login', { email: 'vik@t.local', password: P });
  def = (await S.admin('GET', `/api/apps/${S.appId}`)).body; delete def.records;
  const ord = def.forms.find((f) => f.id === S.ord.id);
  ord.fields.push({ id: uid(), type: 'text', label: 'Rep', name: 'Rep' }, { id: uid(), type: 'currency', label: 'Cost', name: 'Cost' }, { id: uid(), type: 'number', label: 'Discount', name: 'Discount', default: 0 });
  R = { rep: uid(), viewer: uid(), nobody: uid() };
  def.permissions = { roles: [
    { id: R.rep, name: 'Sales rep', forms: {
      [S.ord.id]: { view: 'rule', rule: { match: 'any', rules: [{ field: 'Rep', op: '=', value: '$me.email' }] }, create: true, edit: 'all', delete: 'own', hidden: ['Cost'], readonly: ['Discount'] },
      [S.cust.id]: { view: 'all', create: false, edit: 'none', delete: 'none' } } },
    { id: R.viewer, name: 'Viewer', forms: { [S.ord.id]: { view: 'own', create: true, edit: 'own', delete: 'none' } } },
  ] };
  const seedRecs = [
    { ...rec({ Qty: 1, Price: 10, Rep: 'user@t.local', Cost: 4, Discount: 5 }), formId: S.ord.id },
    { ...rec({ Qty: 2, Price: 20, Rep: 'vik@t.local', Cost: 9, Discount: 0 }), formId: S.ord.id },
    { ...rec({ Qty: 3, Price: 30, Rep: 'someone@else', Cost: 12, Discount: 0 }), formId: S.ord.id },
  ];
  const r = await S.admin('POST', `/api/apps/${S.appId}/sync`, { definition: def, upserts: seedRecs });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const assign = await S.admin('PUT', `/api/apps/${S.appId}/members/${S.userU.id}`, { roleId: R.rep });
  assert.equal(assign.status, 200, JSON.stringify(assign.body));
});
after(() => srv.stop());

const orders = (c) => c('GET', `/api/apps/${S.appId}/forms/Orders/records`);
const appFor = async (c) => (await c('GET', `/api/apps/${S.appId}`)).body;

test('#31 members list shows users and their app role; only builders can assign roles', async () => {
  const m = (await S.admin('GET', `/api/apps/${S.appId}/members`)).body;
  assert.equal(m.find((x) => x.id === S.userU.id).roleId, R.rep);
  assert.equal(m.find((x) => x.id === vikU.id).roleId, null);
  assert.equal((await S.user('GET', `/api/apps/${S.appId}/members`)).status, 403);
  assert.equal((await S.user('PUT', `/api/apps/${S.appId}/members/${S.userU.id}`, { roleId: null })).status, 403);
  assert.equal((await S.admin('PUT', `/api/apps/${S.appId}/members/${vikU.id}`, { roleId: 'nope' })).status, 400);
});

test('#31 record-level rule: a rep sees only the orders where Rep = their email, everywhere', async () => {
  const list = (await orders(S.user)).body;
  assert.equal(list.total, 1);
  assert.equal(list.records[0].data.Rep, 'user@t.local');
  const app = await appFor(S.user);
  assert.equal(app.records[S.ord.id].length, 1);
  assert.equal(app.permissions, undefined, 'users do not receive the rules');
  assert.equal(app.myPermissions.role, 'Sales rep');
  const all = (await orders(S.admin)).body;
  const hidden = all.records.find((r) => r.data.Rep === 'vik@t.local');
  assert.equal((await S.user('GET', `/api/apps/${S.appId}/forms/Orders/records/${hidden.id}`)).status, 404);
  assert.equal((await S.user('PATCH', `/api/apps/${S.appId}/forms/Orders/records/${hidden.id}`, { data: { Qty: 99 } })).status, 404);
  assert.equal((await S.user('GET', `/api/apps/${S.appId}/records/${hidden.id}/history`)).status, 404, 'history of an invisible record');
  // sync can't change it either
  const s = await S.user('POST', `/api/apps/${S.appId}/sync`, { upserts: [{ id: hidden.id, formId: S.ord.id, createdAt: hidden.createdAt, data: { ...hidden.data, Qty: 99 } }] });
  assert.equal(s.status, 403);
  assert.equal((await S.admin('GET', `/api/apps/${S.appId}/forms/Orders/records/${hidden.id}`)).body.data.Qty, 2);
});

test('#31 hidden fields are never sent: list, single record, app load, write responses and history', async () => {
  const mine = (await orders(S.user)).body.records[0];
  assert.ok(!('Cost' in mine.data));
  assert.ok(!('Cost' in (await S.user('GET', `/api/apps/${S.appId}/forms/Orders/records/${mine.id}`)).body.data));
  assert.ok(!('Cost' in (await appFor(S.user)).records[S.ord.id][0].data));
  const p = await S.user('PATCH', `/api/apps/${S.appId}/forms/Orders/records/${mine.id}`, { data: { Qty: 4 } });
  assert.equal(p.status, 200); assert.ok(!('Cost' in p.body.data));
  await S.admin('PATCH', `/api/apps/${S.appId}/forms/Orders/records/${mine.id}`, { data: { Cost: 7 } });
  const h = (await S.user('GET', `/api/apps/${S.appId}/records/${mine.id}/history`)).body;
  assert.ok(h.length >= 2);
  assert.ok(h.every((e) => !('Cost' in e.changes)), JSON.stringify(h));
  assert.ok((await S.admin('GET', `/api/apps/${S.appId}/records/${mine.id}/history`)).body.some((e) => 'Cost' in e.changes), 'admins still see it');
});

test('#31 hidden and read-only fields cannot be changed by REST or sync, and keep their values', async () => {
  const mine = (await orders(S.user)).body.records[0];
  await S.user('PATCH', `/api/apps/${S.appId}/forms/Orders/records/${mine.id}`, { data: { Discount: 50, Cost: 0, Qty: 5 } });
  let now = (await S.admin('GET', `/api/apps/${S.appId}/forms/Orders/records/${mine.id}`)).body.data;
  assert.equal(now.Qty, 5); assert.equal(now.Discount, 5); assert.equal(now.Cost, 7);
  // the browser sends the whole (stripped) record when syncing
  const s = await S.user('POST', `/api/apps/${S.appId}/sync`, { upserts: [{ id: mine.id, formId: S.ord.id, createdAt: mine.createdAt, data: { ...mine.data, Qty: 6, Discount: 99 } }] });
  assert.equal(s.status, 200, JSON.stringify(s.body));
  now = (await S.admin('GET', `/api/apps/${S.appId}/forms/Orders/records/${mine.id}`)).body.data;
  assert.equal(now.Qty, 6); assert.equal(now.Discount, 5); assert.equal(now.Cost, 7, 'hidden value not wiped by a sync that lacks it');
  const back = s.body.records.find((r) => r.id === mine.id);
  assert.ok(back, 'the corrected record is sent back'); assert.equal(back.data.Discount, 5); assert.ok(!('Cost' in back.data));
  // a new record: read-only gets its default, hidden can't be set
  const c = await S.user('POST', `/api/apps/${S.appId}/forms/Orders/records`, { data: { Qty: 1, Rep: 'user@t.local', Discount: 80, Cost: 1 } });
  assert.equal(c.status, 201);
  now = (await S.admin('GET', `/api/apps/${S.appId}/forms/Orders/records/${c.body.id}`)).body.data;
  assert.equal(now.Discount, 0); assert.equal(now.Cost, undefined);
});

test('#31 create/edit/delete rights per form', async () => {
  // reps can't add or change customers, but can see them
  assert.equal((await S.user('GET', `/api/apps/${S.appId}/forms/Customers/records`)).body.total, 1);
  assert.equal((await S.user('POST', `/api/apps/${S.appId}/forms/Customers/records`, { data: { Name: 'X' } })).status, 403);
  assert.equal((await S.user('PATCH', `/api/apps/${S.appId}/forms/Customers/records/${S.asha.id}`, { data: { Name: 'Y' } })).status, 403);
  assert.equal((await S.user('DELETE', `/api/apps/${S.appId}/forms/Customers/records/${S.asha.id}`)).status, 403);
  const sc = await S.user('POST', `/api/apps/${S.appId}/sync`, { upserts: [{ id: uid(), formId: S.cust.id, createdAt: Date.now(), data: { Name: 'Z' } }] });
  assert.equal(sc.status, 403);
  // delete own only: the seeded order (created by admin) can't be deleted, one they created can
  const theirs = (await orders(S.user)).body.records.find((r) => r.createdBy !== S.userU.id);
  assert.equal((await S.user('DELETE', `/api/apps/${S.appId}/forms/Orders/records/${theirs.id}`)).status, 403);
  assert.equal((await S.user('POST', `/api/apps/${S.appId}/sync`, { deletes: [theirs.id] })).status, 403);
  const own = (await S.user('POST', `/api/apps/${S.appId}/forms/Orders/records`, { data: { Qty: 1, Rep: 'user@t.local' } })).body;
  assert.equal((await S.user('DELETE', `/api/apps/${S.appId}/forms/Orders/records/${own.id}`)).status, 200);
});

test('#31 "own" view role, the default role, and forms a role does not mention', async () => {
  // Vik has no role yet → standard access: sees all 3+ orders
  assert.ok((await orders(vik)).body.total >= 3);
  await S.admin('PUT', `/api/apps/${S.appId}/members/${vikU.id}`, { roleId: R.viewer });
  assert.equal((await orders(vik)).body.total, 0, 'own: none created by Vik yet');
  const mine = await vik('POST', `/api/apps/${S.appId}/forms/Orders/records`, { data: { Qty: 2 } });
  assert.equal(mine.status, 201);
  assert.equal((await orders(vik)).body.total, 1);
  assert.equal((await vik('DELETE', `/api/apps/${S.appId}/forms/Orders/records/${mine.body.id}`)).status, 403, 'viewer cannot delete');
  // Customers isn't in the Viewer role → no access
  assert.equal((await vik('GET', `/api/apps/${S.appId}/forms/Customers/records`)).status, 403);
  assert.equal((await appFor(vik)).records[S.cust.id].length, 0);
  // the app's default role applies to members without their own role
  await S.admin('PUT', `/api/apps/${S.appId}/members/${vikU.id}`, { roleId: null });
  const d = (await S.admin('GET', `/api/apps/${S.appId}`)).body; delete d.records;
  d.permissions.defaultRoleId = R.viewer;
  assert.equal((await S.admin('POST', `/api/apps/${S.appId}/sync`, { definition: d })).status, 200);
  assert.equal((await orders(vik)).body.total, 1);
  assert.equal((await appFor(vik)).myPermissions.role, 'Viewer');
});

test('#31 builders are unaffected and users cannot change permissions through sync', async () => {
  assert.ok((await orders(S.dev)).body.total >= 4);
  const r = await S.user('POST', `/api/apps/${S.appId}/sync`, { definition: { ...def, permissions: null } });
  assert.equal(r.status, 403);
  assert.equal((await orders(S.user)).body.total >= 1, true);
  assert.ok((await S.admin('GET', '/api/admin/audit?action=permissions.role_assigned')).body.entries.length >= 3, 'role changes are audited');
});
