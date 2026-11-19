// Feature #32 – scripting in the QuickJS sandbox.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { startServer, seed, uid, wait } = require('./helpers');

let srv, S, open, O, api, apiPort, apiHits = [];
before(async () => {
  // a local "external API" the after-save scripts call
  api = http.createServer((req, res) => { apiHits.push(req.url); res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify({ rate: 82.5, ok: true })); });
  await new Promise((r) => api.listen(0, '127.0.0.1', r)); apiPort = api.address().port;
  srv = await startServer(); S = await seed(srv);
  open = await startServer({ ALLOW_PRIVATE_WEBHOOKS: 'true' }); O = await seed(open);
});
after(async () => { await srv.stop(); await open.stop(); api.close(); });

async function withWorkflow(s, actions, extra = {}) {
  const def = (await s.admin('GET', `/api/apps/${s.appId}`)).body; delete def.records;
  def.workflows = [{ id: uid(), name: 'Script', formId: s.ord.id, event: 'create', cond: null, actions }];
  Object.assign(def, extra);
  const r = await s.admin('POST', `/api/apps/${s.appId}/sync`, { definition: def }); assert.equal(r.status, 200);
}
const runs = async (s) => (await s.admin('GET', `/api/apps/${s.appId}/workflow-runs?limit=50`)).body;
const testRun = (s, body, c = s.admin) => c('POST', `/api/apps/${s.appId}/scripts/test`, { formId: s.ord.id, ...body });

test('#32 a before-save script changes the record, reads other forms and shows messages', async () => {
  await withWorkflow(S, [{ type: 'script', code: "const c = records('Customers');\nrecord.Status = c.length > 0 ? 'Packed' : 'New';\nalert('Customers: ' + c.length);" }]);
  const r = await S.user('POST', `/api/apps/${S.appId}/forms/Orders/records`, { data: { Qty: 1 } });
  assert.equal(r.body.data.Status, 'Packed');
  assert.ok(r.body.messages.includes('Customers: 1'));
});

test('#32 reusable functions can be called from scripts', async () => {
  await withWorkflow(S, [{ type: 'script', code: 'record.Price = fn.withTax(100, 18);' }], { functions: [{ id: uid(), name: 'withTax', params: 'amount, pct', code: 'return amount * (1 + pct / 100);' }] });
  const r = await S.user('POST', `/api/apps/${S.appId}/forms/Orders/records`, { data: { Qty: 2 } });
  assert.equal(r.body.data.Price, 118);
  assert.equal(r.body.data.Total, 236, 'formula recomputed after the script');
});

test('#32 script errors are logged with the line number in the user’s code', async () => {
  await withWorkflow(S, [{ type: 'script', code: 'const a = 1;\nconst b = 2;\nundefinedThing.x = 3;' }]);
  const r = await S.user('POST', `/api/apps/${S.appId}/forms/Orders/records`, { data: { Qty: 1 } });
  assert.equal(r.status, 201, 'the record is still saved');
  assert.ok(r.body.messages.some((m) => /line 3/.test(m)), JSON.stringify(r.body.messages));
});

test('#32 the sandbox has no Node, no network and no way out', async () => {
  const probes = [
    "record.Status = typeof require + ',' + typeof process + ',' + typeof fetch + ',' + typeof XMLHttpRequest;",
    "record.Status = String(this && this.process);",
    "record.Status = String((function(){ return this })()?.process);",
    "try { record.Status = String(Function('return typeof process')()); } catch (e) { record.Status = 'blocked: ' + e.message; }",
    "try { record.Status = String(globalThis.constructor.constructor('return typeof require')()); } catch (e) { record.Status = 'blocked'; }",
  ];
  for (const code of probes) {
    const r = (await testRun(S, { code, data: { Qty: 1 } })).body;
    assert.ok(r.ok, JSON.stringify(r.error));
    assert.ok(!/function|object/.test(String(r.after.Status)) || /undefined/.test(r.after.Status), `${code} → ${r.after.Status}`);
  }
});

