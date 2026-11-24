// QA crawler: opens every page of AppForge in a real headless browser and operates every control on it – buttons,
// links, dropdowns, checkboxes, and one level of controls inside the dialogs they open. For each control it records
// whether it did anything observable (DOM change, request, dialog, navigation, download, print, toast), and any script
// exception, console error, failed request (HTTP 5xx; 4xx listed) or server error.
// Each page gets a fresh server with the same rich fixture, so destructive controls (delete…) can be clicked without
// spoiling other pages; within a page, destructive controls are clicked last.
//   node tests/qa/crawl.js [--role admin|developer|user] [--mobile] [--only pageName] [--out file.json]
// Not part of `npm test` (it takes several minutes); results feed QA_AUDIT_REPORT.md.
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const os = require('node:os');
const { startServer, seed, uid } = require('../helpers');
const { launch, sleep } = require('../browser');

const arg = (k, d) => { const i = process.argv.indexOf('--' + k); return i < 0 ? d : (process.argv[i + 1] && !process.argv[i + 1].startsWith('--') ? process.argv[i + 1] : true); };
const ROLE = arg('role', 'admin'), MOBILE = !!arg('mobile', false), ONLY = arg('only', null), OUT = arg('out', null);
const DESTRUCTIVE = /delete|remove|clear|reset|restore|revoke|turn off|disable|✕|^×$|discard|cancel|close|back/i;
const SKIP = /^(sign out|log out|logout)$|delete (this )?app|restore (this )?backup|^restore$/i;   // checked separately (they end the session / replace all data)

// ---------- mock services: Ollama (AI) and Stripe (payments) ----------
const mocks = http.createServer((req, res) => {
  const c = []; req.on('data', (d) => c.push(d)); req.on('end', () => {
    res.setHeader('Content-Type', 'application/json');
    if (req.url === '/api/tags') return res.end(JSON.stringify({ models: [{ name: 'qwen3-4b-instruct:latest', size: 2.5e9, details: { parameter_size: '4B' } }] }));
    if (req.url === '/api/chat') { const b = JSON.parse(Buffer.concat(c) || '{}'); return res.end(JSON.stringify({ message: b.format ? { role: 'assistant', content: '{"value":"High"}' } : { role: 'assistant', content: 'There are 3 orders.' }, done: true })); }
    if (req.url === '/api/generate') return res.end(JSON.stringify({ response: JSON.stringify({ name: 'QA App', forms: [{ name: 'Items', fields: [{ label: 'Name', type: 'text', required: true }] }], reports: [], sampleRecords: [] }), done: true }));
    if (req.url === '/v1/checkout/sessions') return res.end(JSON.stringify({ id: 'cs_test_qa', url: 'https://checkout.stripe.com/c/pay/cs_test_qa' }));
    res.statusCode = 404; res.end('{}');
  });
});

