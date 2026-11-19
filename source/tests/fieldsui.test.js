// Feature #34 – the new field types in a real headless browser: builder, entry widgets, saving, display, re-editing.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startServer, seed, uid } = require('./helpers');
const { launch, findBrowser, sleep } = require('./browser');

const skip = findBrowser() ? false : 'no Chrome or Edge installed (set CHROME_PATH to run the UI tests)';
const PNG64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
let srv, S, B, P, formId;

before(async () => {
  if (skip) return;
  srv = await startServer(); S = await seed(srv);
  B = await launch(); P = B.page;
  await P.viewport(1280, 1000, false);
  await P.goto(srv.base + '/');
  await P.eval(`fetch('/api/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email:'admin@t.local',password:${JSON.stringify(S.P.admin)}})})`);
  await P.goto(srv.base + '/');
  await P.waitFor('typeof ME!=="undefined"&&!!ME&&S.apps.length>0');
});
after(async () => { await B?.close(); await srv?.stop(); });
const serverDef = async () => (await S.admin('GET', `/api/apps/${S.appId}`)).body;

test('#34 UI: the builder offers the new types; a subform gets editable columns', { skip }, async () => {
  formId = await P.eval(`(()=>{const a=S.apps.find(x=>x.id===${JSON.stringify(S.appId)});const f={id:uid(),name:'Docs',fields:[{id:uid(),type:'text',label:'Title',name:'Title'}]};a.forms.push(f);a.records[f.id]=[];save();V={appId:a.id,sec:'forms',id:f.id,sel:null,q:'',sort:null};render();return f.id})()`);
  for (const t of ['image', 'file', 'richtext', 'signature', 'address', 'subform']) {
    assert.ok(await P.eval(`[...document.querySelectorAll('.palette button')].some(b=>b.getAttribute('onclick')==="addField('${t}')")`), t + ' in the palette');
    await P.eval(`addField('${t}')`); await sleep(50);
  }
  // the subform's properties: default columns, add one
  assert.match(await P.eval(`document.querySelector('.builder > .card:last-child').innerText`), /Columns[\s\S]*Item[\s\S]*Amount/);
  await P.eval(`sfNew()`); await sleep(50);
  await P.eval(`(()=>{const i=sub=>[...document.querySelectorAll('.builder > .card:last-child input[aria-label="Column label"]')].pop();const x=i();x.value='Note';x.dispatchEvent(new Event('change'))})()`);
  await sleep(400);
  const d = await serverDef();
  const f = d.forms.find((x) => x.id === formId);
  assert.deepEqual(f.fields.map((x) => x.type), ['text', 'image', 'file', 'richtext', 'signature', 'address', 'subform']);
  assert.deepEqual(f.fields[6].subFields.map((s) => s.label), ['Item', 'Qty', 'Rate', 'Amount', 'Note']);
  // a parent formula over the rows
  await P.eval(`(()=>{const f=form(app(),${JSON.stringify(formId)});f.fields.push({id:uid(),type:'formula',label:'Total',name:'Total',formula:'SUMOF('+f.fields[6].name+', "Amount")'});save()})()`);
  await sleep(300);
});