test('#32 runaway scripts are stopped (time and memory limits)', async () => {
  let t = Date.now(); let r = (await testRun(S, { code: 'while (true) {}', data: {} })).body;
  assert.equal(r.ok, false); assert.match(r.error.message, /too long/); assert.ok(Date.now() - t < 5000);
  r = (await testRun(S, { code: "let s = 'x'; while (true) s += s;", data: {} })).body;
  assert.equal(r.ok, false);
  r = (await testRun(S, { code: 'function f() { return f(); } f();', data: {} })).body;
  assert.equal(r.ok, false);
  // the server is still healthy afterwards, and scripts keep working (a crashed worker is replaced)
  assert.equal((await srv.client()('GET', '/health')).status, 200);
  for (let i = 0; i < 3; i++) {
    await testRun(S, { code: 'function f() { return f(); } f();', data: {} });
    const ok = (await testRun(S, { code: 'record.Qty = 5;', data: { Qty: 1 } })).body;
    assert.equal(ok.ok, true, `script after crash #${i + 1}: ${JSON.stringify(ok.error)}`);
    assert.equal(ok.after.Qty, 5);
  }
});

test('#32 test run (debugger) shows logs, the changes it would make, and errors – without saving', async () => {
  const count = (await S.admin('GET', `/api/apps/${S.appId}/forms/Orders/records`)).body.total;
  const r = (await testRun(S, { code: "console.log('qty is', record.Qty, {a:1});\nrecord.Qty = record.Qty * 2;", data: { Qty: 4 } })).body;
  assert.equal(r.ok, true);
  assert.deepEqual(r.logs, ['qty is 4 {"a":1}']);
  assert.deepEqual(r.changes, { Qty: [4, 8] });
  assert.equal((await S.admin('GET', `/api/apps/${S.appId}/forms/Orders/records`)).body.total, count, 'nothing saved');
  const bad = (await S.admin('POST', `/api/apps/${S.appId}/scripts/check`, { code: 'let x = ;' })).body;
  assert.ok(bad.error); assert.equal(bad.error.line, 1);
  assert.equal((await S.admin('POST', `/api/apps/${S.appId}/scripts/check`, { code: 'record.Qty = 1;' })).body.error, null);
  assert.equal((await testRun(S, { code: '1', data: {} }, S.user)).status, 403, 'users cannot run scripts');
});

test('#32 before-save scripts cannot make HTTP calls', async () => {
  const r = (await testRun(S, { code: `http.get('http://127.0.0.1:${apiPort}/x');`, data: {} })).body;
  assert.equal(r.ok, false); assert.match(r.error.message, /after save/);
});

test('#32 after-save scripts call external services and save the result', async () => {
  await withWorkflow(O, [{ type: 'script', after: true, code: `const r = http.get('http://127.0.0.1:${apiPort}/rates?cur=INR');\nrecord.Price = r.body.rate;\nalert('rate ' + r.status);` }]);
  apiHits = [];
  const rec = (await O.user('POST', `/api/apps/${O.appId}/forms/Orders/records`, { data: { Qty: 2 } })).body;
  await wait(1500);
  assert.deepEqual(apiHits, ['/rates?cur=INR']);
  const now = (await O.user('GET', `/api/apps/${O.appId}/forms/Orders/records/${rec.id}`)).body;
  assert.equal(now.data.Price, 82.5);
  assert.equal(now.data.Total, 165);
  assert.ok((await runs(O)).some((x) => x.ok && /after-save script ran/.test(x.detail) && /200/.test(x.detail)));
});

test('#32 after-save scripts cannot reach private addresses unless allowed', async () => {
  await withWorkflow(S, [{ type: 'script', after: true, code: `http.get('http://127.0.0.1:${apiPort}/secret');` }]);
  apiHits = [];
  await S.user('POST', `/api/apps/${S.appId}/forms/Orders/records`, { data: { Qty: 1 } });
  await wait(1500);
  assert.deepEqual(apiHits, []);
  assert.ok((await runs(S)).some((x) => !x.ok && /blocked/.test(x.detail)), 'blocked call is logged');
});