// ---------- the fixture: every field type, report type, widget, workflow kind, approvals, templates, roles… ----------
async function fixture(srv) {
  const S = await seed(srv);
  const def = (await S.admin('GET', `/api/apps/${S.appId}`)).body; delete def.records; delete def.large;
  const F = (type, label, extra = {}) => ({ id: uid(), type, label, name: label.replace(/\W+/g, '_'), ...extra });
  const all = { id: uid(), name: 'Everything', fields: [F('text', 'Title', { required: true }), F('textarea', 'Notes'), F('number', 'Count'), F('decimal', 'Lat'), F('decimal', 'Lng'), F('currency', 'Amount'),
    F('email', 'Mail'), F('phone', 'Phone'), F('url', 'Site'), F('date', 'Start'), F('date', 'End'), F('datetime', 'When'), F('dropdown', 'Stage', { options: ['Open', 'Done'] }), F('radio', 'Size', { options: ['S', 'M', 'L'] }),
    F('multiselect', 'Tags', { options: ['a', 'b'] }), F('checkbox', 'Flag'), F('lookup', 'Customer', { lookupForm: S.cust.id }), F('formula', 'Double', { formula: 'Count * 2' }), F('rating', 'Stars'),
    F('richtext', 'Body'), F('file', 'Attachment'), F('image', 'Photo'), F('signature', 'Sign'), F('address', 'Where'), F('subform', 'Lines', { subFields: [F('text', 'Item'), F('number', 'Qty')] }),
    F('dropdown', 'Payment', { options: ['Unpaid', 'Awaiting payment', 'Paid'] }), F('url', 'Pay_link')] };
  def.forms.push(all);
  const R = (type, name, formId, extra = {}) => ({ id: uid(), name, formId, type, ...extra });
  def.reports.push(R('kanban', 'Orders board', S.ord.id, { groupBy: 'Status' }), R('chart', 'Orders chart', S.ord.id, { groupBy: 'Status', agg: 'count', chart: 'bar' }),
    R('table', 'Everything list', all.id), R('calendar', 'Calendar', all.id, { dateField: 'Start', endField: 'End', colorBy: 'Stage' }),
    R('timeline', 'Timeline', all.id, { dateField: 'Start', endField: 'End', colorBy: 'Stage' }), R('pivot', 'Pivot', all.id, { rowField: 'Stage', colField: 'Size', agg: 'sum', aggField: 'Count' }),
    R('map', 'Map', all.id, { latField: 'Lat', lngField: 'Lng', colorBy: 'Stage' }));
  def.pages.push({ id: uid(), name: 'Dashboard', widgets: [{ id: uid(), type: 'kpi', label: 'Orders', formId: S.ord.id, agg: 'count' }, { id: uid(), type: 'report', reportId: def.reports[0].id }, { id: uid(), type: 'text', text: 'Welcome **team**' }] });
  def.workflows = [{ id: uid(), name: 'Big order', formId: S.ord.id, event: 'create', cond: { field: 'Qty', op: '>', value: '10' }, actions: [{ type: 'set', field: 'Status', value: 'Packed' }, { type: 'alert', message: 'Big order!' }, { type: 'email', to: 'boss@t.local', subject: 'Big', body: 'Qty {{Qty}}' }] },
    { id: uid(), name: 'Daily', formId: S.ord.id, event: 'schedule', schedule: { kind: 'daily', time: '09:00' }, cond: null, actions: [{ type: 'alert', message: 'tick' }] }];
  def.approvals = [{ id: uid(), name: 'Huge', formId: S.ord.id, cond: { field: 'Qty', op: '>', value: '100' }, levels: [[S.devU.id]], onApprove: [], onReject: [] }];
  def.functions = [{ id: uid(), name: 'double', params: 'x', code: 'return x * 2;' }];
  def.templates = [{ id: uid(), name: 'Invoice', formId: S.ord.id, title: 'Order {{Qty}}', body: '<p>Qty: {{Qty}}</p>', pageSize: 'A4' }];
  def.permissions = { roles: [{ id: uid(), name: 'Clerk', forms: { [S.ord.id]: { view: 'own', create: true, edit: 'own', delete: 'none', hidden: ['Price'] } } }] };
  def.portal = { enabled: true, title: 'Shop portal', forms: [{ formId: S.ord.id, owner: '', fields: ['Qty', 'Status'] }] };
  def.agents = [{ id: 'ag1', name: 'Checker', instructions: 'Count orders.', tools: 'read' }];
  def.payments = [{ id: 'pay1', name: 'Card', formId: all.id, provider: 'stripe', amountField: 'Amount', currency: 'INR', description: 'Item {{Title}}', statusField: 'Payment', linkField: 'Pay_link' }];
  def.tests = [{ id: 't1', name: 'Big orders get packed', formId: S.ord.id, event: 'create', start: {}, input: { Qty: 20 }, expect: { fields: [{ field: 'Status', op: '=', value: 'Packed' }] } }];
  const r = await S.admin('POST', `/api/apps/${S.appId}/sync`, { definition: def });
  if (r.status !== 200) throw new Error('fixture: ' + JSON.stringify(r.body));
  await S.admin('POST', `/api/apps/${S.appId}/forms/Orders/records`, { data: { Customer: S.asha.id, Qty: 3, Price: 10, Due: '2026-11-25' } });
  await S.admin('POST', `/api/apps/${S.appId}/forms/Orders/records`, { data: { Customer: S.asha.id, Qty: 500, Price: 2 } });   // waits for approval
  const today = new Date().toISOString().slice(0, 10);
  await S.admin('POST', `/api/apps/${S.appId}/forms/Everything/records`, { data: { Title: 'First', Count: 2, Lat: 18.5, Lng: 73.8, Amount: 99, Start: today, End: today, Stage: 'Open', Size: 'M', Tags: ['a'], Flag: true, Customer: S.asha.id, Stars: 4, Body: '<p>Hello</p>' } });
  await S.user('POST', `/api/apps/${S.appId}/forms/Orders/records`, { data: { Customer: S.asha.id, Qty: 1 } });
  return S;
}

