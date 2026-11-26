// Core features that were only checked by hand in the first audit (2026-11-19), now covered by tests:
//   #19 password reset by email · #22 scheduled workflows · #27 light/dark theme · #14 browser-only mode
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { DatabaseSync } = require('node:sqlite');
const { startServer, seed, client, uid } = require('./helpers');
const { launch, findBrowser, sleep } = require('./browser');

let srv, S;
before(async () => { srv = await startServer(); S = await seed(srv); });
after(async () => { await srv.stop(); });
const lastEmail = (to) => { const db = new DatabaseSync(path.join(srv.dir, 'test.db'), { readOnly: true }); try { return db.prepare('SELECT * FROM emails WHERE to_addr = ? ORDER BY id DESC LIMIT 1').get(to); } finally { db.close(); } };

test('#19 password reset: the emailed link sets a new password once, and signs out other devices', async () => {
  const other = client(srv.base); await other('POST', '/api/login', { email: 'user@t.local', password: S.P.user });
  assert.equal((await client(srv.base)('POST', '/api/forgot', { email: 'user@t.local' })).status, 200);
  const mail = lastEmail('user@t.local');
  assert.ok(mail, 'a reset email was queued'); assert.match(mail.subject, /password/i);
  const token = (mail.text.match(/[?&]reset=([a-f0-9]{64})/) || [])[1];
  assert.ok(token, 'the email carries a reset link');
  const c = client(srv.base);
  assert.equal((await c('POST', '/api/reset', { token, password: 'short' })).status, 400, 'still needs a proper password');
  assert.equal((await c('POST', '/api/reset', { token, password: 'Brand-new-pass-1' })).status, 200);
  assert.equal((await c('POST', '/api/reset', { token, password: 'Another-pass-22' })).status, 400, 'the link works only once');
  assert.equal((await client(srv.base)('POST', '/api/login', { email: 'user@t.local', password: S.P.user })).status, 401, 'old password gone');
  assert.equal((await client(srv.base)('POST', '/api/login', { email: 'user@t.local', password: 'Brand-new-pass-1' })).status, 200);
  assert.equal((await other('GET', '/api/me')).status, 401, 'signed out elsewhere');
  assert.equal((await c('POST', '/api/reset', { token: 'f'.repeat(64), password: 'Whatever-pass-1' })).status, 400, 'made-up links fail');
  S.P.user = 'Brand-new-pass-1';
  assert.equal((await S.user('POST', '/api/login', { email: 'user@t.local', password: S.P.user })).status, 200);   // the shared session was signed out too
});

test('#22 scheduled workflows: registered with their next run, run on records or by date, logged; builders only', async () => {
  const def = (await S.admin('GET', `/api/apps/${S.appId}`)).body; delete def.records; delete def.large;
  const every = { id: uid(), name: 'Pack new orders', formId: S.ord.id, event: 'schedule', schedule: { mode: 'records', every: 'minutes', n: 5 }, cond: { field: 'Status', op: '=', value: 'New' }, actions: [{ type: 'set', field: 'Status', value: 'Packed' }] };
  const byDate = { id: uid(), name: 'Due reminder', formId: S.ord.id, event: 'schedule', schedule: { mode: 'date', field: 'Due', offset: 0, time: '00:00' }, cond: null, actions: [{ type: 'set', field: 'Price', value: '9' }] };
  def.workflows = [every, byDate];
  assert.equal((await S.admin('POST', `/api/apps/${S.appId}/sync`, { definition: def })).status, 200);
  const due = (await S.admin('POST', `/api/apps/${S.appId}/forms/Orders/records`, { data: { Qty: 1, Due: new Date().toISOString().slice(0, 10) } })).body;
  const other = (await S.admin('POST', `/api/apps/${S.appId}/forms/Orders/records`, { data: { Qty: 2, Status: 'Shipped' } })).body;
  // the scheduler picks the workflows up (it checks every 20 s) and plans the next run about 5 minutes ahead
  let items = []; for (let i = 0; i < 60 && items.length < 2; i++) { await sleep(500); items = (await S.admin('GET', `/api/apps/${S.appId}/schedules`)).body.items; }
  const e = items.find((x) => x.workflowId === every.id);
  assert.ok(e, 'registered'); assert.ok(e.nextRunAt > Date.now() + 3 * 60e3 && e.nextRunAt < Date.now() + 6 * 60e3, 'next run in ~5 minutes');
  // run now: only records matching the condition change
  assert.equal((await S.user('POST', `/api/apps/${S.appId}/workflows/${every.id}/run`)).status, 403);
  const r = await S.admin('POST', `/api/apps/${S.appId}/workflows/${every.id}/run`);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const get = async (id) => (await S.admin('GET', `/api/apps/${S.appId}/forms/Orders/records/${id}`)).body.data;
  assert.equal((await get(due.id)).Status, 'Packed'); assert.equal((await get(other.id)).Status, 'Shipped', 'not matching: untouched');
  // date mode: records whose date has come
  assert.equal((await S.admin('POST', `/api/apps/${S.appId}/workflows/${byDate.id}/run`)).status, 200);
  assert.equal((await get(due.id)).Price, 9);
  const runs = (await S.admin('GET', `/api/apps/${S.appId}/workflow-runs?limit=20`)).body;
  assert.ok(runs.some((x) => x.workflow_name === 'Pack new orders' && x.ok && /scheduled run: \d+ record/.test(x.detail)));
});

