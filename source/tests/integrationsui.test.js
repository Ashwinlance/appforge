// Feature #33 – the Integrations page and connector actions, in a real headless browser (mock Slack, no real accounts).
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { startServer, seed } = require('./helpers');
const { launch, findBrowser, sleep } = require('./browser');

const skip = findBrowser() ? false : 'no Chrome or Edge installed (set CHROME_PATH to run the UI tests)';
const slack = []; let mock, base, srv, S, B, P;
before(async () => {
  if (skip) return;
  mock = http.createServer((req, res) => { let b = ''; req.on('data', (d) => (b += d)); req.on('end', () => { slack.push(JSON.parse(b || '{}')); res.end('ok'); }); });
  await new Promise((r) => mock.listen(0, '127.0.0.1', r)); base = `http://127.0.0.1:${mock.address().port}`;
  srv = await startServer({ ALLOW_PRIVATE_WEBHOOKS: 'true' }); S = await seed(srv);
  B = await launch(); P = B.page;
  await P.viewport(1280, 1000, false);
  await P.goto(srv.base + '/');
  await P.eval(`localStorage.setItem('appforge.lang','en');fetch('/api/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email:'admin@t.local',password:${JSON.stringify(S.P.admin)}})})`);
  await P.goto(srv.base + '/');
  await P.waitFor('typeof ME!=="undefined"&&!!ME&&S.apps.length>0');
  await P.eval('window.confirm=()=>true');
});
after(async () => { await B?.close(); await srv?.stop(); mock?.close(); });
const show = () => P.eval(`(V.appId=${JSON.stringify(S.appId)},go({sec:'integrations',id:null}),1)`);

test('#33 UI: create an incoming webhook, see its token once, and records arrive', { skip }, async () => {
  await show(); await P.waitFor(`/Incoming webhooks[\\s\\S]*None yet/.test(document.querySelector('main').innerText)`);
  await P.eval(`ihNew()`);
  await P.eval(`(()=>{const m=document.getElementById('modal');m.querySelector('#ih_name').value='Signups';const s=m.querySelector('#ih_form');s.value=${JSON.stringify(S.cust.id)};s.dispatchEvent(new Event('change'))})()`);
  await P.eval(`(()=>{const m=document.getElementById('modal');m.querySelector('[data-map=Name]').value='person.full_name';m.querySelector('[data-map=Email]').value='person.mail';ihCreate()})()`);
  await P.waitFor(`/not shown again/.test(document.getElementById('modal')?.innerText||'')`);
  const [url, token] = await P.eval(`[...document.querySelectorAll('#modal code')].slice(0,2).map(c=>c.textContent)`);
  const r = await fetch(url.replace(/^http:\/\/[^/]+/, srv.base), { method: 'POST', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' }, body: JSON.stringify({ person: { full_name: 'Web Signup', mail: 'web@t.local' } }) });
  assert.equal(r.status, 200);
  const all = (await S.admin('GET', `/api/apps/${S.appId}/forms/Customers/records`)).body.records;
  assert.ok(all.some((x) => x.data.Name === 'Web Signup' && x.data.Email === 'web@t.local'));
  await P.eval(`[...document.querySelectorAll('#modal button')].find(b=>b.textContent==='Done').click()`);
  await P.waitFor(`/Signups\\s+Customers\\s+1/.test(document.querySelector('main').innerText)`)
    .catch(async (e) => { console.log('DIAG', JSON.stringify(await P.eval(`document.querySelector('main').innerText.slice(0,400)`))); throw e; });
});

test('#33 UI: add a Slack connection from the preset, test it, and use it in a workflow', { skip }, async () => {
  await P.eval(`cnNew('slack')`);
  await P.eval(`(()=>{document.getElementById('cn_name').value='Sales channel';document.getElementById('cn_secret').value=${JSON.stringify(base + '/hook')};cnCreate('slack')})()`);
  await P.waitFor(`/Sales channel[\\s\\S]*✓ ready/.test(document.querySelector('main').innerText)`);
  assert.ok(!(await P.eval(`document.querySelector('main').innerHTML`)).includes(base + '/hook'), 'the webhook address is not shown again');
  slack.length = 0;
  await P.eval(`[...document.querySelectorAll('main button')].find(b=>b.textContent==='Test').click()`);
  await P.waitFor(`/It works/.test(document.getElementById('toast').textContent)`);
  assert.deepEqual(slack, [{ text: 'AppForge test message – the connection works.' }]);
  // the workflow editor offers the connector actions and lists the connection
  // (the editor loads the connection list in the background – wait for it under a busy parallel test run)
  const ed = `(()=>{const d=document.createElement('div');d.innerHTML=actEd('WF.actions',[{type:'slack'}],'render',null,app(),form(app(),${JSON.stringify(S.ord.id)}));return [...d.querySelectorAll('select')].map(s=>[...s.options].map(o=>o.textContent))})()`;
  await P.waitFor(`(${ed})[1]?.includes('Sales channel')`, 10000).catch(() => {});
  const opts = await P.eval(ed);
  assert.ok(opts[0].includes('Post to Slack') && opts[0].includes('Call an API (connection)'));
  assert.ok(opts[1]?.includes('Sales channel'), JSON.stringify(opts));
});

test('#33 UI: no script errors', { skip }, () => { assert.deepEqual(P.errors, []); });
