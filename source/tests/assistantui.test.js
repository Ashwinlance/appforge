// Feature #38 – the "✨ Ask AI" panel, Build → AI agents and the AI workflow actions, in a real headless browser,
// against a scripted mock of Ollama (exact and fast; tests/ai.test.js has the real-model run).
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { startServer, seed } = require('./helpers');
const { launch, findBrowser } = require('./browser');

const skip = findBrowser() ? false : 'no Chrome or Edge installed (set CHROME_PATH to run the UI tests)';
let script = [], mock, srv, S, B, P;
const call = (name, args) => ({ role: 'assistant', content: '', tool_calls: [{ function: { name, arguments: args } }] });
const say = (content) => ({ role: 'assistant', content });
const toolMsg = (b) => b.messages.filter((m) => m.role === 'tool').map((m) => JSON.parse(m.content));
before(async () => {
  if (skip) return;
  mock = http.createServer((req, res) => { const c = []; req.on('data', (d) => c.push(d)); req.on('end', () => {
    res.setHeader('Content-Type', 'application/json');
    if (req.url === '/api/tags') return res.end(JSON.stringify({ models: [{ name: 'qwen3-4b-instruct:latest', size: 2.5e9, details: {} }] }));
    const b = JSON.parse(Buffer.concat(c)), next = script.shift();
    res.end(JSON.stringify({ message: next ? (typeof next === 'function' ? next(b) : next) : say('(no script)'), done: true }));
  }); });
  await new Promise((r) => mock.listen(0, '127.0.0.1', r));
  srv = await startServer({ OLLAMA_HOST: `http://127.0.0.1:${mock.address().port}` }); S = await seed(srv);
  B = await launch(); P = B.page; await P.viewport(1280, 1000, false);
  await P.goto(srv.base + '/');
  await P.eval(`localStorage.setItem('appforge.lang','en');fetch('/api/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email:'admin@t.local',password:${JSON.stringify(S.P.admin)}})})`);
  await P.goto(srv.base + '/'); await P.waitFor('typeof ME!=="undefined"&&!!ME&&S.apps.length>0');
  await P.eval('window.confirm=()=>true');
});
after(async () => { await B?.close(); await srv?.stop(); mock?.close(); });
const panelText = () => P.eval(`document.getElementById('aiPanel')?.innerText||''`);
const send = (q) => P.eval(`(()=>{const f=document.querySelector('#aiPanel form');f.q.value=${JSON.stringify(q)};f.requestSubmit()})()`);

test('#38 UI: the Ask AI button appears inside an app only, and answers a question', { skip }, async () => {
  assert.equal(await P.eval(`!!document.getElementById('aiBtn')`), false, 'not on the home page');
  await P.eval(`openApp(${JSON.stringify(S.appId)})`);
  await P.waitFor(`!!document.getElementById('aiBtn')`);
  await P.eval(`document.getElementById('aiBtn').click()`);
  await P.waitFor(`!!document.querySelector('#aiPanel textarea')`);
  assert.match(await panelText(), /AI assistant · Shop/);
  script = [call('search_records', { form: 'Customers' }), (b) => say(`Your customer is ${toolMsg(b)[0].records[0].data.Name}.`)];
  await send('Who are my customers?');
  await P.waitFor(`/Your customer is Asha\\./.test(document.getElementById('aiPanel').innerText)`);
  assert.match(await panelText(), /• Looked up Customers: 1 record/);
});

