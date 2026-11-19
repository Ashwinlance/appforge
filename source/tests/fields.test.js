// Feature #34 – file, image, subform, rich text, signature and address fields (server side, incl. security).
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { startServer, seed, uid, pw, wait } = require('./helpers');
const Rich = require('../public/richtext.js');

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
let srv, S, other, otherApp, docs;
before(async () => {
  srv = await startServer({ UPLOAD_MAX_MB: '1', UPLOAD_KEEP_UNUSED_MS: '1500', UPLOAD_PURGE_INTERVAL_MS: '500' }); S = await seed(srv);
  docs = { id: uid(), name: 'Docs', fields: [
    { id: uid(), type: 'text', label: 'Title', name: 'Title' },
    { id: uid(), type: 'file', label: 'Attachment', name: 'Attachment' },
    { id: uid(), type: 'image', label: 'Photo', name: 'Photo' },
    { id: uid(), type: 'richtext', label: 'Notes', name: 'Notes' },
    { id: uid(), type: 'signature', label: 'Signed', name: 'Signed' },
    { id: uid(), type: 'address', label: 'Ship to', name: 'ShipTo' },
    { id: uid(), type: 'subform', label: 'Items', name: 'Items', subFields: [
      { id: uid(), type: 'text', label: 'Item', name: 'Item', required: true },
      { id: uid(), type: 'number', label: 'Qty', name: 'Qty' },
      { id: uid(), type: 'currency', label: 'Rate', name: 'Rate' },
      { id: uid(), type: 'formula', label: 'Amount', name: 'Amount', formula: 'Qty * Rate' }] },
    { id: uid(), type: 'formula', label: 'Grand total', name: 'GrandTotal', formula: 'SUMOF(Items, "Amount")' },
    { id: uid(), type: 'formula', label: 'Lines', name: 'Lines', formula: 'COUNTOF(Items)' }] };
  const def = (await S.admin('GET', `/api/apps/${S.appId}`)).body; delete def.records; delete def.large;
  def.forms.push(docs);
  assert.equal((await S.admin('POST', `/api/apps/${S.appId}/sync`, { definition: def })).status, 200);
  // a second app the user has no access to, and a user without access to the first
  otherApp = uid();
  await S.admin('POST', `/api/apps/${otherApp}/sync`, { definition: { name: 'Other', forms: [{ ...docs, id: uid() }], reports: [], workflows: [], pages: [], approvals: [], portal: null } });
  const P = pw(); await S.admin('POST', '/api/users', { name: 'Out', email: 'out@t.local', password: P, role: 'user', apps: [otherApp] });
  other = srv.client(); await other('POST', '/api/login', { email: 'out@t.local', password: P });
});
after(() => srv.stop());

const up = (c, body, name, type = 'application/octet-stream', appId = S.appId) => c('POST', `/api/apps/${appId}/files?name=${encodeURIComponent(name)}`, body, { 'Content-Type': type });
const save = (c, data) => c('POST', `/api/apps/${S.appId}/forms/Docs/records`, { data });

test('#34 uploads: type comes from the content, not the name or header; size and access limits', async () => {
  const img = await up(S.user, PNG, 'pic.png', 'image/png');
  assert.equal(img.status, 201); assert.equal(img.body.kind, 'image'); assert.equal(img.body.type, 'image/png'); assert.match(img.body.id, /^[0-9a-f]{32}$/);
  const fake = await up(S.user, Buffer.from('<html><script>alert(1)</script></html>'), 'x.png', 'image/png');
  assert.equal(fake.body.kind, 'file'); assert.equal(fake.body.type, 'text/plain', 'an HTML file claiming to be PNG is not an image');
  const big = await up(S.user, Buffer.alloc(1.5 * 1024 * 1024, 1), 'big.bin');
  assert.equal(big.status, 413);
  assert.equal((await up(S.user, Buffer.alloc(0), 'empty.txt')).status, 400);
  assert.equal((await up(srv.client(), PNG, 'a.png')).status, 401);
  assert.equal((await up(other, PNG, 'a.png')).status, 403, 'no upload into an app without access');
  const evil = await up(S.user, Buffer.from('hello'), '../../server.js');
  assert.equal(evil.body.name, '.._.._server.js'.replace(/^\.+/, '') || evil.body.name);
  assert.ok(!evil.body.name.includes('/') && !evil.body.name.includes('\\'));
  const files = fs.readdirSync(path.join(srv.dir, 'data', 'uploads'));
  assert.ok(files.every((f) => /^[0-9a-f]{32}$/.test(f)), 'files are stored only under random ids: ' + files.join(','));
});

