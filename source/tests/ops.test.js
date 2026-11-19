// Features #42 (backup & restore), #43 (monitoring, health, logs) and the #44 security headers.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { startServer, seed, uid } = require('./helpers');

let srv, S;
before(async () => { srv = await startServer(); S = await seed(srv); });
after(async () => srv.stop());

test('#43 /health reports database, email and scheduler without signing in', async () => {
  const r = await srv.client()('GET', '/health');
  assert.equal(r.status, 200);
  assert.equal(r.body.checks.database, 'ok');
  assert.ok(['ok', 'degraded'].includes(r.body.status));
  assert.ok(r.body.version);
});

test('#43 system metrics are admin-only and include counts and request stats', async () => {
  assert.equal((await S.user('GET', '/api/admin/system')).status, 403);
  assert.equal((await srv.client()('GET', '/api/admin/system')).status, 401);
  const r = await S.admin('GET', '/api/admin/system');
  assert.equal(r.status, 200);
  assert.equal(r.body.counts.apps, 1);
  assert.ok(r.body.requests.total > 0);
  assert.ok(Array.isArray(r.body.warnings));
});

test('#43 server errors and events are written to the log file and visible to admins', async () => {
  const r = await S.admin('GET', '/api/admin/logs?limit=50');
  assert.equal(r.status, 200);
  assert.ok(r.body.some((e) => e.msg === 'server started'));
  const logDir = path.join(srv.dir, 'data', 'logs');
  const files = fs.readdirSync(logDir);
  assert.ok(files.some((f) => /^appforge-\d{4}-\d{2}-\d{2}\.log$/.test(f)));
  const line = fs.readFileSync(path.join(logDir, files[0]), 'utf8').trim().split('\n')[0];
  assert.doesNotThrow(() => JSON.parse(line));
});

test('#44 security headers are sent', async () => {
  const r = await srv.client()('GET', '/');
  assert.match(r.headers.get('content-security-policy'), /frame-ancestors 'none'/);
  assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(r.headers.get('x-frame-options'), 'DENY');
});

test('#44 static files cannot escape the public folder', async () => {
  for (const p of ['/static/../server.js', '/static/..%2fserver.js', '/static/%2e%2e/package.json'])
    assert.equal((await srv.client()('GET', p)).status, 404, p);
});

test('#42 backup → change data → restore brings the data back exactly', async () => {
  assert.equal((await S.user('POST', '/api/admin/backups', {})).status, 403);
  const made = await S.admin('POST', '/api/admin/backups', {});
  assert.equal(made.status, 201);
  assert.equal(made.body.tables.records, 1);
  // change things after the backup
  await S.admin('POST', `/api/apps/${S.appId}/forms/Orders/records`, { data: { Qty: 3, Price: 2 } });
  await S.admin('DELETE', `/api/apps/${S.appId}/forms/Customers/records/${S.asha.id}`);
  const tmpUser = await S.admin('POST', '/api/users', { name: 'Temp', email: 'temp@t.local', password: 'Tpass-12345', role: 'user' });
  assert.equal(tmpUser.status, 201);
  // restore
  const rr = await S.admin('POST', `/api/admin/backups/${made.body.name}/restore`, {});
  assert.equal(rr.status, 200, JSON.stringify(rr.body));
  assert.match(rr.body.safetyBackup, /^pre-restore-/);
  const app = (await S.admin('GET', `/api/apps/${S.appId}`)).body;
  assert.equal(app.records[S.cust.id].length, 1);
  assert.equal(app.records[S.ord.id].length, 0);
  const users = (await S.admin('GET', '/api/users')).body;
  assert.ok(!users.some((u) => u.email === 'temp@t.local'), 'user created after the backup is gone');
  assert.equal((await S.admin('GET', '/api/me')).status, 200, 'admin stays signed in');
  // the safety backup can undo the restore
  const undo = await S.admin('POST', `/api/admin/backups/${rr.body.safetyBackup}/restore`, {});
  assert.equal(undo.status, 200);
  const after2 = (await S.admin('GET', `/api/apps/${S.appId}`)).body;
  assert.equal(after2.records[S.ord.id].length, 1);
});

test('#42 a damaged backup is refused and nothing changes', async () => {
  const made = (await S.admin('POST', '/api/admin/backups', {})).body;
  const file = path.join(srv.dir, 'data', 'backups', made.name, 'appforge.db');
  fs.appendFileSync(file, Buffer.from('corruption'));
  const before = (await S.admin('GET', `/api/apps/${S.appId}`)).body;
  const r = await S.admin('POST', `/api/admin/backups/${made.name}/restore`, {});
  assert.equal(r.status, 409);
  const now = (await S.admin('GET', `/api/apps/${S.appId}`)).body;
  assert.deepEqual(Object.values(now.records).flat().length, Object.values(before.records).flat().length);
});

test('#42 backup names are validated (no path traversal)', async () => {
  for (const n of ['..', '..%2f..%2fetc', 'manual-1', `x${uid()}`])
    assert.ok([400, 404].includes((await S.admin('POST', `/api/admin/backups/${n}/restore`, {})).status), n);
  assert.equal((await S.admin('DELETE', '/api/admin/backups/..')).status, 404);
});

test('#42 backups are listed with sizes and table counts', async () => {
  const r = await S.admin('GET', '/api/admin/backups');
  assert.ok(r.body.backups.length >= 3);
  assert.ok(r.body.backups.every((b) => b.broken || (b.size > 0 && b.tables)));
});
