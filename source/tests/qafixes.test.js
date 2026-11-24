// Regressions for UI issues found in the QA audit (QA_AUDIT_REPORT.md), in a real headless browser:
//  • the rich-text toolbar only reacted to a mouse press – keyboard users (Tab to "Bold", Enter/Space) got nothing
//  • "Open portal" was a <button> inside a link (nested interactive elements: two tab stops, invalid HTML)
//  • changing a map report's date filter threw "Map container is already initialized" (two quick redraws)
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startServer, seed, uid } = require('./helpers');
const { launch, findBrowser, sleep } = require('./browser');

const skip = findBrowser() ? false : 'no Chrome or Edge installed (set CHROME_PATH to run the UI tests)';
let srv, S, B, P, form, places, mapRep;
before(async () => {
  if (skip) return;
  srv = await startServer(); S = await seed(srv);
  const def = (await S.admin('GET', `/api/apps/${S.appId}`)).body; delete def.records; delete def.large;
  form = { id: uid(), name: 'Notes', fields: [{ id: uid(), type: 'richtext', label: 'Body', name: 'Body' }] };
  def.forms.push(form); def.portal = { enabled: true, title: 'Shop', forms: [] };
  places = { id: uid(), name: 'Places', fields: [{ id: uid(), type: 'text', label: 'Name', name: 'Name' }, { id: uid(), type: 'date', label: 'On', name: 'On' }, { id: uid(), type: 'decimal', label: 'Lat', name: 'Lat' }, { id: uid(), type: 'decimal', label: 'Lng', name: 'Lng' }] };
  mapRep = { id: uid(), name: 'Places map', formId: places.id, type: 'map', latField: 'Lat', lngField: 'Lng' };
  def.forms.push(places); def.reports.push(mapRep);
  await S.admin('POST', `/api/apps/${S.appId}/sync`, { definition: def });
  await S.admin('POST', `/api/apps/${S.appId}/forms/Places/records`, { data: { Name: 'Pune', On: new Date().toISOString().slice(0, 10), Lat: 18.52, Lng: 73.85 } });
  B = await launch(); P = B.page; await P.viewport(1280, 900, false);
  await P.goto(srv.base + '/');
  await P.eval(`localStorage.setItem('appforge.lang','en');fetch('/api/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email:'admin@t.local',password:${JSON.stringify(S.P.admin)}})})`);
  await P.goto(srv.base + '/'); await P.waitFor('typeof ME!=="undefined"&&!!ME&&S.apps.length>0');
  await P.eval(`openApp(${JSON.stringify(S.appId)})`);
});
after(async () => { await B?.close(); await srv?.stop(); });
// a real key press: keyDown carries the character, which is what activates a focused button (Enter / Space)
const key = async (k, code, vk) => { const text = k === 'Enter' ? String.fromCharCode(13) : k === ' ' ? ' ' : undefined;
  await P.send('Input.dispatchKeyEvent', { type: 'keyDown', key: k, code, windowsVirtualKeyCode: vk, ...(text ? { text } : {}) }); await P.send('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code, windowsVirtualKeyCode: vk }); await sleep(150); };

test('rich-text toolbar works from the keyboard (Tab to the button, Enter / Space)', { skip }, async () => {
  await P.eval(`go({sec:'entry',id:${JSON.stringify(form.id)}})`); await sleep(300);
  // type and select a word, then move focus to "Bold" with the keyboard and press Enter
  await P.eval(`(()=>{const ed=document.querySelector('.rte-ed');ed.focus();ed.textContent='hello';const r=document.createRange();r.selectNodeContents(ed);getSelection().removeAllRanges();getSelection().addRange(r);document.querySelector('.rte button[title=Bold]').focus()})()`);
  await key('Enter', 'Enter', 13);
  assert.match(await P.eval(`document.querySelector('.rte-ed').innerHTML`), /<b>hello<\/b>|<strong>hello<\/strong>/);
  await P.eval(`document.querySelector('.rte button[title=Italic]').focus()`);
  await key(' ', 'Space', 32);
  assert.match(await P.eval(`document.querySelector('.rte-ed').innerHTML`), /<i>|<em>/);
  assert.match(await P.eval(`document.querySelector('.rte input[type=hidden]').value`), /<b>|<strong>/, 'the saved value follows');
});

test('“Open portal” is one button (not a button inside a link) and opens the portal', { skip }, async () => {
  await P.eval(`window.__opened=[];window.open=(u,t)=>{window.__opened.push([u,t]);return null};go({sec:'portal',id:null})`); await sleep(300);
  assert.equal(await P.eval(`document.querySelectorAll('main a button, main button a').length`), 0);
  await P.eval(`[...document.querySelectorAll('main button')].find(b=>b.textContent==='Open portal').click()`);
  assert.deepEqual(await P.eval('window.__opened'), [[`${srv.base}/portal/${S.appId}`, '_blank']]);
  assert.deepEqual(P.errors, []);
});

test('a map report can be filtered by date without errors (the map is redrawn, not initialized twice)', { skip }, async () => {
  await P.eval(`go({sec:'report',id:${JSON.stringify(mapRep.id)}})`);
  await P.waitFor(`!!document.querySelector('.mapbox .leaflet-container, .mapbox.leaflet-container')`, 10000);
  for (const v of [1, 2, 0]) {
    await P.eval(`(()=>{const s=[...document.querySelectorAll('main select')].find(s=>[...s.options].some(o=>o.text==='Today'));s.selectedIndex=${v};s.dispatchEvent(new Event('change',{bubbles:true}))})()`);
    await sleep(400);
  }
  assert.deepEqual(P.errors, []);
  assert.equal(await P.eval(`document.querySelectorAll('.mapbox.leaflet-container').length`), 1);
  assert.equal(await P.eval(`document.querySelector('.mapbox').dataset.points`), '1');
});

test('accessibility: no nested controls, every control has a name and is reachable with Tab (key pages)', { skip }, async () => {
  const { CHECK } = require('./qa/a11y');
  const pages = [`go({sec:'entry',id:${JSON.stringify(S.ord.id)}})`, `go({sec:'entry',id:${JSON.stringify(form.id)}})`, `go({sec:'forms',id:null})`, `go({sec:'permissions',id:null})`,
    `go({sec:'portal',id:null})`, `go({appId:null,sec:'users',id:null})`, `go({appId:null,sec:'audit',id:null})`, `go({appId:null,sec:'system',id:null})`, `go({appId:null,sec:'account',id:null})`];
  for (const js of pages) {
    await P.eval(`closeModal();openApp(${JSON.stringify(S.appId)});${js}`); await sleep(500);
    const r = await P.eval(CHECK);
    assert.deepEqual({ nested: r.nested, unnamed: r.unnamed, noTab: r.noTab, imgs: r.imgs }, { nested: [], unnamed: [], noTab: [], imgs: [] }, js);
  }
});

test('keyboard navigation: Tab through the sign-in form and press Enter; Tab reaches the rich-text editor', { skip }, async () => {
  const L = await launch(), Q = L.page;
  try {
    await Q.viewport(1280, 900, false); await Q.goto(srv.base + '/'); await Q.waitFor(`!!document.querySelector('main input[name=email]')`);
    const press = async (k, code, vk, text) => { await Q.send('Input.dispatchKeyEvent', { type: 'keyDown', key: k, code, windowsVirtualKeyCode: vk, ...(text ? { text } : {}) }); await Q.send('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code, windowsVirtualKeyCode: vk }); await sleep(60); };
    await Q.eval(`document.querySelector('main input[name=email]').focus()`);
    await Q.send('Input.insertText', { text: 'admin@t.local' });
    await press('Tab', 'Tab', 9);
    assert.equal(await Q.eval('document.activeElement.name'), 'password', 'Tab moves to the password');
    await Q.send('Input.insertText', { text: S.P.admin });
    await press('Enter', 'Enter', 13, String.fromCharCode(13));
    await Q.waitFor('typeof ME!=="undefined"&&!!ME&&S.apps.length>0', 8000);   // signed in and the apps loaded
    // Tab from the field before the editor lands in the editor
    await Q.eval(`openApp(${JSON.stringify(S.appId)});go({sec:'entry',id:${JSON.stringify(form.id)}})`); await sleep(300);
    await Q.eval(`[...document.querySelectorAll('.rte button')].pop().focus()`);
    await press('Tab', 'Tab', 9);
    assert.equal(await Q.eval(`document.activeElement.classList.contains('rte-ed')`), true, 'the editor is in the Tab order');
    assert.deepEqual(Q.errors, []);
  } finally { await L.close(); }
});
