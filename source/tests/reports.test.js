// Feature #35 – calendar, timeline, pivot and map reports, for a small form (browser) and a large one (server).
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startServer, seed, uid } = require('./helpers');
const { launch, findBrowser, sleep } = require('./browser');

const skip = findBrowser() ? false : 'no Chrome or Edge installed (set CHROME_PATH to run the UI tests)';
const pad = (n) => String(n).padStart(2, '0');
const now = new Date(), Y = now.getFullYear(), M = now.getMonth();
const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const STATUS = ['Open', 'Done'], TEAM = ['North', 'South', 'East'];
// i-th record: starts on day (i % 28) + 1 of this month, lasts 0–2 extra days; every 7th has no location
const gen = (i) => { const s = new Date(Y, M, (i % 28) + 1), e = new Date(Y, M, (i % 28) + 1 + (i % 3));
  return { Name: `Job ${i}`, Start: ymd(s), End: ymd(e), Status: STATUS[i % 2], Team: TEAM[i % 3], Hours: (i % 5) + 1, Lat: i % 7 ? 18 + (i % 10) / 10 : '', Lng: i % 7 ? 73 + (i % 10) / 10 : '' }; };
const SMALL = 30, BIG = 150;
let srv, S, B, P, forms = {}, reps = {}, data = {};

before(async () => {
  if (skip) return;
  srv = await startServer({ LARGE_FORM_THRESHOLD: '100' }); S = await seed(srv);
  const def = (await S.admin('GET', `/api/apps/${S.appId}`)).body; delete def.records; delete def.large;
  const fields = () => [{ type: 'text', name: 'Name' }, { type: 'date', name: 'Start' }, { type: 'date', name: 'End' }, { type: 'dropdown', name: 'Status', options: STATUS },
    { type: 'dropdown', name: 'Team', options: TEAM }, { type: 'number', name: 'Hours' }, { type: 'decimal', name: 'Lat' }, { type: 'decimal', name: 'Lng' }].map((x) => ({ id: uid(), label: x.name, ...x }));
  for (const [k, n] of [['small', 'Tasks'], ['big', 'Visits']]) {
    forms[k] = { id: uid(), name: n, fields: fields() };
    reps[k] = { calendar: uid(), timeline: uid(), pivot: uid(), map: uid() };
    def.forms.push(forms[k]);
    def.reports.push({ id: reps[k].calendar, name: n + ' calendar', formId: forms[k].id, type: 'calendar', dateField: 'Start', endField: 'End', colorBy: 'Status' },
      { id: reps[k].timeline, name: n + ' timeline', formId: forms[k].id, type: 'timeline', dateField: 'Start', endField: 'End', colorBy: 'Team' },
      { id: reps[k].pivot, name: n + ' pivot', formId: forms[k].id, type: 'pivot', rowField: 'Status', colField: 'Team', agg: 'sum', aggField: 'Hours' },
      { id: reps[k].map, name: n + ' map', formId: forms[k].id, type: 'map', latField: 'Lat', lngField: 'Lng', colorBy: 'Team' });
  }
  assert.equal((await S.admin('POST', `/api/apps/${S.appId}/sync`, { definition: def })).status, 200);
  for (const [k, n, count] of [['small', 'Tasks', SMALL], ['big', 'Visits', BIG]]) {
    data[k] = Array.from({ length: count }, (_, i) => gen(i));
    const r = await S.admin('POST', `/api/apps/${S.appId}/forms/${n}/records/bulk`, { records: data[k] });
    assert.equal(r.body.created, count, JSON.stringify(r.body.errors?.slice(0, 2)));
  }
  B = await launch(); P = B.page;
  await P.viewport(1280, 1000, false);
  await P.goto(srv.base + '/');
  await P.eval(`fetch('/api/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email:'admin@t.local',password:${JSON.stringify(S.P.admin)}})})`);
  await P.goto(srv.base + '/');
  await P.waitFor('typeof ME!=="undefined"&&!!ME&&S.apps.length>0');
});
after(async () => { await B?.close(); await srv?.stop(); });

