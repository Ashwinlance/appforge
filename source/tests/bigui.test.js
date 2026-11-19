// Feature #45 – the browser side of large forms, in a real headless browser: paged table, server sort/search/filters,
// totals, edit dialog, lookup search box, kanban, chart, KPI, CSV export, delete.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startServer, seed, uid } = require('./helpers');
const { launch, findBrowser, sleep } = require('./browser');

const skip = findBrowser() ? false : 'no Chrome or Edge installed (set CHROME_PATH to run the UI tests)';
const NO = 300, NC = 60, STATUS = ['New', 'Packed', 'Shipped'];
let srv, S, B, P, custIds = [], ids = {}, rep = {};

before(async () => {
  if (skip) return;
  srv = await startServer({ LARGE_FORM_THRESHOLD: '50' }); S = await seed(srv);
  const c = await S.admin('POST', `/api/apps/${S.appId}/forms/Customers/records/bulk`, { records: Array.from({ length: NC - 1 }, (_, i) => ({ Name: `Cust ${i + 2}` })) });
  assert.equal(c.body.created, NC - 1);
  const o = await S.admin('POST', `/api/apps/${S.appId}/forms/Orders/records/bulk`, { lookupByTitle: true, records: Array.from({ length: NO }, (_, i) => ({ Customer: i % NC ? `Cust ${(i % NC) + 1}` : 'Asha', Qty: (i % 10) + 1, Price: 10, Status: STATUS[i % 3], Due: `2026-0${1 + (i % 9)}-15` })) });
  assert.equal(o.body.created, NO);
  const def = (await S.admin('GET', `/api/apps/${S.appId}`)).body; delete def.records; delete def.large;
  rep = { table: def.reports[0].id, kanban: uid(), chart: uid(), page: uid() };
  def.reports.push({ id: rep.kanban, name: 'Board', formId: S.ord.id, type: 'kanban', groupBy: 'Status' },
    { id: rep.chart, name: 'Qty by month', formId: S.ord.id, type: 'chart', groupBy: 'Due', dateGroup: 'month', agg: 'sum', aggField: 'Qty' });
  def.pages.push({ id: rep.page, name: 'Dash', widgets: [{ type: 'kpi', formId: S.ord.id, agg: 'sum', aggField: 'Qty', label: 'Units' }, { type: 'report', reportId: rep.chart }] });
  assert.equal((await S.admin('POST', `/api/apps/${S.appId}/sync`, { definition: def })).status, 200);
  B = await launch(); P = B.page;
  await P.viewport(1280, 900, false);
  await P.goto(srv.base + '/');
  await P.eval(`fetch('/api/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email:'admin@t.local',password:${JSON.stringify(S.P.admin)}})})`);
  await P.goto(srv.base + '/');
  await P.waitFor('typeof ME!=="undefined"&&!!ME&&S.apps.length>0');
});
after(async () => { await B?.close(); await srv?.stop(); });

const show = (sec, id) => P.eval(`(V={appId:${JSON.stringify(S.appId)},sec:${JSON.stringify(sec)},id:${JSON.stringify(id)},q:'',sort:null,sel:null,qf:null,bp:null},render(),1)`);
const text = (sel) => P.eval(`document.querySelector(${JSON.stringify(sel)})?.innerText||''`);
const settle = async (cond) => { await P.waitFor(cond, 8000); await sleep(50); };
const serverTotal = async (filters) => (await S.admin('POST', `/api/apps/${S.appId}/forms/Orders/query`, { filters, limit: 0 })).body.total;

test('#45 UI: both forms are large; the app came without their records', { skip }, async () => {
  assert.deepEqual(await P.eval(`Object.keys(S.apps.find(a=>a.id===${JSON.stringify(S.appId)}).large).sort()`), [S.cust.id, S.ord.id].sort());
  assert.equal(await P.eval(`S.apps.find(a=>a.id===${JSON.stringify(S.appId)}).records[${JSON.stringify(S.ord.id)}].length`), 0);
});

