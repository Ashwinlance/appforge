// Feature #46 – record PDFs (default layout and templates), report PDFs, permissions, and PDFs attached to emails.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const net = require('node:net');
const { startServer, seed, uid, pw, wait } = require('./helpers');

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
// A tiny SMTP server that keeps every message it receives.
const mails = [];
function smtp() {
  return new Promise((ok) => {
    const s = net.createServer((c) => {
      let data = false, buf = '';
      c.write('220 test ESMTP\r\n');
      c.on('data', (d) => {
        buf += d.toString('latin1');
        if (data) { const end = buf.indexOf('\r\n.\r\n'); if (end < 0) return; mails.push(buf.slice(0, end)); buf = buf.slice(end + 5); data = false; c.write('250 OK\r\n'); }
        let i; while (!data && (i = buf.indexOf('\r\n')) >= 0) {
          const line = buf.slice(0, i); buf = buf.slice(i + 2);
          if (/^(EHLO|HELO)/i.test(line)) c.write('250 test\r\n');
          else if (/^DATA/i.test(line)) { data = true; c.write('354 go\r\n'); }
          else if (/^QUIT/i.test(line)) { c.write('221 bye\r\n'); c.end(); }
          else c.write('250 OK\r\n');
        }
      });
    });
    s.listen(0, '127.0.0.1', () => ok(s));
  });
}
const pages = (b) => (b.toString('latin1').match(/\/Type \/Page\b/g) || []).length;
// pictures, not counting the transparency masks PNGs with alpha get (each is a second image object)
const images = (b) => { const t = b.toString('latin1'); return (t.match(/\/Subtype \/Image/g) || []).length - (t.match(/\/SMask \d+ 0 R/g) || []).length; };

let srv, S, mail, docs, rec, tplId, vik;
before(async () => {
  mail = await smtp();
  srv = await startServer({ SMTP_HOST: '127.0.0.1', SMTP_PORT: String(mail.address().port) }); S = await seed(srv);
  docs = { id: uid(), name: 'Invoices', fields: [
    { id: uid(), type: 'text', label: 'Title', name: 'Title', required: true }, { id: uid(), type: 'currency', label: 'Amount', name: 'Amount' },
    { id: uid(), type: 'image', label: 'Logo', name: 'Logo' }, { id: uid(), type: 'signature', label: 'Signed', name: 'Signed' },
    { id: uid(), type: 'richtext', label: 'Notes', name: 'Notes' }, { id: uid(), type: 'address', label: 'Bill to', name: 'BillTo' },
    { id: uid(), type: 'subform', label: 'Items', name: 'Items', subFields: [{ id: uid(), type: 'text', label: 'Item', name: 'Item' }, { id: uid(), type: 'number', label: 'Qty', name: 'Qty' }, { id: uid(), type: 'currency', label: 'Rate', name: 'Rate' }] }] };
  tplId = uid();
  const def = (await S.admin('GET', `/api/apps/${S.appId}`)).body; delete def.records; delete def.large;
  def.forms.push(docs);
  def.templates = [{ id: tplId, name: 'Invoice', formId: docs.id, title: 'Invoice {{Title}}', pageSize: 'Letter',
    body: '<h2>Hello {{_app}}</h2><p>Amount due: <b>{{Amount}}</b>. Pay at <a href="https://pay.example/inv">our site</a>.</p><ul><li>Bill to {{BillTo}}</li></ul><p>{{Items}}</p><p>{{Signed}}</p><p>{{_all}}</p>' }];
  def.workflows = [{ id: uid(), name: 'Send invoice', formId: docs.id, event: 'create', cond: null, actions: [{ type: 'email', to: 'client@t.local', subject: 'Invoice {{Title}}', body: 'Attached.', attachPdf: tplId }] }];
  // a role that hides the logo
  const role = uid();
  def.permissions = { roles: [{ id: role, name: 'Clerk', forms: { [docs.id]: { view: 'all', create: true, edit: 'all', delete: 'none', hidden: ['Logo'] } } }] };
  assert.equal((await S.admin('POST', `/api/apps/${S.appId}/sync`, { definition: def })).status, 200);
  const P = pw(); const v = (await S.admin('POST', '/api/users', { name: 'Vik', email: 'vik@t.local', password: P, role: 'user', apps: [S.appId] })).body;
  await S.admin('PUT', `/api/apps/${S.appId}/members/${v.id}`, { roleId: role });
  vik = srv.client(); await vik('POST', '/api/login', { email: 'vik@t.local', password: P });
  const logo = (await S.admin('POST', `/api/apps/${S.appId}/files?name=logo.png`, PNG, { 'Content-Type': 'image/png' })).body;
  const r = await S.admin('POST', `/api/apps/${S.appId}/forms/Invoices/records`, { data: { Title: 'INV-1 Ünïcode ₹', Amount: 1234.5, Logo: logo, Signed: 'data:image/png;base64,' + PNG.toString('base64'),
    Notes: '<p>Thanks <b>a lot</b></p>', BillTo: { street: '1 MG Road', city: 'Pune' }, Items: Array.from({ length: 60 }, (_, i) => ({ Item: 'Line ' + i, Qty: i + 1, Rate: 10 })) } });
  assert.equal(r.status, 201, JSON.stringify(r.body)); rec = r.body;
});
after(async () => { await srv.stop(); mail.close(); });
const pdfOf = (c, q = '') => c('GET', `/api/apps/${S.appId}/forms/Invoices/records/${rec.id}/pdf${q}`);

