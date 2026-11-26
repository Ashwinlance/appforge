// Concurrency and crash recovery (FINAL_COMPLETION_REPORT.md):
//  • 40 people working at once – creating, reading, querying and editing – get no errors, and every saved record is there
//  • the server is killed (no clean shutdown) in the middle of writes: it starts again, the database passes SQLite's
//    integrity check, and every record the server had confirmed (HTTP 201) is still there
const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { startServer, seed, client } = require('./helpers');

const dirs = [];
after(() => { for (const d of dirs) try { fs.rmSync(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 }); } catch { /* Windows may hold the file a moment longer */ } });
// every record of the Orders form (the list comes in pages of up to 1,000)
async function allOrders(c, appId) { const out = []; for (let off = 0; ; off += 1000) { const r = (await c('GET', `/api/apps/${appId}/forms/Orders/records?limit=1000&offset=${off}`)).body; out.push(...r.records); if (out.length >= r.total || !r.records.length) return out; } }
const pct = (a, p) => { const s = [...a].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.floor(p * s.length))]; };

test('40 people at once: no errors, nothing lost, fair response times', { timeout: 180000 }, async () => {
  const srv = await startServer(); const S = await seed(srv);
  // 40 sessions of the same user (the login lock-out is per account, so sign in once per session spaced out)
  const people = [];
  for (let i = 0; i < 40; i++) { const c = client(srv.base); assert.equal((await c('POST', '/api/login', { email: 'user@t.local', password: S.P.user })).status, 200); people.push(c); }
  const times = [], fails = [], created = [];
  const timed = async (fn) => { const t = Date.now(); const r = await fn(); times.push(Date.now() - t); if (r.status >= 500 || r.status === 0) fails.push(r.status); return r; };
  await Promise.all(people.map(async (c, i) => {
    for (let k = 0; k < 15; k++) {
      const r = await timed(() => c('POST', `/api/apps/${S.appId}/forms/Orders/records`, { data: { Qty: i * 100 + k } }));
      assert.equal(r.status, 201, JSON.stringify(r.body)); created.push(r.body.id);
      await timed(() => c('POST', `/api/apps/${S.appId}/forms/Orders/query`, { sort: { field: 'Qty', dir: -1 }, limit: 20 }));
      await timed(() => c('GET', `/api/apps/${S.appId}/forms/Orders/records/${r.body.id}`));
      await timed(() => c('PATCH', `/api/apps/${S.appId}/forms/Orders/records/${r.body.id}`, { data: { Status: 'Packed' } }));
    }
  }));
  assert.deepEqual(fails, [], 'no server errors');
  const all = await allOrders(S.admin, S.appId);
  assert.equal(all.length, 600); assert.equal(new Set(created).size, 600);
  assert.ok(all.every((r) => r.data.Status === 'Packed'), 'every edit kept');
  const p50 = pct(times, 0.5), p95 = pct(times, 0.95);
  console.log(`40 concurrent people, ${times.length} requests: p50 ${p50} ms, p95 ${p95} ms, max ${Math.max(...times)} ms`);
  assert.ok(p95 < 2000, `p95 ${p95} ms`);
  await srv.stop();
});

test('killed in the middle of writes: restarts, database intact, every confirmed record kept', { timeout: 180000 }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'appforge-crash-')); dirs.push(dir);
  const env = { DB: path.join(dir, 'app.db'), DATA_DIR: path.join(dir, 'data') };
  let srv = await startServer(env); const S = await seed(srv);
  const confirmed = [];
  // 10 writers keep adding records; the server is killed (SIGKILL – no shutdown code runs) while they are busy
  let stop = false;
  const writers = Array.from({ length: 10 }, async (_, w) => {
    for (let k = 0; !stop; k++) {
      try { const r = await S.user('POST', `/api/apps/${S.appId}/forms/Orders/records`, { data: { Qty: w * 1000 + k } }); if (r.status === 201) confirmed.push(r.body.id); }
      catch { break; }   // connection dropped: the server is gone
    }
  });
  await new Promise((r) => setTimeout(r, 1500));
  srv.proc.kill('SIGKILL'); stop = true;
  await Promise.allSettled(writers);
  assert.ok(confirmed.length > 20, `writes were happening (${confirmed.length} confirmed)`);
  // SQLite's own check, before the server opens the file again
  const db = new DatabaseSync(env.DB); assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok'); db.close();
  srv = await startServer(env);
  const c = client(srv.base); await c('POST', '/api/login', { email: 'admin@t.local', password: S.P.admin });
  const ids = new Set((await allOrders(c, S.appId)).map((r) => r.id));
  const lost = confirmed.filter((id) => !ids.has(id));
  console.log(`crash test: ${confirmed.length} confirmed before the kill, ${ids.size} in the database after restart, ${lost.length} lost`);
  assert.deepEqual(lost, [], 'no confirmed record lost');
  assert.equal((await c('GET', '/health')).status, 200);
  await srv.stop();
});
