// Feature #45 – large data: 100,000 records, queried on the server (filter, search, sort, page, totals, groups).
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startServer, seed, uid } = require('./helpers');

const N = 100_000;
const STATUS = ['New', 'Packed', 'Shipped'];
const pad = (n) => String(n).padStart(2, '0');
// Deterministic data, so every expected answer can be computed here.
const gen = (i, asha, ravi) => ({ Customer: i % 2 ? asha : ravi, Qty: (i % 10) + 1, Price: (i % 100) + 0.5, Status: STATUS[i % 3], Due: `2026-${pad(1 + (i % 12))}-${pad(1 + (i % 28))}` });
let srv, S, ravi, rows = [], timings = {};
const again = {};   // name → how to repeat that query (a slow measurement is taken again, see below)

before(async () => {
  srv = await startServer({ LARGE_FORM_THRESHOLD: '1000' }); S = await seed(srv);
  const r = await S.admin('POST', `/api/apps/${S.appId}/forms/Customers/records`, { data: { Name: 'Ravi', Email: 'ravi@t.local' } });
  ravi = r.body.id;
  const t = Date.now();
  for (let i = 0; i < N; i += 5000) {
    const chunk = Array.from({ length: 5000 }, (_, j) => gen(i + j, S.asha.id, ravi));
    rows.push(...chunk);
    const b = await S.admin('POST', `/api/apps/${S.appId}/forms/Orders/records/bulk`, { records: chunk });
    assert.equal(b.status, 200, JSON.stringify(b.body)); assert.equal(b.body.created, 5000, JSON.stringify(b.body.errors?.slice(0, 3)));
  }
  timings.insert100k = Date.now() - t;
}, { timeout: 600000 });
after(() => srv.stop());

const Q = (body, c = S.admin) => c('POST', `/api/apps/${S.appId}/forms/Orders/query`, body);
async function timed(name, body, c) { again[name] = () => Q(body, c); const t = Date.now(); const r = await Q(body, c); timings[name] = Date.now() - t; assert.equal(r.status, 200, JSON.stringify(r.body)); return r.body; }
const count = (pred) => rows.filter(pred).length;
const sum = (list, k) => list.reduce((t, x) => t + x[k], 0);

test('#45 100,000 records: the app loads without them, small forms still load fully', async () => {
  const t = Date.now();
  const r = await S.admin('GET', `/api/apps/${S.appId}`);
  timings.appLoad = Date.now() - t;
  assert.equal(r.status, 200);
  assert.equal(r.body.large[S.ord.id], true);
  assert.equal(r.body.records[S.ord.id].length, 0);
  assert.equal(r.body.records[S.cust.id].length, 2, 'small forms are unchanged');
  assert.ok(JSON.stringify(r.body).length < 50_000, 'app payload stays small');
  assert.ok(timings.appLoad < 2000, `app load took ${timings.appLoad} ms`);
});

test('#45 paging and sorting on the server', async () => {
  const first = await timed('page1', { limit: 50 });
  assert.equal(first.total, N); assert.equal(first.records.length, 50);
  assert.deepEqual(first.records.map((r) => r.data.Qty).slice(0, 3), [1, 2, 3]);
  const last = await timed('lastPage', { limit: 50, offset: N - 10 });
  assert.equal(last.records.length, 10);
  assert.equal(last.records[9].data.Qty, gen(N - 1).Qty);
  const desc = await timed('sortQtyDesc', { limit: 5, sort: { field: 'Qty', dir: -1 } });
  assert.ok(desc.records.every((r) => r.data.Qty === 10));
  const byDue = await timed('sortDue', { limit: 3, sort: { field: 'Due', dir: 1 } });
  assert.equal(byDue.records[0].data.Due, '2026-01-01');
  assert.equal(first.titles[S.cust.id][S.asha.id] ?? first.titles[S.cust.id][ravi], first.titles[S.cust.id][S.asha.id] ? 'Asha' : 'Ravi', 'lookup titles come with the page');
});

