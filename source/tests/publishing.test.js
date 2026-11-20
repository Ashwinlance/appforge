// Feature #41 – draft / staging / production versions with publishing.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startServer, seed, uid, pw } = require('./helpers');

let srv, S, tess, tessU;
before(async () => {
  srv = await startServer(); S = await seed(srv);
  const P = pw(); tessU = (await S.admin('POST', '/api/users', { name: 'Tess', email: 'tess@t.local', password: P, role: 'user', apps: [S.appId] })).body;
  tess = srv.client(); await tess('POST', '/api/login', { email: 'tess@t.local', password: P });
});
after(() => srv.stop());

const draft = async () => { const d = (await S.admin('GET', `/api/apps/${S.appId}`)).body; delete d.records; delete d.large; delete d.env; delete d.version; return d; };
const saveDraft = async (d) => assert.equal((await S.admin('POST', `/api/apps/${S.appId}/sync`, { definition: d })).status, 200);
const fieldsSeen = async (c) => (await c('GET', `/api/apps/${S.appId}`)).body.forms.find((f) => f.id === S.ord.id).fields.map((x) => x.name);
const status = async () => (await S.admin('GET', `/api/apps/${S.appId}/publishing`)).body;

test('#41 off by default: design changes reach everyone at once (as before)', async () => {
  const d = await draft(); d.forms.find((f) => f.id === S.ord.id).fields.push({ id: uid(), type: 'text', label: 'Early', name: 'Early' }); await saveDraft(d);
  assert.ok((await fieldsSeen(S.user)).includes('Early'));
  assert.equal((await status()).enabled, false);
  assert.equal((await S.user('GET', `/api/apps/${S.appId}`)).body.env, undefined);
});

test('#41 with publishing on, draft changes stay with the builders until published', async () => {
  assert.equal((await S.user('POST', `/api/apps/${S.appId}/publishing`, { enabled: true })).status, 403, 'users can’t publish');
  assert.equal((await S.admin('POST', `/api/apps/${S.appId}/publishing`, { enabled: true })).status, 200);
  let st = await status(); assert.equal(st.enabled, true); assert.equal(st.production, 1);
  const d = await draft(); d.forms.find((f) => f.id === S.ord.id).fields.push({ id: uid(), type: 'text', label: 'Notes', name: 'Notes' }); await saveDraft(d);
  assert.ok((await fieldsSeen(S.admin)).includes('Notes'), 'the builder sees the draft');
  assert.ok(!(await fieldsSeen(S.user)).includes('Notes'), 'users see production');
  assert.equal((await S.user('GET', `/api/apps/${S.appId}`)).body.env, 'production');
  // builders can preview production
  assert.ok(!(await fieldsSeen((m, p, b) => S.admin(m, p + '?env=production', b))).includes('Notes'));
  st = await status(); assert.deepEqual(st.draftChanges, ['Orders: new field “Notes”']);
  // the REST API follows the same rule
  const r = await S.user('POST', `/api/apps/${S.appId}/forms/Orders/records`, { data: { Qty: 1, Notes: 'ignored' } });
  assert.equal(r.status, 201); assert.equal(r.body.data.Notes, undefined);
});

test('#41 testers see staging; publishing to production brings it to everyone', async () => {
  await S.admin('PUT', `/api/apps/${S.appId}/testers/${tessU.id}`, { tester: true });
  let p = await S.admin('POST', `/api/apps/${S.appId}/publish`, { env: 'staging', notes: 'Notes field for testing' });
  assert.equal(p.status, 200); assert.equal(p.body.version, 2);
  assert.ok((await fieldsSeen(tess)).includes('Notes'), 'tester sees staging');
  assert.ok(!(await fieldsSeen(S.user)).includes('Notes'), 'others still see production');
  const st = await status(); assert.equal(st.staging, 2); assert.deepEqual(st.stagingChanges, ['Orders: new field “Notes”']);
  const stagingId = st.versions.find((v) => v.version === 2).id;
  p = await S.admin('POST', `/api/apps/${S.appId}/publish`, { env: 'production', versionId: stagingId, notes: 'Promoted' });
  assert.equal(p.body.version, 3);
  assert.ok((await fieldsSeen(S.user)).includes('Notes'));
  assert.deepEqual((await status()).draftChanges, []);
  const audit = (await S.admin('GET', '/api/admin/audit?action=app.published')).body.entries;
  assert.equal(audit.length, 2);
});

