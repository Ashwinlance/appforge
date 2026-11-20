// Feature #47 – interface languages, app translations and regional formats, in a real headless browser.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startServer, seed } = require('./helpers');
const { launch, findBrowser, sleep } = require('./browser');

const skip = findBrowser() ? false : 'no Chrome or Edge installed (set CHROME_PATH to run the UI tests)';
let srv, S, B, P, rec;
before(async () => {
  if (skip) return;
  srv = await startServer(); S = await seed(srv);
  rec = (await S.admin('POST', `/api/apps/${S.appId}/forms/Orders/records`, { data: { Qty: 2, Price: 1234.5, Status: 'Packed', Due: '2026-11-20' } })).body;
  B = await launch(); P = B.page;
  await P.viewport(1280, 1000, false);
  await P.goto(srv.base + '/');
  await P.eval(`localStorage.setItem('appforge.lang','en');fetch('/api/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email:'user@t.local',password:${JSON.stringify(S.P.user)}})})`);
  await P.goto(srv.base + '/');
  await P.waitFor('typeof ME!=="undefined"&&!!ME&&S.apps.length>0');
});
after(async () => { await B?.close(); await srv?.stop(); });
const showReport = () => P.eval(`(V={appId:${JSON.stringify(S.appId)},sec:'report',id:app()?.reports[0].id||S.apps[0].reports[0].id,q:'',sort:null},render(),1)`);
const row = () => P.eval(`document.querySelector('main tbody tr').innerText`);

test('#47 defaults look exactly as before: rupees, ISO dates, English', { skip }, async () => {
  await showReport();
  const r = await row();
  assert.match(r, /₹1,234\.50/); assert.match(r, /2026-11-20/);
  assert.match(await P.eval(`document.getElementById('side').innerText`), /All apps[\s\S]*Forms[\s\S]*Reports/i);   // headings are upper-cased by CSS
});

test('#47 an app’s region changes money, numbers and dates everywhere', { skip }, async () => {
  const def = (await S.admin('GET', `/api/apps/${S.appId}`)).body; delete def.records; delete def.large;
  def.region = { locale: 'en-US', currency: 'USD', dateFormat: 'mdy' };
  assert.equal((await S.admin('POST', `/api/apps/${S.appId}/sync`, { definition: def })).status, 200);
  await P.goto(srv.base + '/'); await P.waitFor('typeof ME!=="undefined"&&!!ME&&S.apps.length>0');
  await showReport();
  const r = await row();
  assert.match(r, /\$1,234\.50/); assert.match(r, /11\/20\/2026/);
  assert.match(await P.eval(`document.querySelector('main tfoot').innerText`), /\$1,234\.50/, 'totals too');
  def.region = { locale: 'de-DE', currency: 'EUR', dateFormat: 'dmy_dot' };
  await S.admin('POST', `/api/apps/${S.appId}/sync`, { definition: def });
  await P.goto(srv.base + '/'); await P.waitFor('typeof ME!=="undefined"&&!!ME&&S.apps.length>0'); await showReport();
  assert.match(await row(), /1\.234,50\s€/); assert.match(await row(), /20\.11\.2026/);
});

test('#47 a person can switch the interface to Hindi; it is remembered on their account', { skip }, async () => {
  await P.eval(`(V={appId:null,sec:'account'},render())`);
  await P.eval(`(()=>{const s=document.querySelector('main select[aria-label="Language"]');s.value='hi';s.dispatchEvent(new Event('change'))})()`);
  await sleep(300);
  assert.match(await P.eval(`document.getElementById('side').innerText`), /सभी ऐप[\s\S]*मेरा खाता/);
  assert.equal((await S.user('GET', '/api/me')).body.lang, 'hi');
  // a fresh browser profile state: the account setting wins
  await P.eval(`localStorage.removeItem('appforge.lang')`);
  await P.goto(srv.base + '/'); await P.waitFor('typeof ME!=="undefined"&&!!ME&&S.apps.length>0');
  assert.equal(await P.eval('I18N.lang'), 'hi');
  await showReport();
  assert.match(await P.eval(`document.querySelector('main .top').innerText`), /CSV निर्यात/);
  await P.eval(`(V={appId:${JSON.stringify(S.appId)},sec:'entry',id:${JSON.stringify(S.ord.id)}},render())`);
  assert.equal(await P.eval(`document.querySelector('#entry button.primary').textContent`), 'जमा करें');
  await P.eval(`document.querySelector('#entry button.primary').click()`); await sleep(100);
  assert.match(await P.eval(`document.getElementById('toast').textContent`), /Qty आवश्यक है/, 'validation messages translated');
  assert.equal((await S.user('PUT', '/api/me/lang', { lang: 'xx' })).status, 400);
});

