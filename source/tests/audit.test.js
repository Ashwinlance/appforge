// Feature #36 – record history and audit trail.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startServer, seed, uid } = require('./helpers');

let srv, S;
before(async () => { srv = await startServer(); S = await seed(srv); });
after(async () => srv.stop());
const hist = (c, id) => c('GET', `/api/apps/${S.appId}/records/${id}/history`);

test('#36 every create, change and delete is recorded with who did it and what changed', async () => {
  const r = (await S.user('POST', `/api/apps/${S.appId}/forms/Orders/records`, { data: { Qty: 2, Price: 5 } })).body;
  await S.dev('PATCH', `/api/apps/${S.appId}/forms/Orders/records/${r.id}`, { data: { Qty: 4 } });
  let h = (await hist(S.user, r.id)).body;
  assert.equal(h.length, 2);
  assert.equal(h[0].action, 'update');
  assert.equal(h[0].by, 'Dev');
  assert.deepEqual(h[0].changes, { Qty: [2, 4], Total: [10, 20] });   // only fields that changed, incl. the recomputed formula
  assert.equal(h[1].action, 'create');
  assert.equal(h[1].by, 'Uma');
  await S.admin('DELETE', `/api/apps/${S.appId}/forms/Orders/records/${r.id}`);
  h = (await hist(S.admin, r.id)).body;
  assert.equal(h[0].action, 'delete');
  assert.equal(h[0].by, 'Admin');
  assert.equal(h.length, 3, 'history survives the delete');
});

test('#36 changes saved through the builder sync are recorded too', async () => {
  const rec = { id: uid(), formId: S.ord.id, createdAt: Date.now(), data: { Qty: 1, Price: 1 } };
  await S.user('POST', `/api/apps/${S.appId}/sync`, { upserts: [rec] });
  await S.user('POST', `/api/apps/${S.appId}/sync`, { upserts: [{ ...rec, data: { ...rec.data, Status: 'Packed' } }] });
  const h = (await hist(S.user, rec.id)).body;
  assert.equal(h[0].changes.Status[1], 'Packed');
});

test('#36 saving without changes records nothing', async () => {
  const rec = { id: uid(), formId: S.ord.id, createdAt: Date.now(), data: { Qty: 1, Price: 1 } };
  await S.user('POST', `/api/apps/${S.appId}/sync`, { upserts: [rec] });
  await S.user('POST', `/api/apps/${S.appId}/sync`, { upserts: [rec] });
  assert.equal((await hist(S.user, rec.id)).body.length, 1);
});

test('#36 workflow changes are recorded (attributed to the person whose action ran it)', async () => {
  const def = (await S.admin('GET', `/api/apps/${S.appId}`)).body; delete def.records;
  def.workflows = [{ id: uid(), name: 'Pack big', formId: S.ord.id, event: 'create', cond: { field: 'Qty', op: '>', value: '50' }, actions: [{ type: 'set', field: 'Status', value: 'Packed' }] }];
  await S.admin('POST', `/api/apps/${S.appId}/sync`, { definition: def });
  const r = (await S.user('POST', `/api/apps/${S.appId}/forms/Orders/records`, { data: { Qty: 60, Price: 1 } })).body;
  const h = (await hist(S.user, r.id)).body;
  assert.ok(h.some((x) => x.action === 'update' && x.changes.Status?.[1] === 'Packed' && x.by === 'Uma'));
});

test('#36 history is only visible to people who can see the app', async () => {
  const r = (await S.admin('POST', `/api/apps/${S.appId}/forms/Orders/records`, { data: { Qty: 1 } })).body;
  const outsider = srv.client();
  await S.admin('POST', '/api/users', { name: 'Out', email: 'out@t.local', password: 'Opass-12345', role: 'user', apps: [] });
  await outsider('POST', '/api/login', { email: 'out@t.local', password: 'Opass-12345' });
  assert.equal((await hist(outsider, r.id)).status, 403);
  assert.equal((await hist(srv.client(), r.id)).status, 401);
});

test('#36 security events go to the audit log, which only admins can read', async () => {
  await srv.client()('POST', '/api/login', { email: 'admin@t.local', password: 'wrong-password' });
  await S.admin('POST', '/api/admin/backups', {});
  const r = await S.admin('GET', '/api/admin/audit?limit=200');
  assert.equal(r.status, 200);
  const acts = r.body.entries.map((e) => e.action);
  for (const a of ['auth.setup', 'auth.login', 'auth.login_failed', 'user.created', 'app.created', 'backup.created']) assert.ok(acts.includes(a), a);
  const failed = r.body.entries.find((e) => e.action === 'auth.login_failed');
  assert.equal(failed.target, 'admin@t.local');
  assert.ok(!JSON.stringify(r.body).includes('wrong-password'), 'passwords never logged');
  assert.equal((await S.user('GET', '/api/admin/audit')).status, 403);
  const only = (await S.admin('GET', '/api/admin/audit?action=user.created')).body.entries;
  assert.ok(only.length >= 2 && only.every((e) => e.action === 'user.created'));
});

test('#36 restoring a backup does not create fake history entries', async () => {
  const b = (await S.admin('POST', '/api/admin/backups', {})).body;
  const before = (await S.admin('GET', '/api/admin/audit?action=backup.restored')).body.entries.length;
  const r = (await S.admin('POST', `/api/apps/${S.appId}/forms/Orders/records`, { data: { Qty: 7 } })).body;
  await S.admin('POST', `/api/admin/backups/${b.name}/restore`, {});
  const h = (await hist(S.admin, r.id)).body;
  assert.equal(h.length, 0, 'the record created after the backup is gone, and so is its history – no "delete" entry from the restore');
  assert.equal((await S.admin('GET', '/api/admin/audit?action=backup.restored')).body.entries.length, before + 1);
});
