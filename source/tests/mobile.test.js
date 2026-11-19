// Feature #30 – mobile-friendly UI, tested in a real headless browser (Chrome/Edge) with touch emulation.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startServer, seed, uid } = require('./helpers');
const { launch, findBrowser, sleep } = require('./browser');

const skip = findBrowser() ? false : 'no Chrome or Edge installed (set CHROME_PATH to run the UI tests)';
let srv, S, B, P, kanbanId;
const PHONE = [375, 812];

before(async () => {
  if (skip) return;
  srv = await startServer(); S = await seed(srv);
  const def = (await S.admin('GET', `/api/apps/${S.appId}`)).body; delete def.records;
  kanbanId = uid();
  def.reports.push({ id: kanbanId, name: 'Order board', formId: S.ord.id, type: 'kanban', groupBy: 'Status' });
  const recs = ['A', 'B', 'C'].map((n, i) => ({ id: 'ord' + n, formId: S.ord.id, createdAt: Date.now() + i, data: { Qty: i + 1, Price: 10, Status: 'New' } }));
  assert.equal((await S.admin('POST', `/api/apps/${S.appId}/sync`, { definition: def, upserts: recs })).status, 200);
  B = await launch(); P = B.page;
  await P.viewport(...PHONE, true);
  await P.goto(srv.base + '/');
  const st = await P.eval(`fetch('/api/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email:'admin@t.local',password:${JSON.stringify(S.P.admin)}})}).then(r=>r.status)`);
  assert.equal(st, 200);
  await P.goto(srv.base + '/');
  await P.waitFor('typeof ME!=="undefined"&&!!ME&&S.apps.length>0');
});
after(async () => { await B?.close(); await srv?.stop(); });

const navOpen = () => P.eval('document.body.classList.contains("navopen")');
const sideRect = () => P.rect('#side');
async function tapEl(selOrExpr) {
  const r = await P.eval(`(()=>{const e=${selOrExpr};if(!e)return null;e.scrollIntoView({block:'center',inline:'center'});const r=e.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()`);
  assert.ok(r, 'element not found: ' + selOrExpr);
  await P.tap(r.x, r.y); await sleep(250);
}

test('#30 phone: the sidebar is a slide-in menu opened from the top bar', { skip }, async () => {
  await P.eval(`openApp(${JSON.stringify(S.appId)})`); await sleep(200);
  assert.equal(await P.eval('getComputedStyle(document.getElementById("mbar")).display'), 'flex');
  const btn = await P.rect('#menuBtn');
  assert.ok(btn.w >= 44 && btn.h >= 44, `menu button is a comfortable touch target (${btn.w}x${btn.h})`);
  let r = await sideRect(); assert.ok(r.x + r.w <= 0, 'menu starts hidden off-screen');
  assert.equal(await P.eval('getComputedStyle(document.getElementById("side")).visibility'), 'hidden', 'hidden menu links are not focusable');
  assert.match(await P.eval('document.getElementById("mtitle").textContent'), /Shop/);

  await tapEl('document.getElementById("menuBtn")'); await sleep(250);
  assert.equal(await navOpen(), true);
  assert.equal(await P.eval('document.getElementById("menuBtn").getAttribute("aria-expanded")'), 'true');
  r = await sideRect(); assert.ok(r.x >= 0 && r.w <= 375 * 0.86, 'menu slides in, leaving some page visible');

  // tapping a link navigates and closes the menu
  await tapEl(`[...document.querySelectorAll('#side a')].find(a=>a.textContent==='Order board')`); await sleep(250);
  assert.equal(await navOpen(), false);
  assert.equal(await P.eval('V.sec+":"+V.id'), 'report:' + kanbanId);
  assert.match(await P.eval('document.getElementById("mtitle").textContent'), /Order board/);

  // Escape and tapping outside also close it
  await P.eval('toggleNav(true)'); assert.equal(await navOpen(), true);
  await P.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  assert.equal(await navOpen(), false);
  await P.eval('toggleNav(true)'); await sleep(250);
  await P.tap(365, 600); await sleep(250);
  assert.equal(await navOpen(), false);
});

test('#30 phone: no page scrolls sideways', { skip }, async () => {
  const pages = [['home', null, null], ['forms', S.appId, S.ord.id], ['entry', S.appId, S.ord.id], ['report', S.appId, kanbanId], ['workflows', S.appId, null],
    ['approvals', S.appId, null], ['portal', S.appId, null], ['settings', S.appId, null], ['functions', S.appId, null], ['permissions', S.appId, null],
    ['users', null, null], ['account', null, null], ['inbox', null, null], ['system', null, null], ['audit', null, null]];
  const table = (await S.admin('GET', `/api/apps/${S.appId}`)).body.reports.find((r) => r.type === 'table').id;
  pages.push(['report', S.appId, table]);
  for (const [sec, appId, id] of pages) {
    await P.eval(`(V={appId:${JSON.stringify(appId)},sec:${JSON.stringify(sec)},id:${JSON.stringify(id)},q:'',sort:null,sel:null},render())`); await sleep(350);
    const [sw, cw] = await P.eval('[document.documentElement.scrollWidth, document.documentElement.clientWidth]');
    assert.ok(sw <= cw + 1, `${sec}${id ? ' ' + id : ''}: page is ${sw}px wide on a ${cw}px screen`);
  }
});