test('#45 UI: paged table with totals, paging, sorting, search and quick filters', { skip }, async () => {
  await show('report', rep.table);
  await settle(`/of 300 records/.test(document.querySelector('main').innerText)`);
  assert.match(await text('main .card.tablewrap'), /1–50 of 300 records/);
  assert.equal(await P.eval(`document.querySelectorAll('main tbody tr').length`), 50);
  assert.match((await text('main tfoot')).replace(/,/g, ''), new RegExp('Total\\s+' + (Array.from({ length: NO }, (_, i) => (i % 10) + 1).reduce((t, n) => t + n, 0))));
  await P.eval(`[...document.querySelectorAll('main button')].find(b=>b.textContent.includes('Next')).click()`);
  await settle(`/51–100 of 300/.test(document.querySelector('main').innerText)`);
  // sort by Qty descending: click the header twice
  await P.eval(`[...document.querySelectorAll('main th')].find(t=>t.textContent.startsWith('Qty')).click()`); await sleep(100);
  await P.eval(`[...document.querySelectorAll('main th')].find(t=>t.textContent.startsWith('Qty')).click()`);
  await settle(`document.querySelector('main th')&&[...document.querySelectorAll('main th')].some(t=>t.textContent.includes('▼'))&&/1–50 of 300/.test(document.querySelector('main').innerText)`);
  await settle(`[...document.querySelectorAll('main tbody tr')].slice(0,30).every(tr=>tr.children[1].textContent==='10')`);
  // search by the linked customer's name (server matches lookup titles)
  await P.eval(`(()=>{const s=document.querySelector('main .top input');s.focus();s.value='Cust 7';s.dispatchEvent(new Event('input'))})()`);
  const expect = Array.from({ length: NO }, (_, i) => i % NC).filter((k) => k && String(k + 1).startsWith('7') || false).length;
  await settle(`/of ${expect} records/.test(document.querySelector('main').innerText)`);
  assert.match(await P.eval('document.querySelector("main tbody td").innerText'), /^Cust 7/);
  assert.equal(await P.eval(`document.activeElement===document.querySelector('main .top input')`), true, 'the search box keeps focus while results load');
  // quick filter on Status
  await P.eval(`(()=>{V.q='';render()})()`); await sleep(100);
  await P.eval(`(()=>{const s=[...document.querySelectorAll('main select')].find(x=>[...x.options].some(o=>o.value==='Packed'));s.value='Packed';s.dispatchEvent(new Event('change'))})()`);
  await settle(`/of 100 records/.test(document.querySelector('main').innerText)`);
});

test('#45 UI: edit a record in the dialog, add one with the lookup search box, copy and delete', { skip }, async () => {
  await show('report', rep.table); await settle(`/of 300 records/.test(document.querySelector('main').innerText)`);
  const first = await P.eval(`document.querySelector('main tbody tr button').getAttribute('onclick').match(/'([^']+)'\\)$/)[1]`);
  await P.eval(`document.querySelector('main tbody tr button').click()`); await sleep(100);
  await P.eval(`(()=>{const q=document.querySelector('#entry [name=Qty]');q.value='77';document.querySelector('#entry button.primary').click()})()`);
  let saved; for (let i = 0; i < 40 && saved !== 77; i++) { await sleep(100); saved = (await S.admin('GET', `/api/apps/${S.appId}/forms/Orders/records/${first}`)).body.data.Qty; }
  assert.equal(saved, 77);
  await settle(`!document.getElementById('modal')&&/Total\\s+\\d/.test(document.querySelector('main tfoot').innerText)`);
  // add with the lookup picker
  await show('entry', S.ord.id); await sleep(150);
  assert.ok(await P.eval(`!!document.querySelector('#entry .lkp')`), 'lookups into a large form use a search box');
  await P.eval(`(()=>{const q=document.querySelector('#entry .lkq');q.focus();q.value='Cust 42';q.dispatchEvent(new Event('input'))})()`);
  await settle(`document.querySelectorAll('#entry .lkopt').length===1`);
  await P.eval(`document.querySelector('#entry .lkopt').dispatchEvent(new MouseEvent('mousedown',{bubbles:true}))`);
  assert.equal(await P.eval(`document.querySelector('#entry .lkq').value`), 'Cust 42');
  await P.eval(`(()=>{document.querySelector('#entry [name=Qty]').value='5';document.querySelector('#entry button.primary').click()})()`);
  let total; for (let i = 0; i < 40 && total !== NO + 1; i++) { await sleep(100); total = await serverTotal(null); }
  assert.equal(total, NO + 1);
  const added = (await S.admin('POST', `/api/apps/${S.appId}/forms/Orders/query`, { limit: 1, offset: NO })).body.records[0];
  assert.equal(added.data.Qty, 5); assert.ok(custIds.length === 0 && added.data.Customer, 'customer picked');
  assert.equal((await S.admin('GET', `/api/apps/${S.appId}/forms/Customers/titles?ids=${added.data.Customer}`)).body.items[0].title, 'Cust 42');
  // copy and delete from the table
  await show('report', rep.table); await settle(`/of 301 records/.test(document.querySelector('main').innerText)`);
  await P.eval(`[...document.querySelectorAll('main tbody tr')][0].querySelectorAll('button')[1].click()`);
  await settle(`/of 302 records/.test(document.querySelector('main').innerText)`);
  await P.eval(`window.confirm=()=>true;[...document.querySelectorAll('main tbody tr')][0].querySelector('button.danger').click()`);
  await settle(`/of 301 records/.test(document.querySelector('main').innerText)`);
  assert.equal(await serverTotal(null), NO + 1);
});