const show = (id) => P.eval(`(V={appId:${JSON.stringify(S.appId)},sec:'report',id:${JSON.stringify(id)},q:'',sort:null,sel:null,qf:null,bp:null,cal:null,tl:null},render(),1)`);
const covers = (list, day) => list.filter((x) => x.Start <= day && x.End >= day).length;

test('#35 the large form really is served by the server', { skip }, async () => {
  assert.deepEqual(await P.eval(`Object.keys(S.apps[0].large)`), [forms.big.id]);
});

for (const k of ['small', 'big']) {
  test(`#35 calendar (${k} form): records on the days they cover, overflow list, month navigation`, { skip }, async () => {
    await show(reps[k].calendar);
    await P.waitFor(`document.querySelectorAll('.calday').length>=28`);
    const day = ymd(new Date(Y, M, 10)), want = covers(data[k], day);
    const got = await P.eval(`(()=>{const c=document.querySelector('.calday[aria-label="${day}"]');const more=c.querySelector('.calmore');return c.querySelectorAll('.calchip').length+(more?+more.textContent.match(/\\d+/)[0]:0)})()`);
    assert.equal(got, want, 'records on ' + day);
    if (want > 3) {
      await P.eval(`document.querySelector('.calday[aria-label="${day}"] .calmore').click()`);
      assert.equal(await P.eval(`document.querySelectorAll('#modal .calchip').length`), want);
      await P.eval('closeModal()');
    }
    assert.ok(await P.eval(`/Status:/.test(document.querySelector('main').innerText)`), 'colour legend');
    await P.eval(`document.querySelector('.calchip').click()`); await sleep(100);
    assert.ok(await P.eval(`!!document.querySelector('#modal #entry')`), 'a chip opens the record'); await P.eval('closeModal()');
    const title = await P.eval(`document.querySelector('main .card b').textContent`);
    await P.eval(`document.querySelector('main [aria-label="Next month"]').click()`); await sleep(150);
    assert.notEqual(await P.eval(`document.querySelector('main .card b').textContent`), title);
    await P.eval(`[...document.querySelectorAll('main .card button')].find(b=>b.textContent==='Today').click()`); await sleep(150);
    assert.equal(await P.eval(`document.querySelector('main .card b').textContent`), title);
  });

  test(`#35 timeline (${k} form): one bar per record in the window, zoom`, { skip }, async () => {
    await show(reps[k].timeline);
    await P.eval(`(V.tl={rid:${JSON.stringify(reps[k].timeline)},from:'${ymd(new Date(Y, M, 1))}',span:31},render())`);
    await P.waitFor(`document.querySelectorAll('.tlbar').length>0`);
    const wEnd = ymd(new Date(Y, M, 32)), wStart = ymd(new Date(Y, M, 1));
    const want = Math.min(data[k].filter((x) => x.Start < wEnd && x.End >= wStart).length, 500);
    assert.equal(await P.eval(`document.querySelectorAll('.tlbar').length`), want);
    const w = await P.eval(`[...document.querySelectorAll('.tlbar')].map(b=>parseFloat(b.style.width))`);
    assert.ok(w.every((x) => x > 0 && x <= 100));
    await P.eval(`(()=>{const s=document.querySelector('main select[aria-label="Zoom"]');s.value='14';s.dispatchEvent(new Event('change'))})()`);
    await P.waitFor(`document.querySelector('main select[aria-label="Zoom"]').value==='14'`);
    const want14 = data[k].filter((x) => x.Start < ymd(new Date(Y, M, 15)) && x.End >= wStart).length;
    await P.waitFor(`document.querySelectorAll('.tlbar').length===${want14}`);
  });

  test(`#35 pivot (${k} form): sums per row × column with totals`, { skip }, async () => {
    await show(reps[k].pivot);
    await P.waitFor(`!!document.querySelector('table.pivot')`);
    const cells = await P.eval(`[...document.querySelectorAll('table.pivot tbody tr')].map(tr=>[...tr.children].map(c=>c.textContent.trim()))`);
    const head = await P.eval(`[...document.querySelectorAll('table.pivot thead th')].map(c=>c.textContent.trim())`);
    assert.deepEqual(head.slice(1), [...TEAM, 'Total']);
    for (const st of STATUS) {
      const row = cells.find((r) => r[0] === st);
      TEAM.forEach((t, j) => { const v = data[k].filter((x) => x.Status === st && x.Team === t).reduce((s, x) => s + x.Hours, 0); assert.equal(row[j + 1], v ? v.toLocaleString() : '–', `${st}/${t}`); });
      assert.equal(row[4], data[k].filter((x) => x.Status === st).reduce((s, x) => s + x.Hours, 0).toLocaleString());
    }
    const grand = await P.eval(`document.querySelector('table.pivot tfoot tr').lastElementChild.textContent`);
    assert.equal(grand, data[k].reduce((s, x) => s + x.Hours, 0).toLocaleString());
  });

  test(`#35 map (${k} form): a marker for every record with a valid location`, { skip }, async () => {
    await show(reps[k].map);
    await P.waitFor(`typeof L!=='undefined'&&document.querySelectorAll('.mapbox path.leaflet-interactive').length>0`, 10000);
    const want = data[k].filter((x) => x.Lat !== '').length;
    assert.equal(await P.eval(`document.querySelectorAll('.mapbox path.leaflet-interactive').length`), want);
    // small forms also report records without a location (large forms only fetch records that have one)
    assert.match(await P.eval(`document.querySelector('main').innerText`), new RegExp(`${want} records on the map${k === 'small' ? ` · ${data[k].length - want} without a valid location` : ''}`));
    assert.match(await P.eval(`document.querySelector('.leaflet-control-attribution').textContent`), /OpenStreetMap/);
    // a marker's popup opens the record
    await P.eval(`document.querySelector('.mapbox path.leaflet-interactive').dispatchEvent(new MouseEvent('click',{bubbles:true}))`); await sleep(200);
    await P.eval(`[...document.querySelectorAll('.leaflet-popup button')].find(b=>b.textContent==='Open record').click()`); await sleep(150);
    assert.ok(await P.eval(`!!document.querySelector('#modal #entry')`)); await P.eval('closeModal()');
  });
}