test('#30 phone: kanban cards can be dragged by touch; taps open, swipes don’t move', { skip }, async () => {
  await P.eval(`(V={appId:${JSON.stringify(S.appId)},sec:'report',id:${JSON.stringify(kanbanId)},q:'',sort:null,sel:null},render())`); await sleep(300);
  const card = await P.rect('.kcard[data-id="ordA"]');
  // a quick tap opens the record
  await P.tap(card.cx, card.cy); await sleep(250);
  assert.ok(await P.eval('!!document.querySelector(".modal")'), 'tap opens the record');
  const modal = await P.rect('.modal .card');
  assert.ok(modal.w >= 374, 'record form uses the full phone width');
  await P.eval('closeModal()');
  // a quick swipe doesn't move it
  await P.swipe({ x: card.cx, y: card.cy }, { x: card.cx + 150, y: card.cy });
  await sleep(300);
  assert.equal(await P.eval(`app().records[${JSON.stringify(S.ord.id)}].find(r=>r.id==="ordA").data.Status`), 'New');
  assert.equal(await P.eval('!!document.querySelector(".modal")'), false, 'swipe does not open the record');
  // press-and-hold, then drag to the next column
  await P.eval('document.querySelector(".kanban").scrollLeft=0'); await sleep(100);
  const c2 = await P.eval(`(()=>{const c=[...document.querySelectorAll('.kanban .col')].find(c=>JSON.parse(c.dataset.val)==='Packed');const r=c.getBoundingClientRect();return {x:Math.min(r.x+30,innerWidth-50),y:r.y+40}})()`);
  const a = await P.rect('.kcard[data-id="ordA"]');
  await P.touchDrag({ x: a.cx, y: a.cy }, c2);
  await sleep(300);
  assert.equal(await P.eval('!!document.querySelector(".kghost")'), false, 'drag ghost removed');
  assert.equal(await P.eval('!!document.querySelector(".modal")'), false, 'the drop does not open the record');
  assert.equal(await P.eval(`app().records[${JSON.stringify(S.ord.id)}].find(r=>r.id==="ordA").data.Status`), 'Packed');
  // and the change reached the server
  let saved; for (let i = 0; i < 30 && saved !== 'Packed'; i++) { await sleep(100); saved = (await S.admin('GET', `/api/apps/${S.appId}/forms/Orders/records/ordA`)).body.data.Status; }
  assert.equal(saved, 'Packed');
});

test('#30 desktop layout is unchanged', { skip }, async () => {
  await P.viewport(1280, 800, false); await sleep(300);
  assert.equal(await P.eval('getComputedStyle(document.getElementById("mbar")).display'), 'none');
  const r = await sideRect();
  assert.equal(r.x, 0); assert.equal(Math.round(r.w), 240);
  assert.equal(await P.eval('getComputedStyle(document.getElementById("side")).visibility'), 'visible');
  await P.eval('toggleNav(true)');
  assert.equal(await navOpen(), false, 'the menu toggle does nothing on desktop');
  // shrinking with the menu open, then growing back, leaves no stuck overlay
  await P.viewport(...PHONE, true); await P.eval('toggleNav(true)'); assert.equal(await navOpen(), true);
  await P.viewport(1280, 800, false); await sleep(200);
  assert.equal(await navOpen(), false);
  await P.viewport(...PHONE, true);
});

test('#30 phone: sign-in screen and customer portal fit, with no menu bar', { skip }, async () => {
  const def = (await S.admin('GET', `/api/apps/${S.appId}`)).body; delete def.records;
  def.portal = { enabled: true, title: 'Shop portal', signup: true, forms: [{ formId: S.ord.id, canView: true, canCreate: true }] };
  assert.equal((await S.admin('POST', `/api/apps/${S.appId}/sync`, { definition: def })).status, 200);
  await P.eval(`fetch('/api/logout',{method:'POST',headers:{'Content-Type':'application/json'}})`);
  for (const url of [`/portal/${S.appId}`, '/']) {
    await P.goto(srv.base + url); await sleep(400);
    assert.equal(await P.eval('getComputedStyle(document.getElementById("mbar")).display'), 'none', url + ': no menu bar');
    const [sw, cw] = await P.eval('[document.documentElement.scrollWidth, document.documentElement.clientWidth]');
    assert.ok(sw <= cw + 1, `${url}: ${sw}px wide on ${cw}px`);
    assert.ok(await P.eval('!!document.querySelector("main input[type=email], main input[name=email]")'), url + ': sign-in form shown');
  }
});

test('#30 no script errors in the page', { skip }, () => {
  assert.deepEqual(P.errors, []);
});