// ---------- in-page instrumentation ----------
const INSTRUMENT = `(()=>{if(window.__qa)return;const q=window.__qa={pending:0,net:[],cerr:[],mut:0,dl:0,opened:0,printed:0,alerts:[]};
const of=window.fetch;window.fetch=async(...a)=>{q.pending++;try{const r=await of(...a);q.net.push([String(a[0]).slice(0,120),(a[1]&&a[1].method)||'GET',r.status]);return r}catch(e){q.net.push([String(a[0]).slice(0,120),(a[1]&&a[1].method)||'GET','network error']);throw e}finally{q.pending--}};
const ce=console.error;console.error=(...a)=>{q.cerr.push(a.map(String).join(' ').slice(0,300));ce.apply(console,a)};
window.confirm=()=>true;window.prompt=(m,d)=>d||'QA test';window.alert=(m)=>{q.alerts.push(String(m).slice(0,200))};
window.open=()=>{q.opened++;return null};window.print=()=>{q.printed++};
const oc=URL.createObjectURL;URL.createObjectURL=(b)=>{q.dl++;return oc(b)};
HTMLAnchorElement.prototype.click=function(){if(this.download||this.href)q.dl++};const ic=HTMLInputElement.prototype.click;HTMLInputElement.prototype.click=function(){if(this.type==='file'){q.picker=(q.picker||0)+1;return}return ic.call(this)};
new MutationObserver((l)=>{q.mut+=l.length}).observe(document.documentElement,{subtree:true,childList:true,attributes:true,characterData:true});
window.__qaControls=(scope)=>{const root=scope==='modal'?document.getElementById('modal'):document.querySelector('main');if(!root)return[];
 const els=[...root.querySelectorAll('button,a,select,input[type=checkbox],input[type=radio],summary,[role=button],input[onchange],textarea[onchange]')].filter(e=>e.offsetParent!==null&&!e.disabled&&!e.closest('[aria-hidden=true]'));
 const seen={};return els.map(e=>{const txt=(e.innerText||e.value||e.getAttribute('aria-label')||e.placeholder||e.title||'').trim().replace(/\\s+/g,' ').slice(0,50);
  const h=(e.getAttribute('onclick')||e.getAttribute('onchange')||e.getAttribute('onsubmit')||'').slice(0,60);const kind=e.tagName.toLowerCase()+(e.type&&e.tagName==='INPUT'?':'+e.type:'');
  let sig=kind+'|'+txt+'|'+h;seen[sig]=(seen[sig]||0)+1;return {sig,n:seen[sig],kind,txt,h}})};
window.__qaFind=(scope,sig,n)=>{const root=scope==='modal'?document.getElementById('modal'):document.querySelector('main');if(!root)return null;
 const all=[...root.querySelectorAll('button,a,select,input[type=checkbox],input[type=radio],summary,[role=button],input[onchange],textarea[onchange]')].filter(e=>e.offsetParent!==null&&!e.disabled);
 let k=0;for(const e of all){const txt=(e.innerText||e.value||e.getAttribute('aria-label')||e.placeholder||e.title||'').trim().replace(/\\s+/g,' ').slice(0,50);const h=(e.getAttribute('onclick')||e.getAttribute('onchange')||e.getAttribute('onsubmit')||'').slice(0,60);
  const kind=e.tagName.toLowerCase()+(e.type&&e.tagName==='INPUT'?':'+e.type:'');if(kind+'|'+txt+'|'+h===sig&&++k===n)return e}return null};
window.__qaAct=(scope,sig,n)=>{const e=__qaFind(scope,sig,n);if(!e)return 'gone';
 if(e.tagName==='SELECT'){const o=[...e.options].findIndex((o,i)=>i!==e.selectedIndex&&!o.disabled);if(o<0)return 'no other option';e.selectedIndex=o;e.dispatchEvent(new Event('input',{bubbles:true}));e.dispatchEvent(new Event('change',{bubbles:true}));return 'selected '+e.options[o].text.slice(0,30)}
 if(e.type==='file'){e.click();return 'file picker'}
 if(e.tagName==='TEXTAREA'||(e.tagName==='INPUT'&&!['checkbox','radio','button','submit'].includes(e.type))){e.value=e.type==='number'?'7':e.type==='date'?'2026-11-21':'QA text';e.dispatchEvent(new Event('input',{bubbles:true}));e.dispatchEvent(new Event('change',{bubbles:true}));return 'typed'}
 const fm=e.closest('form');if(fm&&(e.type==='submit'||(e.tagName==='BUTTON'&&!e.getAttribute('type')))&&!fm.checkValidity())window.__qa.invalid=true;
 if(e.type==='reset'&&fm){const t=[...fm.querySelectorAll('input[type=text],input[type=number],input:not([type]),textarea')].find(x=>!x.readOnly&&x.offsetParent);if(t){t.value=t.type==='number'?'5':'typed before reset';t.dispatchEvent(new Event('input',{bubbles:true}));window.__qa.resetField=t;window.__qa.resetTyped=t.value}}
 const rte=e.closest('.rte');if(rte){const ed=rte.querySelector('.rte-ed');ed.focus();ed.textContent='QA words';const r=document.createRange();r.selectNodeContents(ed);const sel=getSelection();sel.removeAllRanges();sel.addRange(r);window.__qa.mut=0}
 e.scrollIntoView({block:'center'});e.dispatchEvent(new MouseEvent('mousedown',{bubbles:true,cancelable:true}));e.dispatchEvent(new MouseEvent('mouseup',{bubbles:true}));e.click();return 'clicked'};
window.__qaReset=()=>{const q=window.__qa;q.net=[];q.cerr=[];q.mut=0;q.dl=0;q.opened=0;q.printed=0;q.alerts=[];q.picker=0;q.invalid=false;q.resetField=null;q.V=JSON.stringify({a:V.appId,s:V.sec,i:V.id});q.modal=!!document.getElementById('modal');q.toast=document.getElementById('toast')?.textContent||''};
window.__qaState=()=>{const q=window.__qa,t=document.getElementById('toast');return {resetCleared:!!q.resetField&&q.resetField.value!==q.resetTyped,picker:q.picker||0,invalid:q.invalid,pending:q.pending,net:q.net,cerr:q.cerr,mut:q.mut,dl:q.dl,opened:q.opened,printed:q.printed,alerts:q.alerts,navigated:JSON.stringify({a:V.appId,s:V.sec,i:V.id})!==q.V,
 modal:!!document.getElementById('modal'),modalBefore:q.modal,toast:t&&t.classList.contains('show')?t.textContent.slice(0,150):(t&&t.textContent!==q.toast?t.textContent.slice(0,150):'')}};})()`;

