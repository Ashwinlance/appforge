// Customer portal in a real headless browser: sign up, add your customer details, then submit an order whose required
// Customer lookup offers only your own records – and see it listed with the right title.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startServer, seed, client } = require('./helpers');
const { launch, findBrowser, sleep } = require('./browser');

const skip = findBrowser() ? false : 'no Chrome or Edge installed (set CHROME_PATH to run the UI tests)';
let srv, S, B, P;
before(async () => {
  if (skip) return;
  srv = await startServer(); S = await seed(srv);
  const def = (await S.admin('GET', `/api/apps/${S.appId}`)).body; delete def.records; delete def.large;
  def.forms.find((f) => f.id === S.ord.id).fields.find((f) => f.name === 'Customer').required = true;
  def.portal = { enabled: true, title: 'Shop', allowSignup: true, forms: [{ formId: S.ord.id, canCreate: true, canView: true, owner: 'creator', fields: [] }, { formId: S.cust.id, canCreate: true, canView: true, owner: 'creator', fields: [] }] };
  await S.admin('POST', `/api/apps/${S.appId}/sync`, { definition: def });
  // another customer with a record of their own – must never appear for ours
  const dan = client(srv.base);
  await dan('POST', `/api/portal/${S.appId}/signup`, { name: 'Dan', email: 'dan@t.local', password: 'Dan-pass-2026x' });
  await dan('POST', `/api/portal/${S.appId}/forms/${S.cust.id}/records`, { data: { Name: 'Dan Ltd' } });
  B = await launch(); P = B.page; await P.viewport(1280, 900, false);
  await P.goto(`${srv.base}/portal/${S.appId}`);
  await P.waitFor(`/Create an account/.test(document.body.innerText)`);
});
after(async () => { await B?.close(); await srv?.stop(); });
const tab = (re) => P.eval(`[...document.querySelectorAll('main a,main button')].find(b=>${re}.test(b.textContent)).click()`);

test('portal UI: the Customer dropdown lists only my own records; the order is saved and shown with its title', { skip }, async () => {
  await P.eval(`[...document.querySelectorAll('a,button')].find(b=>b.textContent.trim()==='Create an account').click()`); await sleep(300);
  await P.eval(`(()=>{const f=document.querySelector('main form');f.name.value='Carla';f.email.value='carla@t.local';f.password.value='Carla-pass-2026';f.requestSubmit()})()`);
  await P.waitFor(`/New Customers/.test(document.querySelector('main').innerText)`);
  await tab('/^New Customers$/'); await sleep(300);
  await P.eval(`(()=>{const f=document.querySelector('main form');f.querySelector('input').value='Carla Co';f.requestSubmit()})()`);
  await P.waitFor(`/My Customers \\(1\\)/.test(document.querySelector('main').innerText)`);
  await tab('/^New Orders$/'); await sleep(300);
  const opts = await P.eval(`[...document.querySelector('main form select[name=Customer]').options].map(o=>o.text)`);
  assert.deepEqual(opts, ['-Select-', 'Carla Co'], 'only her own customer record');
  await P.eval(`(()=>{const f=document.querySelector('main form');f.Customer.selectedIndex=1;f.Qty.value='3';f.requestSubmit()})()`);
  await P.waitFor(`/My Orders \\(1\\)/.test(document.querySelector('main').innerText)`, 8000);
  await tab('/My Orders/'); await sleep(300);
  assert.match(await P.eval(`document.querySelector('main table').innerText`), /Carla Co/);
  assert.ok(!(await P.eval(`document.body.innerText`)).includes('Dan Ltd'));
  assert.deepEqual(P.errors, []);
});