test('#34 downloads: images inline, everything else as an attachment, sandboxed, only for people with access', async () => {
  const img = (await up(S.user, PNG, 'pic.png', 'image/png')).body;
  const html = (await up(S.user, Buffer.from('<h1>hi</h1><script>alert(1)</script>'), 'page.html', 'text/html')).body;
  await save(S.user, { Title: 'a', Photo: img, Attachment: html });
  let r = await S.user('GET', `/api/files/${img.id}`);
  assert.equal(r.status, 200); assert.equal(r.headers.get('content-type'), 'image/png'); assert.match(r.headers.get('content-disposition'), /^inline/);
  assert.ok(Buffer.compare(r.body, PNG) === 0);
  r = await S.user('GET', `/api/files/${html.id}`);
  assert.equal(r.headers.get('content-type'), 'application/octet-stream');
  assert.match(r.headers.get('content-disposition'), /^attachment; filename="page.html"/);
  assert.match(r.headers.get('content-security-policy'), /sandbox/);
  assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
  assert.equal((await other('GET', `/api/files/${img.id}`)).status, 404, 'no access to the app → not found');
  assert.equal((await srv.client()('GET', `/api/files/${img.id}`)).status, 401);
  assert.equal((await S.user('GET', '/api/files/../../server.js')).status, 404);
});

test('#34 a file can only be put in a record by its uploader, in the same app, with the right kind', async () => {
  const mine = (await up(S.user, PNG, 'me.png', 'image/png')).body;
  assert.equal((await save(S.dev, { Photo: mine })).status, 400, 'someone else can’t use my unsaved upload');
  const pdf = (await up(S.user, Buffer.from('%PDF-1.4\n...'), 'doc.pdf')).body;
  assert.equal(pdf.type, 'application/pdf');
  const r = await save(S.user, { Photo: pdf }); assert.equal(r.status, 400); assert.match(r.body.error, /PNG, JPEG/);
  const ok = await save(S.user, { Title: 'x', Photo: { ...mine, name: 'renamed-by-client.exe', size: 1 } });
  assert.equal(ok.status, 201);
  assert.deepEqual(ok.body.data.Photo, { id: mine.id, name: 'me.png', size: PNG.length, type: 'image/png' }, 'stored details come from the server');
  // once it is in a record, copying the record (same file) is fine for anyone who can add records
  assert.equal((await save(S.dev, { Photo: ok.body.data.Photo })).status, 201);
  // but not into another app
  const theirs = (await up(S.admin, PNG, 'o.png', 'image/png', otherApp)).body;
  const x = await save(S.admin, { Photo: theirs }); assert.equal(x.status, 400); assert.match(x.body.error, /another app/);
  assert.equal((await save(S.user, { Photo: { id: 'f'.repeat(32) } })).status, 400);
});

test('#34 unused uploads are removed after the keep time', async () => {
  const tmp = (await up(S.user, Buffer.from('temp'), 't.txt')).body;
  const kept = (await up(S.user, PNG, 'k.png', 'image/png')).body; await save(S.user, { Photo: kept });
  await wait(3000);
  assert.equal((await S.user('GET', `/api/files/${tmp.id}`)).status, 404);
  assert.ok(!fs.existsSync(path.join(srv.dir, 'data', 'uploads', tmp.id)));
  assert.equal((await S.user('GET', `/api/files/${kept.id}`)).status, 200, 'files in records stay');
});