const skip = findBrowser() ? false : 'no Chrome or Edge installed';
test('#27 light/dark theme: follows the system, can be chosen, and is remembered', { skip }, async () => {
  const B = await launch(), P = B.page;
  try {
    await P.viewport(1280, 900, false);
    const bg = () => P.eval(`getComputedStyle(document.body).backgroundColor`);
    await P.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'dark' }] });
    await P.goto(srv.base + '/'); await P.eval(`localStorage.setItem('appforge.lang','en');fetch('/api/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email:'admin@t.local',password:${JSON.stringify(S.P.admin)}})})`);
    await P.goto(srv.base + '/'); await P.waitFor('typeof ME!=="undefined"&&!!ME');
    assert.equal(await bg(), 'rgb(18, 21, 28)', 'system dark → dark');
    await P.eval(`setTheme('light')`); assert.equal(await bg(), 'rgb(246, 247, 249)', 'chosen light wins over the system');
    await P.goto(srv.base + '/'); await P.waitFor('typeof ME!=="undefined"&&!!ME');
    assert.equal(await bg(), 'rgb(246, 247, 249)', 'remembered after a reload');
    await P.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'light' }] });
    await P.eval(`setTheme('dark')`); assert.equal(await bg(), 'rgb(18, 21, 28)', 'chosen dark wins over a light system');
    await P.eval(`setTheme('system')`); assert.equal(await bg(), 'rgb(246, 247, 249)', 'back to following the system');
    assert.deepEqual(P.errors, []);
  } finally { await B.close(); }
});

test('#14 browser-only mode: opened as a file, apps and records are kept in the browser', { skip }, async () => {
  const B = await launch(), P = B.page;
  try {
    const url = pathToFileURL(path.join(__dirname, '..', 'appforge.html')).href;
    await P.viewport(1280, 900, false); await P.goto(url);
    await P.waitFor(`typeof API!=='undefined'&&API===false&&!!document.querySelector('main')`);
    await P.eval(`localStorage.clear();localStorage.setItem('appforge.lang','en')`); await P.goto(url);
    await P.waitFor(`/Add sample app/.test(document.querySelector('main').innerText)`);
    await P.eval(`[...document.querySelectorAll('main button')].find(b=>/Add sample app/.test(b.textContent)).click()`); await sleep(400);
    const n = await P.eval(`S.apps.length`); assert.equal(n, 1);
    // add a record through the form, then reload: it is still there
    await P.eval(`(()=>{const a=S.apps[0],f=a.forms.find(x=>x.name==='Customers');openApp(a.id);go({sec:'entry',id:f.id})})()`); await sleep(300);
    await P.eval(`(()=>{const f=document.querySelector('main form');f.querySelector('input').value='Offline Olga';f.requestSubmit()})()`); await sleep(300);
    await P.goto(url); await P.waitFor(`S.apps.length===1`);
    assert.ok(await P.eval(`Object.values(S.apps[0].records).flat().some(r=>Object.values(r.data).includes('Offline Olga'))`), 'kept after a reload');
    assert.equal(await P.eval(`typeof ME==='undefined'||!ME`), true, 'no sign-in in browser-only mode');
    assert.deepEqual(P.errors, []);
  } finally { await B.close(); }
});
