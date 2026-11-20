// Feature #50 – automated tests for apps built in AppForge: run through the real rules, always undone, nothing sent.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { startServer, seed, uid, wait } = require('./helpers');

const hits = [];
const mock = http.createServer((req, res) => { hits.push(req.url); req.resume(); res.end('ok'); });
let srv, S, def;
const T = (o) => ({ id: uid(), name: 'test', event: 'create', start: {}, input: {}, expect: {}, ...o });
before(async () => {
  await new Promise((r) => mock.listen(0, '127.0.0.1', r));
  srv = await startServer({ ALLOW_PRIVATE_WEBHOOKS: 'true' }); S = await seed(srv);
  def = (await S.admin('GET', `/api/apps/${S.appId}`)).body; delete def.records; delete def.large;
  const log = { id: uid(), name: 'Log', fields: [{ id: uid(), type: 'text', label: 'What', name: 'What' }] };
  def.forms.push(log);
  def.workflows = [
    { id: uid(), name: 'Big order', formId: S.ord.id, event: 'create', cond: { field: 'Qty', op: '>', value: '10' }, actions: [
      { type: 'set', field: 'Status', value: 'Packed' }, { type: 'alert', message: 'Big order!' },
      { type: 'create', formId: log.id, map: 'What = big' },
      { type: 'email', to: 'boss@t.local', subject: 'Big order', body: 'Qty {{Qty}}' },
      { type: 'webhook', url: `http://127.0.0.1:${mock.address().port}/hook` }] },
    { id: uid(), name: 'Shipped', formId: S.ord.id, event: 'edit', cond: { field: 'Status', op: '=', value: 'Shipped' }, actions: [{ type: 'set', field: 'Due', value: '2026-12-01' }] },
    { id: uid(), name: 'Broken', formId: S.cust.id, event: 'create', cond: null, actions: [{ type: 'script', code: 'throw new Error("nope")' }] }];
  def.approvals = [{ id: uid(), name: 'Huge', formId: S.ord.id, cond: { field: 'Qty', op: '>', value: '1000' }, levels: [[S.devU.id]], onApprove: [], onReject: [] }];
  def.tests = [
    T({ id: 't1', name: 'Big orders are packed and logged', formId: S.ord.id, input: { Qty: 20, Price: 5 }, expect: { outcome: 'saved', fields: [{ field: 'Status', op: '=', value: 'Packed' }, { field: 'Total', op: '=', value: '100' }], message: 'big order', workflows: ['Big order'], created: [{ form: 'Log', count: 1 }], sends: [{ type: 'email', count: 1 }, { type: 'webhook', count: 1 }] } }),
    T({ id: 't2', name: 'Qty is mandatory', formId: S.ord.id, input: { Price: 5 }, expect: { outcome: 'refused', error: 'Qty is mandatory' } }),
    T({ id: 't3', name: 'Shipping sets the due date', formId: S.ord.id, event: 'edit', start: { Qty: 1 }, input: { Status: 'Shipped' }, expect: { fields: [{ field: 'Due', op: '=', value: '2026-12-01' }, { field: 'Status', op: '=', value: 'Shipped' }], workflows: ['Shipped'] } }),
    T({ id: 't4', name: 'Wrong on purpose', formId: S.ord.id, input: { Qty: 2 }, expect: { fields: [{ field: 'Status', op: '=', value: 'Packed' }, { field: 'Qty', op: '>', value: '5' }], message: 'hello', workflows: ['Big order'] } }),
    T({ id: 't5', name: 'Broken workflow is caught', formId: S.cust.id, input: { Name: 'X' }, expect: { workflows: ['Broken'] } }),
  ];
  assert.equal((await S.admin('POST', `/api/apps/${S.appId}/sync`, { definition: def })).status, 200);
});
after(async () => { mock.close(); await srv.stop(); });
const counts = async () => ({
  orders: (await S.admin('GET', `/api/apps/${S.appId}/forms/Orders/records`)).body.records.length,
  logs: (await S.admin('GET', `/api/apps/${S.appId}/forms/Log/records`)).body.records.length,
  runs: (await S.admin('GET', `/api/apps/${S.appId}/workflow-runs?limit=200`)).body.length,
  approvals: (await S.dev('GET', '/api/approvals')).body.pending.length,
  audit: (await S.admin('GET', '/api/admin/audit?action=record.create')).body.entries.length,
});

