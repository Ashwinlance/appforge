// Feature #49 – in-app notifications, Web Push (decrypted here to prove it is correct) and SMS, against local mocks.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const crypto = require('node:crypto');
const ece = require('http_ece');
const { startServer, seed, uid, pw, wait } = require('./helpers');

const pushes = [], sms = []; let pushStatus = 201;
const mock = http.createServer((req, res) => {
  const c = []; req.on('data', (d) => c.push(d)); req.on('end', () => {
    const body = Buffer.concat(c);
    if (req.url.startsWith('/push/')) { pushes.push({ url: req.url, headers: req.headers, body }); res.writeHead(pushStatus); return res.end(); }
    if (req.url.includes('/Messages.json')) { sms.push({ url: req.url, auth: req.headers.authorization, form: Object.fromEntries(new URLSearchParams(body.toString())) }); res.writeHead(201, { 'Content-Type': 'application/json' }); return res.end('{"sid":"SM1"}'); }
    res.writeHead(404); res.end();
  });
});
let srv, plain, S, outsider, base, plainSeed;
before(async () => {
  await new Promise((r) => mock.listen(0, '127.0.0.1', r)); base = `http://127.0.0.1:${mock.address().port}`;
  srv = await startServer({ ALLOW_PRIVATE_WEBHOOKS: 'true', PUSH_ALLOW_ANY_HOST: 'true', SMS_API_BASE: base, TWILIO_ACCOUNT_SID: 'AC_test', TWILIO_AUTH_TOKEN: 'tok_test', SMS_FROM: '+15550001111', SMS_PER_HOUR: '3' });
  S = await seed(srv);
  plain = await startServer();
  // someone with no access to the app
  const P = pw(); await S.admin('POST', '/api/users', { name: 'Olive', email: 'olive@t.local', password: P, role: 'user', apps: [] });
  outsider = srv.client(); await outsider('POST', '/api/login', { email: 'olive@t.local', password: P });
  const def = (await S.admin('GET', `/api/apps/${S.appId}`)).body; delete def.records; delete def.large;
  def.forms.find((f) => f.id === S.ord.id).fields.push({ id: uid(), type: 'phone', label: 'Phone', name: 'Phone' });
  def.workflows = [{ id: uid(), name: 'Tell the team', formId: S.ord.id, event: 'create', cond: null, actions: [
    { type: 'notify', to: '@creator, role:developer, role:user', title: 'New order of {{Qty}}', message: 'Status {{Status}}' },
    { type: 'sms', to: '$Phone', message: 'Thanks! Order of {{Qty}} received.' }] }];
  def.approvals = [{ id: uid(), name: 'Big orders', formId: S.ord.id, cond: { field: 'Qty', op: '>', value: '100' }, levels: [[S.devU.id]], onApprove: [], onReject: [] }];
  assert.equal((await S.admin('POST', `/api/apps/${S.appId}/sync`, { definition: def })).status, 200);
});
after(async () => { mock.close(); await srv.stop(); await plain.stop(); });
const inbox = async (c) => (await c('GET', '/api/notifications')).body;
// generous wait: under a full parallel test run the after-save actions can take seconds
async function until(fn, ms = 15000) { const t = Date.now(); let v; while (Date.now() - t < ms) { v = await fn(); if (v) return v; await wait(100); } return v; }

let order;
test('#49 a workflow notifies people in the app – only those who can open the app', async () => {
  order = (await S.user('POST', `/api/apps/${S.appId}/forms/Orders/records`, { data: { Qty: 3, Phone: '+91 98765 43210' } })).body;
  const dev = await until(async () => { const n = await inbox(S.dev); return n.unread ? n : null; });
  assert.equal(dev.unread, 1);
  assert.equal(dev.items[0].title, 'New order of 3'); assert.equal(dev.items[0].body, 'Status New'); assert.equal(dev.items[0].app, 'Shop');
  assert.deepEqual(dev.items[0].link, { appId: S.appId, formId: S.ord.id, recordId: order.id });
  assert.equal((await inbox(S.user)).unread, 1, 'the creator');
  assert.equal((await inbox(outsider)).unread, 0, 'role:user matched Olive, but she has no access to the app');
  assert.equal((await inbox(S.admin)).unread, 0);
  await S.dev('POST', '/api/notifications/read', { ids: [dev.items[0].id] });
  assert.equal((await inbox(S.dev)).unread, 0);
  assert.equal((await outsider('POST', '/api/notifications/read', { ids: [dev.items[0].id] })).status, 200);
  assert.equal((await inbox(S.dev)).items[0].read, true, 'nobody else can touch my notifications');
});

test('#49 approvals notify the approver, then the requester', async () => {
  const big = (await S.user('POST', `/api/apps/${S.appId}/forms/Orders/records`, { data: { Qty: 500 } })).body;
  const d = await until(async () => (await inbox(S.dev)).items.find((n) => n.title === 'Approval needed: Big orders'));
  assert.ok(d); assert.deepEqual(d.link, { page: 'inbox' });
  const req = (await S.dev('GET', '/api/approvals')).body.pending.find((x) => x.record.id === big.id);
  await S.dev('POST', `/api/approvals/${req.id}/decide`, { decision: 'approve', comment: 'ok' });
  const u = await until(async () => (await inbox(S.user)).items.find((n) => n.title === 'Big orders: approved'));
  assert.match(u.body, /was approved by Dev\. “ok”/);
});