async function idle(P, max = 6000) {
  const t = Date.now(); let quiet = 0;
  while (Date.now() - t < max) { const p = await P.eval('window.__qa?window.__qa.pending:0').catch(() => 0); if (p === 0) { if (++quiet >= 3) return; } else quiet = 0; await sleep(80); }
}

async function main() {
  await new Promise((r) => mocks.listen(0, '127.0.0.1', r));
  const mockBase = `http://127.0.0.1:${mocks.address().port}`;
  const ENV = { OLLAMA_HOST: mockBase, STRIPE_SECRET_KEY: 'sk_test_qa', STRIPE_WEBHOOK_SECRET: 'whsec_qa', STRIPE_API_BASE: mockBase, ALLOW_PRIVATE_WEBHOOKS: 'true', APP_URL: 'localhost' };
  const B = await launch(); const P = B.page;
  await P.viewport(MOBILE ? 390 : 1366, MOBILE ? 844 : 1000, MOBILE);
  const results = [], pagesSeen = [];
  // Build the fixture once, then give every page its own copy of that database (same ids everywhere).
  const first = await startServer(ENV), S = await fixture(first);
  first.proc.kill(); await sleep(800);
  const golden = fs.mkdtempSync(path.join(os.tmpdir(), 'appforge-qa-golden-')); fs.cpSync(first.dir, golden, { recursive: true }); fs.rmSync(first.dir, { recursive: true, force: true });
  let srv, work;
  async function fresh() {
    if (srv) { await srv.stop(); fs.rmSync(work, { recursive: true, force: true }); }
    work = fs.mkdtempSync(path.join(os.tmpdir(), 'appforge-qa-page-')); fs.cpSync(golden, work, { recursive: true });
    srv = await startServer({ ...ENV, DB: path.join(work, 'test.db'), DATA_DIR: path.join(work, 'data') });
    const who = { admin: ['admin@t.local', S.P.admin], developer: ['dev@t.local', S.P.dev], user: ['user@t.local', S.P.user] }[ROLE];
    await P.goto(srv.base + '/');
    await P.eval(`localStorage.clear();localStorage.setItem('appforge.lang','en');fetch('/api/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email:${JSON.stringify(who[0])},password:${JSON.stringify(who[1])}})})`);
    await P.goto(srv.base + '/'); await P.waitFor('typeof ME!=="undefined"&&!!ME', 15000);
    await P.eval(INSTRUMENT);
  }
  // the pages: everything in the sidebar, at home and inside the app
  await fresh();
  const discover = async () => P.eval(`[...document.querySelectorAll('#side a[onclick]')].map(a=>({label:a.textContent.trim().replace(/\\s+/g,' '),js:a.getAttribute('onclick')}))`);
  let pages = (await discover()).filter((p) => /go\(/.test(p.js)).map((p) => ({ ...p, app: null }));
  await P.eval(`openApp(${JSON.stringify(S.appId)})`); await idle(P);
  pages.push({ label: 'App home', js: `openApp(${JSON.stringify(S.appId)})`, app: S.appId });
  pages.push(...(await discover()).filter((p) => /go\(\{sec:/.test(p.js)).map((p) => ({ ...p, app: S.appId })));
  pages = pages.filter((p, i) => pages.findIndex((q) => q.js === p.js && q.app === p.app) === i);
  if (ONLY) pages = pages.filter((p) => p.label.toLowerCase().includes(String(ONLY).toLowerCase()));
  console.log(`${pages.length} pages:`, pages.map((p) => p.label).join(' · '));

  const open = async (pg) => {
    await P.eval(`closeModal();${pg.app ? `openApp(${JSON.stringify(pg.app)});` : ''}${pg.js}`); await idle(P); await sleep(150);
  };
  const record = async (pg, scope, c, how, opener) => {
    const st = await P.eval('__qaState()');
    const errs = P.errors.splice(0), fails = st.net.filter((n) => n[2] === 'network error' || n[2] >= 500), warn4 = st.net.filter((n) => n[2] >= 400 && n[2] < 500);
    const all = srv.stderr(), fresh_ = all.slice(srv._seen || 0); srv._seen = all.length;
    const serverErr = (fresh_.match(/(TypeError|ReferenceError|SyntaxError|RangeError|Unhandled|uncaught)[^\n]*/gi) || []).slice(0);
    const effect = st.resetCleared || st.picker > 0 || st.mut > 0 || st.net.length > 0 || st.navigated || st.modal !== st.modalBefore || st.dl || st.opened || st.printed || st.alerts.length || st.toast;
    const formInput = ['select', 'input:checkbox', 'input:radio', 'input:text', 'input:number', 'input:date', 'input:email', 'input:url', 'input:search', 'input:color', 'input:time', 'input:datetime-local', 'textarea'].includes(c.kind) || (c.kind === 'input:file');
    const status = errs.length || st.cerr.length || fails.length || serverErr.length ? 'ERROR' : effect ? 'OK' : st.invalid ? 'VALIDATION' : formInput ? 'INPUT' : 'NO-EFFECT';
    const row = { page: pg.label, scope, opener: opener || null, control: `${c.kind} “${c.txt}”`, handler: c.h, action: how, status,
      effects: [st.resetCleared && 'form cleared', st.picker && 'file picker opened', st.invalid && 'browser validation stopped the submit', st.navigated && 'navigated', st.modal && !st.modalBefore && 'dialog opened', !st.modal && st.modalBefore && 'dialog closed', st.net.length && `${st.net.length} request(s)`, st.dl && 'download', st.opened && 'new window', st.printed && 'print', st.alerts.length && `alert: ${st.alerts[0]}`, st.toast && `toast: ${st.toast}`, st.mut && `${st.mut} DOM change(s)`].filter(Boolean),
      errors: [...errs.map((e) => 'exception: ' + String(e).split('\n')[0]), ...st.cerr.map((e) => 'console.error: ' + e), ...fails.map((n) => `HTTP ${n[2]} ${n[1]} ${n[0]}`), ...serverErr.map((e) => 'server: ' + e)],
      http4xx: warn4.map((n) => `${n[2]} ${n[1]} ${n[0]}`) };
    results.push(row);
    if (!['OK', 'INPUT', 'VALIDATION'].includes(status)) console.log(`  ${status.padEnd(9)} ${pg.label} › ${opener ? opener + ' › ' : ''}${row.control} ${row.errors.join(' | ')}`);
    return st;
  };

  for (const pg of pages) {
    await fresh(); await open(pg);
    pagesSeen.push(pg.label);
    const ctrls = (await P.eval(`__qaControls('main')`)).filter((c) => !SKIP.test(c.txt));
    ctrls.sort((a, b) => DESTRUCTIVE.test(a.txt + a.h) - DESTRUCTIVE.test(b.txt + b.h));
    console.log(`${pg.label}: ${ctrls.length} controls`);
    for (const c of ctrls) {
      await open(pg); await P.eval('__qaReset()');
      let how = await P.eval(`__qaAct('main',${JSON.stringify(c.sig)},${c.n})`);
      // earlier clicks change remembered state (filters, calendar month, 2FA setup…): retry on a fresh server and page
      if (how === 'gone') { await fresh(); await open(pg); await P.eval('__qaReset()'); how = await P.eval(`__qaAct('main',${JSON.stringify(c.sig)},${c.n})`); }
      if (how === 'gone') { results.push({ page: pg.label, scope: 'page', control: `${c.kind} “${c.txt}”`, handler: c.h, status: 'GONE', effects: [], errors: [], http4xx: [] }); continue; }
      await idle(P); await sleep(120);
      const st = await record(pg, 'page', c, how);
      // one level into the dialog it opened
      if (st.modal && !st.modalBefore && c.kind !== 'select') {
        const inner = (await P.eval(`__qaControls('modal')`)).filter((m) => !SKIP.test(m.txt)).slice(0, 45);
        inner.sort((a, b) => DESTRUCTIVE.test(a.txt + a.h) - DESTRUCTIVE.test(b.txt + b.h));
        for (const m of inner) {
          await open(pg); await P.eval(`__qaAct('main',${JSON.stringify(c.sig)},${c.n})`); await idle(P); await sleep(100);
          await P.eval('__qaReset()');
          let h2 = await P.eval(`__qaAct('modal',${JSON.stringify(m.sig)},${m.n})`);
          if (h2 === 'gone') { await fresh(); await open(pg); await P.eval(`__qaAct('main',${JSON.stringify(c.sig)},${c.n})`); await idle(P); await sleep(100); await P.eval('__qaReset()'); h2 = await P.eval(`__qaAct('modal',${JSON.stringify(m.sig)},${m.n})`); }
          if (h2 === 'gone') { results.push({ page: pg.label, scope: 'dialog', opener: c.txt, control: `${m.kind} “${m.txt}”`, handler: m.h, status: 'GONE', effects: [], errors: [], http4xx: [] }); continue; }
          await idle(P); await sleep(120);
          await record(pg, 'dialog', m, h2, c.txt);
        }
      }
    }
  }
  await B.close(); await srv.stop(); fs.rmSync(work, { recursive: true, force: true }); fs.rmSync(golden, { recursive: true, force: true }); mocks.close();
  const sum = (k) => results.filter((r) => r.status === k).length;
  const summary = { role: ROLE, mobile: MOBILE, pages: pagesSeen.length, controls: results.length, ok: sum('OK'), input: sum('INPUT'), validation: sum('VALIDATION'), error: sum('ERROR'), noEffect: sum('NO-EFFECT'), gone: sum('GONE') };
  console.log(JSON.stringify(summary));
  if (OUT) fs.writeFileSync(OUT, JSON.stringify({ summary, pages: pagesSeen, results }, null, 1));
}
module.exports = { fixture, mocks };
if (require.main === module) main().catch((e) => { console.error(e); process.exit(1); });