test('#34 rich text keeps formatting and removes anything that could run code', () => {
  const cases = [
    '<script>alert(1)</script>', '<img src=x onerror=alert(1)>', '<a href="javascript:alert(1)">x</a>', '<a href="jav&#x61;script:alert(1)">x</a>',
    '<a href=" javascript:alert(1)">x</a>', '<svg onload=alert(1)>', '<scr<script>ipt>alert(1)</script>', '<p onclick="alert(1)">x</p>',
    '<iframe src="https://evil"></iframe>', '<style>body{display:none}</style>', '<a href="data:text/html,<script>alert(1)</script>">x</a>',
    '<b title="x" style="background:url(javascript:alert(1))">b</b>', '"><script>alert(1)</script>', '<math><mi xlink:href="javascript:alert(1)">x</mi></math>',
    '<!--<script>-->alert(1)', '<a href="https://ok.example" onmouseover="alert(1)">ok</a>',
  ];
  for (const c of cases) {
    const out = Rich.sanitize(c);
    assert.ok(!/<script|onerror|onload|onclick|onmouseover|javascript:|<img|<svg|<iframe|<style|data:text|style=|<math/i.test(out), `${c} → ${out}`);
  }
  assert.equal(Rich.sanitize('<p>Hi <b>there</b> <a href="https://ok.example">link</a></p><ul><li>one</li></ul>'),
    '<p>Hi <b>there</b> <a href="https://ok.example" target="_blank" rel="noopener noreferrer">link</a></p><ul><li>one</li></ul>');
  assert.equal(Rich.sanitize('<p>unclosed <b>bold'), '<p>unclosed <b>bold</b></p>', 'always well-formed');
  assert.equal(Rich.sanitize('5 < 6 & 7 > 3'), '5 &lt; 6 &amp; 7 &gt; 3');
  assert.equal(Rich.toText('<p>Line <b>one</b></p><p>two &amp; three</p>'), 'Line one\ntwo & three');
});

test('#34 rich text, signature and address are cleaned when saved', async () => {
  const sig = 'data:image/png;base64,' + PNG.toString('base64');
  const r = await save(S.user, { Title: 'r', Notes: '<p onclick="x()">Hello <script>alert(1)</script><i>world</i></p>', Signed: sig, ShipTo: { street: ' 1 Main St ', city: 'Pune', evil: '<x>', postal: '' } });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal(r.body.data.Notes, '<p>Hello <i>world</i></p>');
  assert.equal(r.body.data.Signed, sig);
  assert.deepEqual(r.body.data.ShipTo, { street: '1 Main St', city: 'Pune' });
  assert.equal((await save(S.user, { Signed: 'data:image/svg+xml;base64,PHN2Zy8+' })).status, 400);
  assert.equal((await save(S.user, { Signed: 'data:image/png;base64,' + Buffer.from('not a png').toString('base64') })).status, 400);
  assert.equal((await save(S.user, { Title: 'e', Notes: '<p> </p>', ShipTo: {} })).body.data.Notes, '');
});

test('#34 subforms: rows are validated, row formulas and SUMOF/COUNTOF computed', async () => {
  const r = await save(S.user, { Title: 'inv', Items: [{ Item: 'Pen', Qty: 2, Rate: 10, Amount: 999, hack: 1 }, { Item: 'Book', Qty: '3', Rate: 50 }] });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  const items = r.body.data.Items;
  assert.equal(items.length, 2); assert.equal(items[0].Amount, 20, 'row formula computed on the server'); assert.equal(items[1].Qty, 3);
  assert.ok(!('hack' in items[0])); assert.match(items[0]._id, /^[\w-]+$/);
  assert.equal(r.body.data.GrandTotal, 170); assert.equal(r.body.data.Lines, 2);
  let bad = await save(S.user, { Items: [{ Item: 'Pen', Qty: 'lots' }] });
  assert.equal(bad.status, 400); assert.match(bad.body.error, /row 1: Qty must be a number/);
  bad = await save(S.user, { Items: [{ Item: 'ok' }, { Qty: 1 }] });
  assert.match(bad.body.error, /row 2: Item is mandatory/);
  assert.equal((await save(S.user, { Items: Array.from({ length: 501 }, () => ({ Item: 'x' })) })).status, 400);
  assert.equal((await save(S.user, { Items: 'nope' })).status, 400);
  // editing keeps row ids
  const e = await S.user('PATCH', `/api/apps/${S.appId}/forms/Docs/records/${r.body.id}`, { data: { Items: [{ ...items[0], Qty: 5 }] } });
  assert.equal(e.body.data.Items[0]._id, items[0]._id); assert.equal(e.body.data.GrandTotal, 50);
});