test('#49 Web Push: encrypted for the device, signed with VAPID, decryptable only with its keys', async () => {
  const key = (await S.dev('GET', '/api/notifications/push-key')).body.publicKey;
  assert.match(key, /^[\w-]{87}$/);
  // a "browser": its own key pair and auth secret
  const ecdh = crypto.createECDH('prime256v1'); ecdh.generateKeys();
  const auth = crypto.randomBytes(16);
  const sub = { endpoint: `${base}/push/dev-device-1`, keys: { p256dh: ecdh.getPublicKey().toString('base64url'), auth: auth.toString('base64url') } };
  assert.equal((await S.dev('POST', '/api/notifications/push-subscriptions', sub)).status, 201);
  pushes.length = 0;
  await S.user('POST', `/api/apps/${S.appId}/forms/Orders/records`, { data: { Qty: 7 } });
  const p = await until(async () => pushes.find((x) => x.url === '/push/dev-device-1'));
  assert.ok(p, 'pushed to the device');
  assert.equal(p.headers['content-encoding'], 'aes128gcm');
  assert.match(p.headers.authorization, new RegExp(`^vapid t=[\\w-]+\\.[\\w-]+\\.[\\w-]+, k=${key}$`));
  const jwt = JSON.parse(Buffer.from(p.headers.authorization.split(' ')[1].slice(2).split('.')[1], 'base64url'));
  assert.equal(jwt.aud, base); assert.ok(jwt.exp > Date.now() / 1000);
  assert.ok(!p.body.toString('latin1').includes('New order'), 'the payload is encrypted');
  const msg = JSON.parse(ece.decrypt(p.body, { version: 'aes128gcm', privateKey: ecdh, authSecret: auth.toString('base64url') }).toString());
  assert.equal(msg.title, 'New order of 7'); assert.match(msg.url, new RegExp(`\\?app=${S.appId}&form=${S.ord.id}&record=`));
  // a device that unsubscribed (410) is forgotten
  pushStatus = 410; pushes.length = 0;
  assert.equal((await S.dev('POST', '/api/notifications/test-push')).body.sent, 0);
  pushStatus = 201;
  assert.equal((await inbox(S.dev)).push, false, 'subscription removed');
});

test('#49 push addresses must belong to a known push service (no SSRF via subscriptions)', async () => {
  const s = plainSeed = await seed(plain);
  const keys = { p256dh: crypto.createECDH('prime256v1').generateKeys().toString('base64url'), auth: crypto.randomBytes(16).toString('base64url') };
  for (const endpoint of ['http://127.0.0.1:9/push', 'https://10.0.0.5/push', 'https://evil.example/push', 'file:///etc/passwd'])
    assert.equal((await s.user('POST', '/api/notifications/push-subscriptions', { endpoint, keys })).status, 400, endpoint);
  assert.equal((await s.user('POST', '/api/notifications/push-subscriptions', { endpoint: 'https://fcm.googleapis.com/fcm/send/abc123', keys })).status, 201);
  const sw = await fetch(plain.base + '/sw.js');
  assert.equal(sw.headers.get('service-worker-allowed'), '/'); assert.match(await sw.text(), /showNotification/);
});

test('#49 SMS through Twilio’s API (mocked), logged when not set up, and rate-limited', async () => {
  const first = await until(async () => sms[0]);
  assert.ok(first, 'the first order’s SMS went out');
  assert.match(first.url, /\/2010-04-01\/Accounts\/AC_test\/Messages\.json$/);
  assert.equal(first.auth, 'Basic ' + Buffer.from('AC_test:tok_test').toString('base64'));
  assert.deepEqual(first.form, { To: '+919876543210', From: '+15550001111', Body: 'Thanks! Order of 3 received.' });
  // without a phone the action reports the problem
  const runs = (await S.admin('GET', `/api/apps/${S.appId}/workflow-runs?limit=50`)).body;
  assert.ok(runs.some((r) => !r.ok && /no valid phone number/.test(r.detail)));
  assert.ok(runs.some((r) => r.ok && /SMS sent to 1 number/.test(r.detail)));
  // 3 an hour: of three more sent at the same moment, two go out and one is refused (the limit holds under concurrency)
  await Promise.all([0, 1, 2].map(() => S.user('POST', `/api/apps/${S.appId}/forms/Orders/records`, { data: { Qty: 1, Phone: '+919000000001' } })));
  const limited = await until(async () => (await S.admin('GET', `/api/apps/${S.appId}/workflow-runs?limit=50`)).body.find((r) => /limit of 3 SMS an hour/.test(r.detail)));
  assert.ok(limited);
  await wait(300);
  assert.equal(sms.length, 3, 'never more than 3 sent in the hour');
  // a server without Twilio settings only logs
  const s = plainSeed;
  const def = (await s.admin('GET', `/api/apps/${s.appId}`)).body; delete def.records; delete def.large;
  def.workflows = [{ id: uid(), name: 'Text', formId: s.ord.id, event: 'create', cond: null, actions: [{ type: 'sms', to: '+919876543210', message: 'hi' }] }];
  await s.admin('POST', `/api/apps/${s.appId}/sync`, { definition: def });
  await s.user('POST', `/api/apps/${s.appId}/forms/Orders/records`, { data: { Qty: 1 } });
  const log = await until(async () => (await s.admin('GET', '/api/admin/sms')).body[0]);
  if (!log) console.log('DIAG', JSON.stringify((await s.admin('GET', `/api/apps/${s.appId}/workflow-runs`)).body.slice(0, 3)), JSON.stringify((await s.admin('GET', '/api/admin/sms')).body));
  assert.equal(log.status, 'logged'); assert.match(log.error, /not set up/);
  assert.equal((await s.user('GET', '/api/admin/sms')).status, 403);
});