test('#47 the builder’s translations show for labels and choices; stored values stay the same', { skip }, async () => {
  const def = (await S.admin('GET', `/api/apps/${S.appId}`)).body; delete def.records; delete def.large;
  def.translations = { hi: { Orders: 'ऑर्डर', Status: 'स्थिति', Packed: 'पैक किया गया', Shop: 'दुकान' } };
  assert.equal((await S.admin('POST', `/api/apps/${S.appId}/sync`, { definition: def })).status, 200);
  await P.goto(srv.base + '/'); await P.waitFor('typeof ME!=="undefined"&&!!ME&&S.apps.length>0');
  await P.eval(`(V={appId:${JSON.stringify(S.appId)},sec:'entry',id:${JSON.stringify(S.ord.id)}},render())`);
  assert.match(await P.eval(`document.getElementById('side').innerText`), /दुकान[\s\S]*ऑर्डर/);
  assert.match(await P.eval(`document.querySelector('#entry').innerText`), /स्थिति/);
  const opt = await P.eval(`(()=>{const o=[...document.querySelectorAll('#entry [name=Status] option')].find(o=>o.value==='Packed');return o.value+'|'+o.textContent})()`);
  assert.equal(opt, 'Packed|पैक किया गया');
  await P.eval(`(()=>{const e=document.querySelector('#entry');e.querySelector('[name=Qty]').value='4';e.querySelector('[name=Status]').value='Packed';e.querySelector('button.primary').click()})()`);
  let saved; for (let i = 0; i < 30 && !saved; i++) { await sleep(100); saved = (await S.admin('GET', `/api/apps/${S.appId}/forms/Orders/records`)).body.records.find((r) => r.data.Qty === 4); }
  assert.equal(saved.data.Status, 'Packed', 'the stored value is the original choice');
  await showReport();
  assert.match(await row(), /पैक किया गया/);
});

test('#47 Build → Languages & region: preview and editing a translation', { skip }, async () => {
  const admin = await launch(); const A = admin.page;
  try {
    await A.viewport(1280, 1000, false); await A.goto(srv.base + '/');
    await A.eval(`localStorage.setItem('appforge.lang','en');fetch('/api/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email:'admin@t.local',password:${JSON.stringify(S.P.admin)}})})`);
    await A.goto(srv.base + '/'); await A.waitFor('typeof ME!=="undefined"&&!!ME&&S.apps.length>0');
    await A.eval(`(V={appId:${JSON.stringify(S.appId)},sec:'languages'},render())`);
    assert.match(await A.eval(`document.getElementById('lgPreview').textContent`), /1\.234\.567,50\s€.*20\.11\.2026/);
    await A.eval(`(()=>{const i=document.querySelector('main input[data-src="Shipped"]');i.value='भेजा गया';i.dispatchEvent(new Event('change'))})()`);
    await sleep(500);
    assert.equal((await S.admin('GET', `/api/apps/${S.appId}`)).body.translations.hi.Shipped, 'भेजा गया');
    assert.match(await A.eval(`document.querySelector('main').innerText`), /हिन्दी \d+\/\d+/);
    assert.deepEqual(A.errors, []);
  } finally { await admin.close(); }
});

test('#47 the portal offers the language picker and uses the app’s region', { skip }, async () => {
  const info = (await S.admin('GET', `/api/apps/${S.appId}`)).body;
  delete info.records; delete info.large; info.portal = { enabled: true, title: 'Shop', forms: [{ formId: S.ord.id, canCreate: true }] };
  await S.admin('POST', `/api/apps/${S.appId}/sync`, { definition: info });
  const r = (await srv.client()('GET', `/api/portal/${S.appId}/info`)).body;
  assert.equal(r.region.currency, 'EUR'); assert.equal(r.translations.hi.Shop, 'दुकान');
  await P.eval(`fetch('/api/logout',{method:'POST',headers:{'Content-Type':'application/json'}})`);
  await P.goto(`${srv.base}/portal/${S.appId}`); await sleep(500);
  assert.ok(await P.eval(`!!document.querySelector('main select[aria-label="भाषा"]')`), 'language picker (shown in Hindi)');
  assert.match(await P.eval(`document.querySelector('main').innerText`), /दुकान/);
});

test('#47 no script errors', { skip }, () => { assert.deepEqual(P.errors, []); });
