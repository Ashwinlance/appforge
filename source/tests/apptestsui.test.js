// Feature #50 – Build → Tests in a real headless browser: write a test by entering values, try it, turn the result into
// expectations, save, run all, and see a failure explained.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startServer, seed, uid } = require('./helpers');
const { launch, findBrowser } = require('./browser');

const skip = findBrowser() ? false : 'no Chrome or Edge installed (set CHROME_PATH to run the UI tests)';
let srv, S, B, P;
before(async () => {
  if (skip) return;
  srv = await startServer(); S = await seed(srv);
  const def = (await S.admin('GET', `/api/apps/${S.appId}`)).body; delete def.records; delete def.large;
  def.workflows = [{ id: uid(), name: 'Big order', formId: S.ord.id, event: 'create', cond: { field: 'Qty', op: '>', value: '10' }, actions: [{ type: 'set', field: 'Status', value: 'Packed' }, { type: 'alert', message: 'Big order!' }] }];
  await S.admin('POST', `/api/apps/${S.appId}/sync`, { definition: def });
  B = await launch(); P = B.page; await P.viewport(1280, 1000, false);
  await P.goto(srv.base + '/');
  await P.eval(`localStorage.setItem('appforge.lang','en');fetch('/api/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email:'admin@t.local',password:${JSON.stringify(S.P.admin)}})})`);
  await P.goto(srv.base + '/'); await P.waitFor('typeof ME!=="undefined"&&!!ME&&S.apps.length>0');
  await P.eval(`window.confirm=()=>true;openApp(${JSON.stringify(S.appId)});go({sec:'tests',id:null})`);
  await P.waitFor(`/No tests yet/.test(document.querySelector('main').innerText)`);
});
after(async () => { await B?.close(); await srv?.stop(); });
const modalText = () => P.eval(`document.getElementById('modal')?.innerText||''`);
const field = (label) => `[...document.querySelectorAll('#modal label')].find(l=>l.querySelector('span')?.textContent.replace(' *','')===${JSON.stringify(label)}).querySelector('input,select')`;
const type = (label, v) => P.eval(`(()=>{const e=${field(label)};e.value=${JSON.stringify(v)};e.dispatchEvent(new Event('change'))})()`);

test('#50 UI: write a test by entering values, try it, adopt the result, save', { skip }, async () => {
  await P.eval(`atNew()`);
  await P.waitFor(`/What they enter/.test(document.getElementById('modal')?.innerText||'')`);
  await P.eval(`(()=>{const s=[...document.querySelectorAll('#modal select')].find(s=>[...s.options].some(o=>o.textContent==='Orders'));s.value=${JSON.stringify(S.ord.id)};s.dispatchEvent(new Event('change'))})()`);
  await P.waitFor(`!!(${field('Qty')})`);
  await P.eval(`(()=>{const n=document.getElementById('atName');n.value='Big orders get packed';n.dispatchEvent(new Event('change'))})()`);
  await type('Qty', '25'); await type('Price', '4');
  await P.eval(`atTry()`);
  await P.waitFor(`/Result[\\s\\S]*passed/.test(document.getElementById('modal').innerText)`);
  assert.match(await modalText(), /messages: Big order!/);
  assert.match(await modalText(), /Workflows: Big order ✓/);
  await P.eval(`atAdopt()`);
  await P.waitFor(`document.querySelectorAll('#modal input[onchange^="atCheck"]').length>0`);
  const checks = await P.eval(`[...document.querySelectorAll('#modal input[onchange^="atCheck"]')].map(i=>i.value)`);
  assert.ok(checks.includes('Packed') && checks.includes('100') && checks.includes('25'), JSON.stringify(checks));
  await P.eval(`atSave()`);
  await P.waitFor(`/Big orders get packed/.test(document.querySelector('main').innerText)&&!document.getElementById('modal')`);
  await P.eval(`save()`); await P.eval('chain');
  const def = (await S.admin('GET', `/api/apps/${S.appId}`)).body;
  assert.equal(def.tests.length, 1); assert.equal(def.tests[0].input.Qty, '25');
  assert.ok(def.tests[0].expect.fields.some((c) => c.field === 'Status' && c.value === 'Packed'));
});

test('#50 UI: run all – a changed workflow makes the test fail with a clear reason', { skip }, async () => {
  await P.eval(`atRunAll()`);
  await P.waitFor(`/1 of 1 passed/.test(document.querySelector('main').innerText)`);
  // someone changes the workflow threshold – the test catches it
  await P.eval(`app().workflows[0].cond.value='50';save()`); await P.eval('chain');
  await P.eval(`atRunAll()`);
  await P.waitFor(`/0 of 1 passed[\\s\\S]*1 failed/.test(document.querySelector('main').innerText)`);
  const t = await P.eval(`document.querySelector('main').innerText`);
  assert.match(t, /✗ Status: expected = Packed, got New/);
  assert.match(t, /✗ Expected workflow “Big order” to run, but it didn’t/);
  // the gate for publishing
  await P.eval(`[...document.querySelectorAll('main input[type=checkbox]')][0].click()`);
  await P.eval('chain');
  assert.equal((await S.admin('GET', `/api/apps/${S.appId}`)).body.testsBeforePublish, true);
  assert.deepEqual(P.errors, []);
});
