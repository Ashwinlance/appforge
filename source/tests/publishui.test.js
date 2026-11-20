// Feature #41 – the Publishing page and read-only previews, in a real headless browser.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startServer, seed, pw } = require('./helpers');
const { launch, findBrowser, sleep } = require('./browser');

const skip = findBrowser() ? false : 'no Chrome or Edge installed (set CHROME_PATH to run the UI tests)';
let srv, S, B, P, tessU;
before(async () => {
  if (skip) return;
  srv = await startServer(); S = await seed(srv);
  tessU = (await S.admin('POST', '/api/users', { name: 'Tess', email: 'tess@t.local', password: pw(), role: 'user', apps: [S.appId] })).body;
  B = await launch(); P = B.page;
  await P.viewport(1280, 1000, false);
  await P.goto(srv.base + '/');
  await P.eval(`localStorage.setItem('appforge.lang','en');fetch('/api/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email:'admin@t.local',password:${JSON.stringify(S.P.admin)}})})`);
  await P.goto(srv.base + '/');
  await P.waitFor('typeof ME!=="undefined"&&!!ME&&S.apps.length>0');
  await P.eval(`window.confirm=()=>true;window._opened=[];window.open=(u)=>{_opened.push(u);return null}`);
});
after(async () => { await B?.close(); await srv?.stop(); });
const page = () => P.eval(`document.querySelector('main').innerText`);
const show = () => P.eval(`(V.appId=${JSON.stringify(S.appId)},go({sec:'publishing',id:null}),1)`);   // navigating as a person does

test('#41 UI: turn on publishing, change the draft, publish, see history', { skip }, async () => {
  await show(); await P.waitFor(`/Turn on publishing/.test(document.querySelector('main').innerText)`);
  await P.eval(`[...document.querySelectorAll('main button')].find(b=>b.textContent==='Turn on publishing').click()`);
  await P.waitFor(`/Production\\s*v1/.test(document.querySelector('main').innerText)`);
  // edit the draft in the form builder
  await P.eval(`(V={appId:${JSON.stringify(S.appId)},sec:'forms',id:${JSON.stringify(S.ord.id)},sel:null},render(),addField('text'))`);
  await sleep(400); await P.eval('chain');
  await show(); await P.waitFor(`/1 change/.test(document.querySelector('main').innerText)`).catch(async (e) => { console.log('DIAG2', JSON.stringify((await S.admin('GET', `/api/apps/${S.appId}/publishing`)).body).slice(0, 700), await P.eval('document.querySelector("main").innerHTML.slice(0,1500)'), await P.eval('JSON.stringify({sec:V.sec, app:V.appId})')); throw e; });
  assert.match(await page(), /Orders: new field “Single line”/);
  assert.ok(!(await S.user('GET', `/api/apps/${S.appId}`)).body.forms.find((f) => f.id === S.ord.id).fields.some((x) => x.label === 'Single line'), 'users don’t have it yet');
  await P.eval(`document.getElementById('pbNotes').value='Added a field';[...document.querySelectorAll('main button')].find(b=>b.textContent==='Publish to production').click()`);
  await P.waitFor(`/Production\\s*v2/.test(document.querySelector('main').innerText)`);
  assert.match(await page(), /v2 ● live\s+production\s+Added a field/);
  assert.ok((await S.user('GET', `/api/apps/${S.appId}`)).body.forms.find((f) => f.id === S.ord.id).fields.some((x) => x.label === 'Single line'));
});

test('#41 UI: testers, and a read-only preview of production', { skip }, async () => {
  await P.eval(`(()=>{const c=[...document.querySelectorAll('main input[type=checkbox]')][0];c.checked=true;c.dispatchEvent(new Event('change'))})()`);
  await sleep(300);
  assert.equal((await S.admin('GET', `/api/apps/${S.appId}/publishing`)).body.testers.find((u) => u.id === tessU.id).tester, true);
  await P.eval(`[...document.querySelectorAll('main button')].find(b=>b.textContent==='Preview').click()`);
  const url = await P.eval('_opened.pop()');
  assert.match(url, /\?env=production&app=/);
  const B2 = await launch(); const Q = B2.page;
  try {
    await Q.goto(srv.base + '/');
    await Q.eval(`fetch('/api/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email:'admin@t.local',password:${JSON.stringify(S.P.admin)}})})`);
    await Q.goto(srv.base + url); await Q.waitFor('typeof ME!=="undefined"&&!!ME&&S.apps.length>0&&V.appId');
    const side = await Q.eval(`document.getElementById('side').textContent`);   // (a small window: the menu is the hidden drawer)
    if (!/Previewing/.test(side)) console.log('DIAG', JSON.stringify(Q.errors), await Q.eval('JSON.stringify({V, n:S.apps.length, preview:PREVIEW_ENV, main:document.querySelector("main").innerText.slice(0,200)})'));
    assert.match(side, /Previewing production – read-only/);
    assert.equal(await Q.eval(`app().env`), 'production');
    await Q.eval(`app().name='Changed in preview';save()`);
    assert.match(await Q.eval(`document.getElementById('toast').textContent`), /read-only preview/);
    await sleep(300);
    assert.equal((await S.admin('GET', `/api/apps/${S.appId}`)).body.name, 'Shop', 'nothing saved from the preview');
    assert.deepEqual(Q.errors, []);
  } finally { await B2.close(); }
});

test('#41 UI: no script errors', { skip }, () => { assert.deepEqual(P.errors, []); });