test('#45 UI: kanban columns, moving a card, chart and KPI come from the server', { skip }, async () => {
  await show('report', rep.kanban);
  await settle(`document.querySelectorAll('.kanban .col').length>=3`);
  const counts = await P.eval(`[...document.querySelectorAll('.kanban .col')].map(c=>c.querySelector('.muted').textContent)`);
  const packed = await serverTotal({ match: 'all', rules: [{ field: 'Status', op: 'in', value: ['Packed'] }] });
  assert.equal(+counts[1].replace(/,/g, ''), packed);
  assert.ok(await P.eval(`document.querySelectorAll('.kanban .col')[0].querySelectorAll('.kcard').length===50`), '50 cards per column');
  assert.match(await text('.kanban .col'), /Showing 50 of/);
  const id = await P.eval(`document.querySelector('.kanban .col .kcard').dataset.id`);
  await P.eval(`moveCard({preventDefault(){},dataTransfer:{getData:()=>${JSON.stringify(id)}}},${JSON.stringify(S.ord.id)},'Status','Shipped')`);
  let st; for (let i = 0; i < 40 && st !== 'Shipped'; i++) { await sleep(100); st = (await S.admin('GET', `/api/apps/${S.appId}/forms/Orders/records/${id}`)).body.data.Status; }
  assert.equal(st, 'Shipped');
  await settle(`+[...document.querySelectorAll('.kanban .col')][1].querySelector('.muted').textContent.replace(/,/g,'')===${packed}`);
  // chart: sum of Qty per month – 9 months, plus "(none)" for the record added above without a Due date
  await show('report', rep.chart);
  await settle(`/records/.test(document.querySelector('main .card').innerText)&&document.querySelectorAll('main .bar').length===10&&/(none)/.test(document.querySelector('main').innerText)`);
  // KPI page
  await show('page', rep.page);
  const sumQty = (await S.admin('POST', `/api/apps/${S.appId}/forms/Orders/query`, { aggregate: { agg: 'sum', aggField: 'Qty' }, limit: 0 })).body.value;
  await settle(`document.querySelector('.kpi b')&&document.querySelector('.kpi b').textContent.replace(/[^0-9]/g,'')===${JSON.stringify(String(sumQty))}`);
  assert.equal(await P.eval(`document.querySelectorAll('main .bar').length`), 10, 'chart widget on the page: 9 months + the record added without a date');
});

test('#45 UI: CSV export pages through every record', { skip }, async () => {
  await show('report', rep.table); await settle(`/of 301 records/.test(document.querySelector('main').innerText)`);
  await P.eval(`window._csv=null;window.download=(n,t)=>{window._csv=t};exportCSV(${JSON.stringify(rep.table)})`);
  await settle('typeof window._csv==="string"');
  const lines = await P.eval('window._csv.split("\\n")');
  assert.equal(lines.length, 302);
  assert.match(lines[1], /^"(Asha|Cust \d+)"/, 'lookups exported as names');
});

test('#45 UI: no script errors', { skip }, () => { assert.deepEqual(P.errors, []); });