test('#34 UI: filling every new widget and saving', { skip }, async () => {
  await P.eval(`(V={appId:${JSON.stringify(S.appId)},sec:'entry',id:${JSON.stringify(formId)},sel:null,q:'',sort:null},render(),1)`); await sleep(100);
  const names = await P.eval(`form(app(),${JSON.stringify(formId)}).fields.map(x=>x.name)`);
  const [, img, file, rich, sig, addr, items] = names;
  await P.eval(`document.querySelector('#entry [name=Title]').value='Invoice 1'`);
  // image and file upload through the real file inputs
  await P.eval(`(()=>{const put=(sel,file)=>{const i=document.querySelector(sel);const dt=new DataTransfer();dt.items.add(file);i.files=dt.files;i.dispatchEvent(new Event('change'))};
    const b=Uint8Array.from(atob(${JSON.stringify(PNG64)}),c=>c.charCodeAt(0));
    const boxes=[...document.querySelectorAll('#entry .fu')];
    put('#entry .fu[data-kind=image] input[type=file]',new File([b],'photo.png',{type:'image/png'}));
    put('#entry .fu[data-kind=file] input[type=file]',new File(['a,b\\n1,2'],'data.csv',{type:'text/csv'}))})()`);
  await P.waitFor(`document.querySelector('#entry .fu[data-kind=image] img')&&/data.csv/.test(document.querySelector('#entry .fu[data-kind=file]').innerText)`);
  // rich text: a real paste event carrying formatting plus attack HTML – only the formatting may arrive
  await P.eval(`(()=>{const ed=document.querySelector('#entry .rte-ed');ed.focus();const dt=new DataTransfer();
    dt.setData('text/html','Hello <b>bold</b> <img src=x onerror="window.pwned=1"><script>window.pwned=2</script><a href="javascript:window.pwned=3">x</a>');dt.setData('text/plain','Hello bold');
    ed.dispatchEvent(new ClipboardEvent('paste',{clipboardData:dt,bubbles:true,cancelable:true}))})()`);
  await sleep(300);
  // signature: draw with real mouse events
  await P.eval(`document.querySelector('#entry .sig canvas').scrollIntoView({block:'center'})`); await sleep(100);
  const c = await P.rect('#entry .sig canvas');
  await P.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: c.x + 20, y: c.y + 30, button: 'left', clickCount: 1 });
  for (let i = 1; i <= 10; i++) await P.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: c.x + 20 + i * 15, y: c.y + 30 + (i % 2) * 40, button: 'left', buttons: 1 });
  await P.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: c.x + 170, y: c.y + 70, button: 'left', clickCount: 1 });
  assert.match(await P.eval(`document.querySelector('#entry .sig input[type=hidden]').value.slice(0,22)`), /^data:image\/png;base64,/);
  // address
  await P.eval(`(()=>{const v={street:'12 MG Road',city:'Pune',postal:'411001',country:'India'};for(const [k,x] of Object.entries(v))document.querySelector('#entry .addr [data-k='+k+']').value=x})()`);
  // subform rows: formulas update as you type
  const addRow = `[...document.querySelectorAll('#entry .subf button')].find(b=>b.textContent.includes('Add row')).click()`;
  await P.eval(addRow); await P.eval(addRow);
  await P.eval(`(()=>{const rows=document.querySelectorAll('#entry .subf tbody tr');const set=(tr,k,v)=>{const e=tr.querySelector('[data-sub='+k+']');e.value=v;e.dispatchEvent(new Event('input',{bubbles:true}))};
    set(rows[0],'Item','Pen');set(rows[0],'Qty','2');set(rows[0],'Rate','10');set(rows[1],'Item','Book');set(rows[1],'Qty','3');set(rows[1],'Rate','50')})()`);
  assert.deepEqual(await P.eval(`[...document.querySelectorAll('#entry .subf [data-subf=Amount]')].map(e=>e.textContent)`), ['20', '150'], 'row formulas live');
  await P.eval(`document.querySelector('#entry button.primary').click()`);
  let rec; for (let i = 0; i < 40 && !rec; i++) { await sleep(100); rec = (await S.admin('GET', `/api/apps/${S.appId}/forms/Docs/records`)).body.records?.[0]; }
  assert.ok(rec, 'saved');
  const d = rec.data;
  assert.equal(d.Title, 'Invoice 1');
  assert.equal(d[img].name, 'photo.png'); assert.equal(d[img].type, 'image/png');
  assert.equal(d[file].name, 'data.csv'); assert.equal(d[file].type, 'text/plain');
  assert.equal(d[rich], 'Hello <b>bold</b> <a>x</a>', 'formatting kept; image, script and the javascript: link address removed');
  assert.match(d[sig], /^data:image\/png;base64,/);
  assert.deepEqual(d[addr], { street: '12 MG Road', city: 'Pune', postal: '411001', country: 'India' });
  assert.deepEqual(d[items].map((r) => [r.Item, r.Qty, r.Rate, r.Amount]), [['Pen', 2, 10, 20], ['Book', 3, 50, 150]]);
  assert.equal(d.Total, 170);
  assert.equal(await P.eval('window.pwned===undefined'), true, 'nothing from the rich text ran');
});

test('#34 UI: values display in reports, and re-saving a record keeps everything', { skip }, async () => {
  await P.eval(`(()=>{const a=app();a.reports.push({id:'docs_r',name:'All Docs',formId:${JSON.stringify(formId)},type:'table'});save();V={appId:a.id,sec:'report',id:'docs_r',q:'',sort:null};render()})()`);
  await P.waitFor(`document.querySelectorAll('main tbody tr').length===1&&!!document.querySelector('main tbody img[alt="photo.png"]')`);
  const row = await P.eval(`document.querySelector('main tbody tr').innerText`);
  assert.match(row, /data\.csv/); assert.match(row, /Hello bold/); assert.match(row, /12 MG Road, Pune/); assert.match(row, /2 rows/);
  assert.equal(await P.eval(`(async()=>{const r=await fetch(document.querySelector('main tbody img[alt="photo.png"]').src);return r.status+' '+r.headers.get('content-type')})()`), '200 image/png');
  const before = (await S.admin('GET', `/api/apps/${S.appId}/forms/Docs/records`)).body.records[0];
  await P.eval(`document.querySelector('main tbody tr button').click()`); await sleep(150);
  assert.equal(await P.eval(`document.querySelectorAll('#entry .subf tbody tr').length`), 2, 'rows shown for editing');
  await P.eval(`document.querySelector('#entry [name=Title]').value='Invoice 1 (edited)';document.querySelector('#entry button.primary').click()`);
  let after; for (let i = 0; i < 40; i++) { await sleep(100); after = (await S.admin('GET', `/api/apps/${S.appId}/forms/Docs/records`)).body.records[0]; if (after.data.Title.includes('edited')) break; }
  assert.equal(after.data.Title, 'Invoice 1 (edited)');
  for (const k of Object.keys(before.data)) if (k !== 'Title') assert.deepEqual(after.data[k], before.data[k], k + ' unchanged');
});

test('#34 UI: no script errors', { skip }, () => { assert.deepEqual(P.errors, []); });