test('#38 UI: a change waits for Confirm, then the record exists', { skip }, async () => {
  script = [call('create_record', { form: 'Customers', data: { Name: 'Ravi', Email: 'ravi@t.local' } })];
  await send('Add a customer called Ravi');
  await P.waitFor(`/New Customers record: Name = Ravi/.test(document.getElementById('aiPanel').innerText)`);
  const count = async () => (await S.admin('GET', `/api/apps/${S.appId}/forms/Customers/records`)).body.records.length;
  assert.equal(await count(), 1, 'nothing changed before Confirm');
  await P.eval(`[...document.querySelectorAll('#aiPanel button')].find(b=>b.textContent==='Confirm').click()`);
  await P.waitFor(`/Done – the record was created\\./.test(document.getElementById('aiPanel').innerText)`);
  assert.equal(await count(), 2);
  assert.ok(!(await P.eval(`[...document.querySelectorAll('#aiPanel button')].some(b=>b.textContent==='Confirm')`)), 'can’t confirm twice');
  // Cancel changes nothing
  script = [call('create_record', { form: 'Customers', data: { Name: 'Nobody' } })];
  await send('Add Nobody');
  await P.waitFor(`[...document.querySelectorAll('#aiPanel button')].some(b=>b.textContent==='Cancel')`);
  await P.eval(`[...document.querySelectorAll('#aiPanel button')].find(b=>b.textContent==='Cancel').click()`);
  await P.waitFor(`/Cancelled – nothing was changed/.test(document.getElementById('aiPanel').innerText)`);
  assert.equal(await count(), 2);
  await P.eval(`aiClose()`); await P.waitFor(`!!document.getElementById('aiBtn')&&!document.getElementById('aiPanel')`);
});

test('#38 UI: Build → AI agents: create an agent, save it, try it', { skip }, async () => {
  await P.eval(`go({sec:'agents',id:null})`);
  await P.waitFor(`/AI agents[\\s\\S]*No agents yet/.test(document.querySelector('main').innerText)`);
  await P.eval(`agAdd()`);
  await P.waitFor(`!!document.querySelector('main textarea[aria-label=Instructions]')`);
  await P.eval(`(()=>{const m=document.querySelector('main');const n=m.querySelector('input[aria-label="Agent name"]');n.value='Counter';n.dispatchEvent(new Event('change'));const t=m.querySelector('textarea[aria-label=Instructions]');t.value='Count customers.';t.dispatchEvent(new Event('change'))})()`);
  script = [call('summarize_records', { form: 'Customers', agg: 'count' }), (b) => say(`${toolMsg(b)[0].records} customers.`)];
  await P.eval(`agTry(0)`);
  await P.waitFor(`/2 customers\\.[\\s\\S]*Summarized Customers[\\s\\S]*Ran as Admin/.test(document.querySelector('main').innerText)`, 10000);
  const def = (await S.admin('GET', `/api/apps/${S.appId}`)).body;
  assert.deepEqual(def.agents.map((g) => [g.name, g.instructions, g.tools]), [['Counter', 'Count customers.', 'read']]);
});

test('#38 UI: the workflow editor offers the AI step and Run an AI agent', { skip }, async () => {
  const opts = await P.eval(`(()=>{const d=document.createElement('div');d.innerHTML=aiActionEd('X',0,{type:'agent'},()=>{},app().forms[1]);return [...d.querySelectorAll('option')].map(o=>o.textContent)})()`);
  assert.ok(opts.includes('Counter'), JSON.stringify(opts));
  const ai = await P.eval(`(()=>{const d=document.createElement('div');d.innerHTML=aiActionEd('X',0,{type:'ai'},()=>{},app().forms[1]);return [...d.querySelectorAll('option')].map(o=>o.textContent)})()`);
  assert.ok(ai.includes('Status') && ai.includes('Qty'));
  assert.deepEqual(await P.eval(`aiActionTypes.map(x=>x[0])`), ['ai', 'agent']);
});

test('#38 UI: phone-sized panel fits the screen; no script errors', { skip }, async () => {
  await P.viewport(390, 800, true);
  await P.eval(`go({sec:'home',id:null});openApp(${JSON.stringify(S.appId)})`);
  await P.waitFor(`!!document.getElementById('aiBtn')`);
  await P.eval(`document.getElementById('aiBtn').click()`);
  await P.waitFor(`!!document.getElementById('aiPanel')`);
  const r = await P.eval(`(()=>{const b=document.getElementById('aiPanel').getBoundingClientRect();return [b.left,b.right,innerWidth]})()`);
  assert.ok(r[0] >= 0 && r[1] <= r[2], JSON.stringify(r));
  assert.deepEqual(P.errors, []);
});