test('#50 tests run the app’s real rules and report exactly what passed and failed', async () => {
  const before = await counts();
  const r = await S.dev('POST', `/api/apps/${S.appId}/tests/run`, {});
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const by = Object.fromEntries(r.body.results.map((x) => [x.id, x]));
  assert.equal(r.body.ran, 5); assert.equal(r.body.passed, 3); assert.equal(r.body.failed, 2);
  assert.ok(by.t1.ok, JSON.stringify(by.t1.failures)); assert.ok(by.t2.ok, JSON.stringify(by.t2.failures)); assert.ok(by.t3.ok, JSON.stringify(by.t3.failures));
  assert.equal(by.t1.values.Total, 100); assert.deepEqual(by.t1.created, { Log: 1 });
  assert.deepEqual(by.t1.sends.map((s) => [s.type, s.count]), [['email', 1], ['webhook', 1]]);
  assert.match(by.t1.sends[0].detail, /boss@t\.local: Big order/);
  assert.equal(by.t2.outcome, 'refused');
  assert.deepEqual(by.t4.failures, ['Status: expected = Packed, got New', 'Qty: expected > 5, got 2', 'Expected a message mentioning “hello”, but there was none', 'Expected workflow “Big order” to run, but it didn’t']);
  assert.match(by.t5.failures[0], /Workflow “Broken” failed: script error.*nope/);
  // nothing was kept or sent
  await wait(800);
  assert.deepEqual(await counts(), before, 'no records, logs, runs, approvals or audit entries remain');
  assert.equal(hits.length, 0, 'the webhook was not called');
  const mail = (await S.admin('GET', '/api/email')).body;
  assert.ok(!JSON.stringify(mail).includes('boss@t.local'), 'no email queued');
});

test('#50 approvals in a test are undone too; JUnit output for CI; only builders run tests', async () => {
  const t = { name: 'Huge needs approval', formId: S.ord.id, input: { Qty: 5000 }, expect: { message: 'Sent for approval: Huge' } };
  const r = (await S.dev('POST', `/api/apps/${S.appId}/tests/try`, { test: t })).body;
  assert.ok(r.ok, JSON.stringify(r.failures));
  assert.equal((await S.dev('GET', '/api/approvals')).body.pending.length, 0);
  assert.equal((await S.dev('GET', '/api/notifications')).body.unread, 0, 'the approver got no notification');
  const x = await S.dev('POST', `/api/apps/${S.appId}/tests/run?format=junit`, { ids: ['t1', 't4'] });
  assert.match(x.headers.get('content-type'), /xml/);
  x.body = x.body.toString();
  assert.match(x.body, /<testsuite name="Shop" tests="2" failures="1"/);
  assert.match(x.body, /<testcase name="Wrong on purpose"[^>]*><failure message="Status: expected = Packed, got New">/);
  assert.equal((await S.user('POST', `/api/apps/${S.appId}/tests/run`, {})).status, 403);
  assert.equal((await srv.client()('POST', `/api/apps/${S.appId}/tests/run`, {})).status, 401);
  // with an API key from a CI job
  const key = (await S.dev('POST', '/api/me/apikey')).body.apiKey;
  const ci = await fetch(`${srv.base}/api/apps/${S.appId}/tests/run`, { method: 'POST', headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' }, body: '{"ids":["t2"]}' });
  assert.equal(ci.status, 200); assert.equal((await ci.json()).passed, 1);
});

test('#50 publishing can require passing tests', async () => {
  assert.equal((await S.admin('POST', `/api/apps/${S.appId}/publishing`, { enabled: true })).status, 200);
  const d = (await S.admin('GET', `/api/apps/${S.appId}`)).body; delete d.records; delete d.large;
  d.testsBeforePublish = true;
  await S.admin('POST', `/api/apps/${S.appId}/sync`, { definition: d });
  const no = await S.admin('POST', `/api/apps/${S.appId}/publish`, { env: 'production' });
  assert.equal(no.status, 409); assert.match(no.body.error, /2 of 5 app tests failed, so this wasn’t published: “Wrong on purpose” – Status: expected = Packed, got New/);
  assert.equal((await S.admin('POST', `/api/apps/${S.appId}/publish`, { env: 'staging' })).status, 200, 'staging is allowed');
  // fix the tests (drop the failing ones) → production publishing works
  d.tests = d.tests.filter((t) => ['t1', 't2', 't3'].includes(t.id));
  await S.admin('POST', `/api/apps/${S.appId}/sync`, { definition: d });
  const ok = await S.admin('POST', `/api/apps/${S.appId}/publish`, { env: 'production' });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
});