test('#41 workflows only run once published', async () => {
  const d = await draft();
  d.workflows = [{ id: uid(), name: 'Auto pack', formId: S.ord.id, event: 'create', cond: null, actions: [{ type: 'set', field: 'Status', value: 'Packed' }] }];
  await saveDraft(d);
  let r = await S.user('POST', `/api/apps/${S.appId}/forms/Orders/records`, { data: { Qty: 1 } });
  assert.equal(r.body.data.Status, 'New', 'the draft workflow does nothing yet');
  await S.admin('POST', `/api/apps/${S.appId}/publish`, { env: 'production' });
  r = await S.user('POST', `/api/apps/${S.appId}/forms/Orders/records`, { data: { Qty: 1 } });
  assert.equal(r.body.data.Status, 'Packed');
});

test('#41 a field rename moves the data when published – and nothing is lost before that', async () => {
  const before = (await S.user('POST', `/api/apps/${S.appId}/forms/Orders/records`, { data: { Qty: 7 } })).body;
  const d = await draft(); d.forms.find((f) => f.id === S.ord.id).fields.find((x) => x.name === 'Qty').name = 'Quantity';
  d.forms.find((f) => f.id === S.ord.id).fields.find((x) => x.name === 'Total').formula = 'Quantity * Price';
  await saveDraft(d);
  // users (production) still see Qty = 7
  assert.equal((await S.user('GET', `/api/apps/${S.appId}/forms/Orders/records/${before.id}`)).body.data.Qty, 7);
  // a builder edits the record in the draft: the production value must survive
  const rec = (await S.admin('GET', `/api/apps/${S.appId}`)).body.records[S.ord.id].find((x) => x.id === before.id);
  const s = await S.admin('POST', `/api/apps/${S.appId}/sync`, { upserts: [{ id: rec.id, formId: S.ord.id, createdAt: rec.createdAt, data: { ...rec.data, Price: 3 } }] });
  assert.equal(s.status, 200, JSON.stringify(s.body));
  assert.equal((await S.user('GET', `/api/apps/${S.appId}/forms/Orders/records/${before.id}`)).body.data.Qty, 7, 'not lost');
  await S.admin('POST', `/api/apps/${S.appId}/publish`, { env: 'production', notes: 'Rename' });
  const now = (await S.user('GET', `/api/apps/${S.appId}/forms/Orders/records/${before.id}`)).body.data;
  assert.equal(now.Quantity, 7); assert.equal(now.Qty, undefined);
});

test('#41 a version can be copied back into the draft (roll back), and the portal shows production', async () => {
  const st = await status();
  const v1 = st.versions.find((v) => v.version === 1).id;
  assert.equal((await S.admin('POST', `/api/apps/${S.appId}/versions/${v1}/restore`)).status, 200);
  assert.ok(!(await fieldsSeen(S.admin)).includes('Notes'), 'draft is back at version 1');
  assert.ok((await fieldsSeen(S.user)).includes('Notes'), 'production is unchanged until published');
  // portal: enable it in the draft only – it isn't live yet
  const d = await draft(); d.portal = { enabled: true, title: 'Shop', forms: [{ formId: S.ord.id, canCreate: true }] }; await saveDraft(d);
  assert.equal((await srv.client()('GET', `/api/portal/${S.appId}/info`)).status, 404, 'portal not published yet');
  await S.admin('POST', `/api/apps/${S.appId}/publish`, { env: 'production' });
  assert.equal((await srv.client()('GET', `/api/portal/${S.appId}/info`)).status, 200);
});

test('#41 turning publishing off makes the draft live for everyone', async () => {
  const d = await draft(); d.forms.find((f) => f.id === S.ord.id).fields.push({ id: uid(), type: 'text', label: 'Late', name: 'Late' }); await saveDraft(d);
  assert.ok(!(await fieldsSeen(S.user)).includes('Late'));
  await S.admin('POST', `/api/apps/${S.appId}/publishing`, { enabled: false });
  assert.ok((await fieldsSeen(S.user)).includes('Late'));
  assert.equal((await S.user('GET', `/api/apps/${S.appId}`)).body.env, undefined);
});
