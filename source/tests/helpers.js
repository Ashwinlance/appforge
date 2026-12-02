// Test helpers: start an isolated AppForge server (random port, temporary database and data folder)
// and make HTTP calls with a cookie jar. Nothing here touches the real appforge.db.
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');

const uid = () => crypto.randomBytes(5).toString('hex');
const pw = () => 'T' + crypto.randomUUID();
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

// A port the OS says is free right now (test files run in parallel, so random ports could clash).
const freePort = () => new Promise((resolve, reject) => { const t = require('node:net').createServer(); t.once('error', reject); t.listen(0, '127.0.0.1', () => { const p = t.address().port; t.close(() => resolve(p)); }); });
async function startServer(env = {}, tries = 3) {
  try { return await startOnce(env); }
  catch (e) { if (tries > 1 && /EADDRINUSE/.test(e.message)) return startServer(env, tries - 1); throw e; }
}
async function startOnce(env) {
  const port = await freePort();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'appforge-test-'));
  const proc = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    env: { ...process.env, PORT: String(port), HOST: '127.0.0.1', DB: path.join(dir, 'test.db'), DATA_DIR: path.join(dir, 'data'),
      SMTP_HOST: '', OLLAMA_HOST: 'http://127.0.0.1:9', ALLOW_PRIVATE_WEBHOOKS: '', APPFORGE_CONFIG: path.join(dir, 'none.json'),
      AUTO_LOGIN: 'false',   // tests exercise real sign-in; tests/autologin.test.js turns automatic sign-in on
      ...env,
      // passkeys need a host name, not an IP address: { APP_URL: 'localhost' } serves the app as http://localhost:<port>
      ...(env.APP_URL === 'localhost' ? { APP_URL: `http://localhost:${port}` } : {}) },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let errOut = '';
  proc.stderr.on('data', (d) => (errOut += d));
  await new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('server did not start: ' + errOut)), 15000);
    proc.stdout.on('data', (d) => { if (String(d).includes('running')) { clearTimeout(t); resolve(); } });
    proc.on('exit', (c) => { clearTimeout(t); reject(new Error(`server exited ${c}: ${errOut}`)); });
  });
  const base = env.APP_URL === 'localhost' ? `http://localhost:${port}` : `http://127.0.0.1:${port}`;
  return {
    base, dir, port, proc, stderr: () => errOut,
    client: () => client(base),
    async stop() { proc.kill(); await wait(400); fs.rmSync(dir, { recursive: true, force: true }); },
  };
}

function client(base) {
  let cookie = '', bearer = '';
  const c = async (method, p, body, headers = {}) => {
    const isRaw = body instanceof Buffer || typeof body === 'string';
    const r = await fetch(base + p, {
      method,
      headers: { ...(isRaw ? {} : { 'Content-Type': 'application/json' }), ...(cookie ? { cookie } : {}), ...(bearer ? { Authorization: 'Bearer ' + bearer } : {}), ...headers },
      body: body === undefined ? undefined : isRaw ? body : JSON.stringify(body),
      redirect: 'manual',
    });
    const sc = r.headers.get('set-cookie'); if (sc) cookie = sc.split(';')[0];
    const ct = r.headers.get('content-type') || '';
    const buf = Buffer.from(await r.arrayBuffer());
    let j = null;
    if (ct.includes('json')) { try { j = JSON.parse(buf.toString()); } catch { j = buf.toString(); } } else j = ct.startsWith('text') ? buf.toString() : buf;
    return { status: r.status, body: j, headers: r.headers };
  };
  c.setKey = (k) => { bearer = k; cookie = ''; };
  c.cookie = () => cookie;
  return c;
}

// An admin, a developer and a user with access to one simple app (Customers + Orders).
async function seed(srv) {
  const admin = srv.client(), dev = srv.client(), user = srv.client(), P = { admin: pw(), dev: pw(), user: pw() };
  await admin('POST', '/api/setup', { name: 'Admin', email: 'admin@t.local', password: P.admin });
  const appId = uid();
  const cust = { id: uid(), name: 'Customers', fields: [{ id: uid(), type: 'text', label: 'Name', name: 'Name', required: true }, { id: uid(), type: 'email', label: 'Email', name: 'Email' }] };
  const ord = { id: uid(), name: 'Orders', fields: [
    { id: uid(), type: 'lookup', label: 'Customer', name: 'Customer', lookupForm: cust.id },
    { id: uid(), type: 'number', label: 'Qty', name: 'Qty', required: true },
    { id: uid(), type: 'currency', label: 'Price', name: 'Price' },
    { id: uid(), type: 'formula', label: 'Total', name: 'Total', formula: 'Qty * Price' },
    { id: uid(), type: 'dropdown', label: 'Status', name: 'Status', options: ['New', 'Packed', 'Shipped'], default: 'New' },
    { id: uid(), type: 'date', label: 'Due', name: 'Due' }] };
  const asha = { id: uid(), formId: cust.id, createdAt: Date.now(), data: { Name: 'Asha', Email: 'asha@t.local' } };
  const def = { name: 'Shop', forms: [cust, ord], reports: [{ id: uid(), name: 'All Orders', formId: ord.id, type: 'table' }], workflows: [], pages: [], approvals: [], portal: null };
  const r = await admin('POST', `/api/apps/${appId}/sync`, { definition: def, upserts: [asha] });
  if (r.status !== 200) throw new Error('seed failed: ' + JSON.stringify(r.body));
  const devU = (await admin('POST', '/api/users', { name: 'Dev', email: 'dev@t.local', password: P.dev, role: 'developer' })).body;
  const userU = (await admin('POST', '/api/users', { name: 'Uma', email: 'user@t.local', password: P.user, role: 'user', apps: [appId] })).body;
  await dev('POST', '/api/login', { email: 'dev@t.local', password: P.dev });
  await user('POST', '/api/login', { email: 'user@t.local', password: P.user });
  return { admin, dev, user, P, appId, cust, ord, asha, def, devU, userU };
}

module.exports = { startServer, client, seed, uid, pw, wait };