test('#45 filters give exactly the same answers as the browser would', async () => {
  const cases = [
    ['choice', { match: 'all', rules: [{ field: 'Status', op: 'in', value: ['Packed'] }] }, (x) => x.Status === 'Packed'],
    ['not in', { match: 'all', rules: [{ field: 'Status', op: 'not in', value: ['Packed', 'New'] }] }, (x) => x.Status === 'Shipped'],
    ['number', { match: 'all', rules: [{ field: 'Qty', op: '>', value: 7 }] }, (x) => x.Qty > 7],
    ['between', { match: 'all', rules: [{ field: 'Price', op: 'between', value: 10, value2: 20 }] }, (x) => x.Price >= 10 && x.Price <= 20],
    ['date range', { match: 'all', rules: [{ field: 'Due', op: 'range', value: '2026-03-01', value2: '2026-04-01' }] }, (x) => x.Due >= '2026-03-01' && x.Due < '2026-04-01'],
    ['lookup', { match: 'all', rules: [{ field: 'Customer', op: 'in', value: [S.asha.id] }] }, (x) => x.Customer === S.asha.id],
    ['any of', { match: 'any', rules: [{ field: 'Qty', op: '=', value: 1 }, { field: 'Status', op: 'in', value: ['Shipped'] }] }, (x) => x.Qty === 1 || x.Status === 'Shipped'],
    ['all of', { match: 'all', rules: [{ field: 'Qty', op: '<=', value: 2 }, { field: 'Status', op: 'in', value: ['New'] }, { field: 'Due', op: 'range', value: null, value2: '2026-02-01' }] }, (x) => x.Qty <= 2 && x.Status === 'New' && x.Due < '2026-02-01'],
    ['empty', { match: 'all', rules: [{ field: 'Price', op: 'empty' }] }, () => false],
  ];
  for (const [name, filters, pred] of cases) {
    const r = await timed('filter ' + name, { filters, limit: 0 });
    assert.equal(r.total, count(pred), name);
  }
  // search matches values and the linked customer's name
  const s = await timed('search lookup title', { search: 'ravi', limit: 1 });
  assert.equal(s.total, count((x) => x.Customer === ravi));
  const s2 = await timed('search value', { search: '2026-12-28', limit: 0 });
  assert.equal(s2.total, count((x) => x.Due === '2026-12-28'));
});

test('#45 totals, summaries and groups (charts, KPIs, kanban) are computed by the database', async () => {
  const filters = { match: 'all', rules: [{ field: 'Status', op: 'in', value: ['Packed'] }] };
  const t = await timed('totals', { filters, totals: ['Qty', 'Price'], limit: 0 });
  const packed = rows.filter((x) => x.Status === 'Packed');
  assert.equal(t.totals.Qty, sum(packed, 'Qty'));
  assert.ok(Math.abs(t.totals.Price - sum(packed, 'Price')) < 1e-6);
  const avg = await timed('aggregate avg', { aggregate: { agg: 'avg', aggField: 'Qty' }, limit: 0 });
  assert.ok(Math.abs(avg.value - sum(rows, 'Qty') / N) < 1e-9);
  const g = await timed('group status', { group: { field: 'Status', agg: 'sum', aggField: 'Qty' }, limit: 0 });
  for (const st of STATUS) {
    const gr = g.groups.find((x) => x.key === st);
    assert.equal(gr.count, count((x) => x.Status === st)); assert.equal(gr.value, sum(rows.filter((x) => x.Status === st), 'Qty'));
  }
  const m = await timed('group month', { group: { field: 'Due', unit: 'month' }, limit: 0 });
  assert.equal(m.groups.length, 12); assert.equal(m.groups.find((x) => x.key === '2026-05').count, count((x) => x.Due.startsWith('2026-05')));
  const w = await timed('group week', { group: { field: 'Due', unit: 'week' }, limit: 0 });
  assert.ok(w.groups.every((x) => /^\d{4}-\d{2}-\d{2}$/.test(x.key) && new Date(x.key + 'T12:00').getDay() === 1), 'weeks start on Monday');
  assert.equal(w.groups.reduce((t, x) => t + x.count, 0), N);
  const k = await timed('kanban', { group: { field: 'Status', perGroup: 20 }, limit: 0 });
  assert.ok(k.groups.every((x) => x.records.length === 20 && x.records.every((r) => r.data.Status === x.key)));
});

test('#45 each query on 100,000 records answers in well under 2 seconds', async () => {
  // Other test files run in parallel, so one measurement can catch a busy moment: a query over 2 s is measured twice
  // more and its best time counts. A query that is really slow still fails.
  for (const [k, ms] of Object.entries(timings)) if (ms > 2000 && again[k]) for (let i = 0; i < 2; i++) { const t = Date.now(); await again[k](); timings[k] = Math.min(timings[k], Date.now() - t); }
  const slow = Object.entries(timings).filter(([k, ms]) => k !== 'insert100k' && ms > 2000);
  console.log('timings (ms):', JSON.stringify(timings));
  assert.deepEqual(slow, []);
});

