// Restarting on an existing database (found in the QA audit: the record-history triggers made the second start fail
// with "no such function: af_audit_on"). Data, sign-in and record history must all survive a restart.
const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { startServer, seed, client } = require('./helpers');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'appforge-restart-'));
const env = { DB: path.join(dir, 'app.db'), DATA_DIR: path.join(dir, 'data') };
after(() => fs.rmSync(dir, { recursive: true, force: true }));

test('the server starts again on its own database, with data, sign-in and record history intact', async () => {
  let srv = await startServer(env); const S = await seed(srv);
  const rec = (await S.user('POST', `/api/apps/${S.appId}/forms/Orders/records`, { data: { Qty: 2 } })).body;
  for (let i = 0; i < 2; i++) {   // two restarts
    srv.proc.kill(); await new Promise((r) => setTimeout(r, 600));
    srv = await startServer(env);
    const u = client(srv.base);
    assert.equal((await u('POST', '/api/login', { email: 'user@t.local', password: S.P.user })).status, 200);
    const got = await u('GET', `/api/apps/${S.appId}/forms/Orders/records/${rec.id}`);
    assert.equal(got.status, 200); assert.equal(got.body.data.Qty, 2 + i);
    assert.equal((await u('PATCH', `/api/apps/${S.appId}/forms/Orders/records/${rec.id}`, { data: { Qty: 3 + i } })).status, 200);
    const h = (await u('GET', `/api/apps/${S.appId}/records/${rec.id}/history`)).body;
    assert.equal(h[0].action, 'update'); assert.equal(h[0].by, 'Uma', 'history still knows who changed it');
    assert.deepEqual(h[0].changes.Qty, [2 + i, 3 + i]);
  }
  await srv.stop();
});
