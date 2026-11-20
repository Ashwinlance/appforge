// Feature #49 – the bell, the Notifications page and links from push notifications, in a real headless browser.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startServer, seed, uid } = require('./helpers');
const { launch, findBrowser, sleep } = require('./browser');

const skip = findBrowser() ? false : 'no Chrome or Edge installed (set CHROME_PATH to run the UI tests)';
let srv, S, B, P, rec;
before(async () => {
  if (skip) return;
  srv = await startServer(); S = await seed(srv);
  const def = (await S.admin('GET', `/api/apps/${S.appId}`)).body; delete def.records; delete def.large;
  def.workflows = [{ id: uid(), name: 'Ping dev', formId: S.ord.id, event: 'create', cond: null, actions: [{ type: 'notify', to: 'role:developer', title: 'New order of {{Qty}}', message: 'Please pack it', push: false }] }];
  await S.admin('POST', `/api/apps/${S.appId}/sync`, { definition: def });
  rec = (await S.user('POST', `/api/apps/${S.appId}/forms/Orders/records`, { data: { Qty: 4 } })).body;
  B = await launch(); P = B.page; await P.viewport(1280, 1000, false);
  await P.goto(srv.base + '/');
  await P.eval(`localStorage.setItem('appforge.lang','en');fetch('/api/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email:'dev@t.local',password:${JSON.stringify(S.P.dev)}})})`);
  await P.goto(srv.base + '/'); await P.waitFor('typeof ME!=="undefined"&&!!ME&&S.apps.length>0');
});
after(async () => { await B?.close(); await srv?.stop(); });

test('#49 UI: the bell shows unread notifications; opening one goes to its record', { skip }, async () => {
  await P.waitFor(`/🔔 Notifications \\(1\\)/.test(document.getElementById('side').innerText)`);
  await P.eval(`go({appId:null,sec:'notifications',id:null})`);
  await P.waitFor(`/New order of 4[\\s\\S]*Please pack it/.test(document.querySelector('main').innerText)`);
  await P.eval(`document.querySelector('.ntrow').click()`);
  await P.waitFor(`!!document.querySelector('#modal #entry')`);
  assert.equal(await P.eval(`V.appId`), S.appId);
  await P.waitFor(`!/Notifications \\(1\\)/.test(document.getElementById('side').innerText)`);
  assert.equal((await S.dev('GET', '/api/notifications')).body.unread, 0);
});

test('#49 UI: a push notification’s link opens the record', { skip }, async () => {
  await P.goto(`${srv.base}/?app=${S.appId}&form=${S.ord.id}&record=${rec.id}`);
  await P.waitFor(`!!document.querySelector('#modal #entry')&&V.appId===${JSON.stringify(S.appId)}`);
  assert.equal(await P.eval('location.search'), '', 'the address is tidied up');
});

test('#49 UI: no script errors', { skip }, () => { assert.deepEqual(P.errors, []); });