test('#45 permissions apply inside the query: record rules, hidden fields', async () => {
  const def = (await S.admin('GET', `/api/apps/${S.appId}`)).body; delete def.records; delete def.large;
  const role = uid();
  def.permissions = { roles: [{ id: role, name: 'Packers', forms: {
    [S.ord.id]: { view: 'rule', rule: { match: 'all', rules: [{ field: 'Status', op: '=', value: 'packed' }] }, create: false, edit: 'none', delete: 'none', hidden: ['Price', 'Total'] },
    [S.cust.id]: { view: 'all' } } }] };
  assert.equal((await S.admin('POST', `/api/apps/${S.appId}/sync`, { definition: def })).status, 200);
  await S.admin('PUT', `/api/apps/${S.appId}/members/${S.userU.id}`, { roleId: role });
  const r = await Q({ limit: 5 }, S.user);
  assert.equal(r.body.total, count((x) => x.Status === 'Packed'));
  assert.ok(r.body.records.every((x) => x.data.Status === 'Packed' && !('Price' in x.data) && x.canEdit === false));
  assert.equal((await Q({ filters: { match: 'all', rules: [{ field: 'Price', op: '>', value: 50 }] } }, S.user)).status, 403, 'no filtering on hidden fields');
  assert.equal((await Q({ totals: ['Price'] }, S.user)).body.totals.Price, undefined, 'no totals of hidden fields');
  assert.equal((await Q({ group: { field: 'Status', agg: 'sum', aggField: 'Price' } }, S.user)).status, 403);
  assert.equal((await Q({ search: '0.5' }, S.user)).body.total, 0, 'hidden values are not searchable');
  assert.equal((await S.user('POST', `/api/apps/${S.appId}/forms/Orders/records/bulk`, { records: [{ Qty: 1 }] })).status, 403);
  delete def.permissions; def.permissions = null;
  assert.equal((await S.admin('POST', `/api/apps/${S.appId}/sync`, { definition: def })).status, 200);
});

test('#45 lookup search and titles for big forms', async () => {
  const r = await S.user('GET', `/api/apps/${S.appId}/forms/Customers/titles?q=as`);
  assert.deepEqual(r.body.items.map((x) => x.title), ['Asha']);
  const ids = await S.user('GET', `/api/apps/${S.appId}/forms/Customers/titles?ids=${S.asha.id},${ravi},nope`);
  assert.deepEqual(ids.body.items.map((x) => x.title).sort(), ['Asha', 'Ravi']);
});

test('#45 bulk import reports bad rows and resolves lookups by name', async () => {
  const b = await S.admin('POST', `/api/apps/${S.appId}/forms/Orders/records/bulk`, { lookupByTitle: true, records: [{ Qty: 2, Customer: 'Ravi' }, { Qty: 'many' }, { Price: 3 }, { Qty: 3, Customer: 'Nobody' }] });
  assert.equal(b.body.created, 2);
  assert.deepEqual(b.body.errors.map((e) => e.index), [1, 2]);
  const last = await Q({ limit: 2, offset: N });
  assert.equal(last.body.records[0].data.Customer, ravi);
  assert.equal(last.body.records[1].data.Customer ?? '', '');
});

test('#45 renaming a field moves its values on all 100,000 records (server-side)', async () => {
  const def = (await S.admin('GET', `/api/apps/${S.appId}`)).body; delete def.records; delete def.large;
  def.forms.find((f) => f.id === S.ord.id).fields.find((x) => x.name === 'Qty').name = 'Quantity';
  const f = def.forms.find((x) => x.id === S.ord.id); f.fields.find((x) => x.name === 'Total').formula = 'Quantity * Price';
  const t = Date.now();
  assert.equal((await S.admin('POST', `/api/apps/${S.appId}/sync`, { definition: def })).status, 200);
  timings.rename = Date.now() - t;
  const r = await Q({ totals: ['Quantity'], limit: 1 });
  assert.equal(r.body.totals.Quantity, sum(rows, 'Qty') + 2 + 3);
  assert.ok(!('Qty' in r.body.records[0].data));
  assert.equal((await S.admin('GET', `/api/apps/${S.appId}/records/${r.body.records[0].id}/history`)).body.length, 1, 'no 100,000 history entries for a rename');
  console.log('rename of 100k records:', timings.rename, 'ms; insert 100k via bulk API:', timings.insert100k, 'ms');
});

test('#45 clearing a big form is for builders only', async () => {
  assert.equal((await S.user('POST', `/api/apps/${S.appId}/forms/Orders/clear`)).status, 403);
  const r = await S.admin('POST', `/api/apps/${S.appId}/forms/Orders/clear`);
  assert.equal(r.body.deleted, N + 2);
  assert.equal((await Q({ limit: 0 })).body.total, 0);
});
