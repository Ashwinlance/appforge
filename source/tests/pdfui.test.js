// Feature #46 – PDF and print in a real headless browser.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startServer, seed } = require('./helpers');
const { launch, findBrowser, sleep } = require('./browser');

const skip = findBrowser() ? false : 'no Chrome or Edge installed (set CHROME_PATH to run the UI tests)';
let srv, S, B, P, rec;
before(async () => {
  if (skip) return;
  srv = await startServer(); S = await seed(srv);
  rec = (await S.admin('POST', `/api/apps/${S.appId}/forms/Orders/records`, { data: { Customer: S.asha.id, Qty: 3, Price: 250, Status: 'Packed' } })).body;
  B = await launch(); P = B.page;
  await P.viewport(1280, 1000, false);
  await P.goto(srv.base + '/');
  await P.eval(`fetch('/api/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email:'admin@t.local',password:${JSON.stringify(S.P.admin)}})})`);
  await P.goto(srv.base + '/');
  await P.waitFor('typeof ME!=="undefined"&&!!ME&&S.apps.length>0');
  // capture new tabs and downloads instead of opening them
  // (the page's CSP blocks fetch() of blob: URLs, so downloaded files are checked through the Blob itself)
  await P.eval(`window._opened=[];window.open=(u)=>{_opened.push(u);return null};window._dl=[];window._blobs=[];const cou=URL.createObjectURL;URL.createObjectURL=(b)=>{_blobs.push(b);return cou(b)};HTMLAnchorElement.prototype.click=function(){_dl.push({href:this.href,name:this.download})}`);
});
after(async () => { await B?.close(); await srv?.stop(); });
const fetchType = (u) => P.eval(`fetch(${JSON.stringify(u)}).then(async r=>r.status+' '+r.headers.get('content-type')+' '+(await r.arrayBuffer()).byteLength)`);
const reportId = () => P.eval(`app().reports[0].id`);

test('#46 UI: a record’s PDF and Print buttons', { skip }, async () => {
  await P.eval(`(V={appId:${JSON.stringify(S.appId)},sec:'report',id:S.apps[0].reports[0].id,q:'',sort:null},render(),recordModal(${JSON.stringify(S.ord.id)},${JSON.stringify(rec.id)}))`);
  assert.deepEqual(await P.eval(`[...document.querySelectorAll('#modal button')].map(b=>b.textContent).filter(t=>['PDF','Print','History'].includes(t))`), ['PDF', 'Print', 'History']);
  await P.eval(`[...document.querySelectorAll('#modal button')].find(b=>b.textContent==='PDF').click()`);
  const url = await P.eval('_opened.pop()');
  assert.match(url, new RegExp(`/records/${rec.id}/pdf$`));
  assert.match(await fetchType(url), /^200 application\/pdf \d+/);
  await P.eval('closeModal()');
});

test('#46 UI: report PDF downloads the matching records; the toolbar has Print', { skip }, async () => {
  await P.eval(`(V={appId:${JSON.stringify(S.appId)},sec:'report',id:app().reports[0].id,q:'',sort:null},render())`);
  assert.ok(await P.eval(`[...document.querySelectorAll('main .top button')].some(b=>b.textContent==='Print')`));
  await P.eval(`reportPdf(${JSON.stringify(await reportId())})`);
  await P.waitFor('_dl.length>0');
  const d = await P.eval('_dl.pop()');
  assert.equal(d.name, 'All Orders.pdf');
  assert.match(await P.eval(`(async()=>{const b=_blobs.pop();return b.type+' '+new TextDecoder().decode((await b.arrayBuffer()).slice(0,5))})()`), /^application\/pdf %PDF-$/, 'the downloaded file is a PDF');
});

test('#46 UI: making a record template, choosing it, previewing it, attaching it to an email', { skip }, async () => {
  await P.eval(`(V={appId:${JSON.stringify(S.appId)},sec:'templates',id:null},render())`);
  assert.match(await P.eval(`document.querySelector('main').innerText`), /Record templates[\s\S]*No templates yet/);
  await P.eval(`teOpen();teForm(${JSON.stringify(S.ord.id)})`); await sleep(100);
  await P.eval(`(()=>{document.getElementById('te_name').value='Packing slip';const ed=document.querySelector('#modal .rte-ed');ed.innerHTML='<p>Ship to: </p>';
    const r=document.createRange();r.selectNodeContents(ed.querySelector('p'));r.collapse(false);const s=getSelection();s.removeAllRanges();s.addRange(r);teInsert('Customer');document.getElementById('te_size').value='Letter'})()`);
  await P.eval(`tePreview()`);
  await P.waitFor('_opened.length>0', 8000);
  const url = await P.eval('_opened.pop()');
  assert.match(url, /\/pdf\?template=/);
  assert.match(await fetchType(url), /^200 application\/pdf \d+/);
  const t = (await S.admin('GET', `/api/apps/${S.appId}`)).body.templates[0];
  assert.equal(t.name, 'Packing slip'); assert.equal(t.pageSize, 'Letter'); assert.match(t.body, /Ship to:\s?\{\{Customer\}\}/);
  await P.eval('closeModal()');
  // the record dialog now offers a choice
  await P.eval(`recordModal(${JSON.stringify(S.ord.id)},${JSON.stringify(rec.id)})`);
  assert.deepEqual(await P.eval(`[...document.querySelector('#modal select[aria-label="Download as PDF"]').options].map(o=>o.textContent)`), ['PDF…', 'Standard layout', 'Packing slip']);
  await P.eval('closeModal()');
  // email actions can attach it
  await P.eval(`(()=>{const a=app();a.workflows.push({id:uid(),name:'Mail',formId:${JSON.stringify(S.ord.id)},event:'create',cond:null,actions:[{type:'email',to:'x@t.local',subject:'s',body:'b'}]});save();V={appId:a.id,sec:'workflows',id:null};render()})()`);
  const html = await P.eval(`attachPdfSelect('WF.actions',0,{type:'email',attachPdf:${JSON.stringify(t.id)}},app(),form(app(),${JSON.stringify(S.ord.id)}))`);
  assert.match(html, /Attach the record as a PDF[\s\S]*Packing slip/); assert.match(html, /hidden from some users/);
});

test('#46 UI: print layout hides the app around the content', { skip }, async () => {
  await P.eval(`(V={appId:${JSON.stringify(S.appId)},sec:'report',id:app().reports[0].id,q:'',sort:null},render())`);
  await P.send('Emulation.setEmulatedMedia', { media: 'print' });
  assert.equal(await P.eval(`getComputedStyle(document.getElementById('side')).display`), 'none');
  assert.equal(await P.eval(`getComputedStyle(document.querySelector('main .top button')).display`), 'none');
  assert.equal(await P.eval(`getComputedStyle(document.querySelector('main tbody tr td:last-child')).display`), 'none', 'Edit/Delete column hidden');
  await P.eval(`recordModal(${JSON.stringify(S.ord.id)},${JSON.stringify(rec.id)});document.body.classList.add('print-modal')`);
  assert.equal(await P.eval(`getComputedStyle(document.querySelector('.app')).display`), 'none');
  assert.equal(await P.eval(`getComputedStyle(document.getElementById('modal')).display`), 'block');
  await P.eval(`document.body.classList.remove('print-modal');closeModal()`);
  await P.send('Emulation.setEmulatedMedia', { media: '' });
});

test('#46 UI: no script errors', { skip }, () => { assert.deepEqual(P.errors, []); });