test('#46 default record PDF: a real PDF with images and a long subform over several pages', async () => {
  const r = await pdfOf(S.admin);
  assert.equal(r.status, 200); assert.equal(r.headers.get('content-type'), 'application/pdf');
  assert.match(r.headers.get('content-disposition'), /^inline; filename="Invoices INV-1/);
  const b = r.body; assert.equal(b.slice(0, 5).toString(), '%PDF-'); assert.ok(b.toString('latin1').trimEnd().endsWith('%%EOF'));
  assert.equal(images(b), 2, 'logo and signature embedded');
  assert.ok(pages(b) >= 2, '60 subform rows flow onto a second page');
  assert.match(b.toString('latin1'), /DejaVuSans/, 'the Unicode font is embedded');
  assert.match(b.toString('latin1'), /\/MediaBox \[0 0 595\.28 841\.89\]/, 'A4');
  assert.match((await pdfOf(S.admin, '?download=1')).headers.get('content-disposition'), /^attachment/);
});

test('#46 record templates: page size, links and placeholders', async () => {
  const r = await pdfOf(S.admin, `?template=${tplId}`);
  assert.equal(r.status, 200);
  const b = r.body.toString('latin1');
  assert.match(b, /\/MediaBox \[0 0 612 792\]/, 'Letter size from the template');
  assert.match(b, /\/URI \(https:\/\/pay\.example\/inv\)/, 'links in the template stay clickable');
  assert.match(r.headers.get('content-disposition'), /filename="Invoice INV-1/);
  assert.equal((await pdfOf(S.admin, '?template=nope')).status, 404);
});

test('#46 PDFs respect permissions: hidden fields left out, other people’s apps refused', async () => {
  const mine = await pdfOf(vik);
  assert.equal(mine.status, 200);
  assert.equal(images(mine.body), 1, 'the hidden logo is not in the PDF');
  const P = pw(); await S.admin('POST', '/api/users', { name: 'Out', email: 'out@t.local', password: P, role: 'user', apps: [] });
  const out = srv.client(); await out('POST', '/api/login', { email: 'out@t.local', password: P });
  assert.equal((await pdfOf(out)).status, 403);
  assert.equal((await srv.client()('GET', `/api/apps/${S.appId}/forms/Invoices/records/${rec.id}/pdf`)).status, 401);
  assert.equal((await S.admin('GET', `/api/apps/${S.appId}/forms/Invoices/records/nope/pdf`)).status, 404);
});

test('#46 report PDF: a table of the matching records, landscape when wide', async () => {
  for (let i = 0; i < 5; i++) await S.admin('POST', `/api/apps/${S.appId}/forms/Orders/records`, { data: { Qty: i + 1, Price: 10, Status: i % 2 ? 'Packed' : 'New' } });
  const r = await S.admin('POST', `/api/apps/${S.appId}/forms/${S.ord.id}/pdf-table`, { title: 'Packed orders', filters: { match: 'all', rules: [{ field: 'Status', op: 'in', value: ['Packed'] }] } });
  assert.equal(r.status, 200); assert.equal(r.headers.get('content-type'), 'application/pdf');
  assert.match(r.headers.get('content-disposition'), /filename="Packed orders\.pdf"/);
  assert.match(r.body.toString('latin1'), /\/MediaBox \[0 0 841\.89 595\.28\]/, 'six columns → landscape');
  const narrow = await S.admin('POST', `/api/apps/${S.appId}/forms/${S.ord.id}/pdf-table`, { title: 'Two columns', columns: ['Qty', 'Status'] });
  assert.match(narrow.body.toString('latin1'), /\/MediaBox \[0 0 595\.28 841\.89\]/);
});

test('#46 a workflow email carries the record PDF as an attachment', async () => {
  let m; for (let i = 0; i < 60 && !m; i++) { await wait(200); m = mails.find((x) => /^To: client@t.local/m.test(x)); }   // the subject itself is MIME-encoded (it has Ü and ₹)
  if (!m) { const log = (await S.admin('GET', '/api/email')).body.log; const runs = (await S.admin('GET', `/api/apps/${S.appId}/workflow-runs`)).body; console.log('DIAG', JSON.stringify(log.slice(0, 3)), JSON.stringify(runs.slice(0, 3)), mails.length); }
  assert.ok(m, 'email received');
  assert.match(m, /Content-Type: application\/pdf/);
  assert.match(m, /filename="?Invoice INV-1/);
  assert.match(m, /\r\n\r\nJVBERi0/, 'the attachment is a PDF (base64 of %PDF-)');
});
