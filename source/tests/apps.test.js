// Deleting an app (found untested in the QA audit): from the browser, its records go with it, it stays
// gone after a reload, the audit log keeps the event, and only builders can delete.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startServer, seed } = require('./helpers');
const { launch, findBrowser, sleep } = require('./browser');

const skip = findBrowser() ? false : 'no Chrome or Edge installed (set CHROME_PATH to run the UI tests)';
let srv, S, B, P, rec;
before(async () => {
  srv = await startServer(); S = await seed(srv);
  rec = (await S.admin('POST', `/api/apps/${S.appId}/forms/Orders/records`, { data: { Qty: 2 } })).body;
});
after(async () => { await B?.close(); await srv.stop(); });

test('only builders can delete an app', async () => {
  assert.equal((await S.user('DELETE', `/api/apps/${S.appId}`)).status, 403);
  assert.equal((await S.user('GET', `/api/apps/${S.appId}`)).status, 200, 'still there');
});

test('deleting an app in the browser removes it with its records, also after a reload', { skip }, async () => {
  B = await launch(); P = B.page; await P.viewport(1280, 900, false);
  await P.goto(srv.base + '/');
  await P.eval(`localStorage.setItem('appforge.lang','en');fetch('/api/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email:'admin@t.local',password:${JSON.stringify(S.P.admin)}})})`);
  await P.goto(srv.base + '/'); await P.waitFor('typeof ME!=="undefined"&&!!ME&&S.apps.length===1');
  // Cancel in the confirmation keeps it
  await P.eval(`window.confirm=()=>false;[...document.querySelectorAll('main button')].find(b=>b.textContent==='Delete').click()`); await sleep(400);
  assert.equal(await P.eval('S.apps.length'), 1);
  await P.eval(`window.confirm=()=>true;[...document.querySelectorAll('main button')].find(b=>b.textContent==='Delete').click()`);
  await P.waitFor('S.apps.length===0'); await P.eval('chain');
  assert.equal((await S.admin('GET', `/api/apps/${S.appId}`)).status, 404);
  assert.equal((await S.admin('GET', `/api/apps/${S.appId}/forms/Orders/records/${rec.id}`)).status, 404, 'records went with it');
  assert.equal((await S.user('GET', '/api/apps')).body.length, 0);
  const audit = (await S.admin('GET', '/api/admin/audit?action=app.deleted')).body.entries;
  assert.equal(audit[0].target, 'Shop'); assert.equal(audit[0].actor_name, 'Admin');
  await P.goto(srv.base + '/'); await P.waitFor('typeof ME!=="undefined"&&!!ME');
  assert.equal(await P.eval('S.apps.length'), 0, 'still gone after a reload');
  assert.deepEqual(P.errors, []);
});