test('#35 report editor: the new types, their settings, and checks before saving', { skip }, async () => {
  await P.eval(`reportModal()`); await sleep(100);
  const opts = await P.eval(`[...document.querySelectorAll('#modal select')].find(s=>[...s.options].some(o=>o.value==='calendar')).options.length`);
  assert.equal(opts, 7);
  await P.eval(`(RP.formId=${JSON.stringify(forms.small.id)},RP.type='calendar',RP.name='Cal',rpDraw())`);
  assert.match(await P.eval(`document.querySelector('#modal').innerText`), /Date field[\s\S]*Ends on/);
  let toastText = await P.eval(`(saveReport(),document.getElementById('toast').textContent)`);
  assert.match(toastText, /Pick the date field/);
  await P.eval(`(RP.type='pivot',RP.rowField='Status',RP.agg='sum',rpDraw())`);
  toastText = await P.eval(`(saveReport(),document.getElementById('toast').textContent)`);
  assert.match(toastText, /number field/);
  await P.eval(`(RP.aggField='Hours',saveReport())`); await sleep(200);
  assert.equal(await P.eval(`!!document.querySelector('table.pivot')`), true);
  // renaming a field keeps the new report types pointing at it
  await P.eval(`(()=>{V={appId:${JSON.stringify(S.appId)},sec:'forms',id:${JSON.stringify(forms.small.id)},sel:form(app(),${JSON.stringify(forms.small.id)}).fields[1].id};render();setProp('name','Begins')})()`);
  assert.equal(await P.eval(`app().reports.find(r=>r.id===${JSON.stringify(reps.small.calendar)}).dateField`), 'Begins');
});

test('#35 no script errors', { skip }, () => { assert.deepEqual(P.errors, []); });
