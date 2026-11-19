// Feature #32 – scripting.
// Workflow scripts run in QuickJS (a separate JavaScript engine compiled to WebAssembly) inside worker threads
// (lib/script-worker.js): they cannot see require, process, files, the network or the server's memory, each
// run has memory, stack and time limits, and a script that crashes the engine only takes down its worker,
// which is restarted. Two workers: one for "before save" scripts (answered synchronously, inside the save) and
// one for "after save" scripts (may call external services, so they must never hold up saves).
//
// Inside a script:
//   record                     – the record's fields (change them to update the record)
//   records('Form name')       – read-only copy of another form's records (max 10,000)
//   alert(text)                – show a message to the user
//   console.log(...)           – write to the test-run log
//   fn.myFunction(a, b)        – the app's reusable functions (Build → Functions)
//   http.get(url, {headers}) / http.post(url, body, {headers}) – after-save scripts only; returns {status, body}
// Endpoints (admins/developers):
//   POST /api/apps/:app/scripts/test  { code, mode: 'before'|'after', formId, recordId?, data?, functions? } – dry run
//   POST /api/apps/:app/scripts/check { code, functions? }                                                    – syntax check
const { Worker } = require('node:worker_threads');
const path = require('node:path');

const SYNC_MS = +process.env.SCRIPT_TIMEOUT_MS || 1000;           // CPU time for a before-save script
const ASYNC_MS = +process.env.SCRIPT_ASYNC_TIMEOUT_MS || 30000;   // wall time for an after-save script, incl. HTTP
const BUF = 4 * 1024 * 1024;                                     // largest result a before-save script can return

module.exports = function scripting(ctx) {
  const { db, send, readBody, HttpError, need, canBuild, log } = ctx;
  const file = path.join(__dirname, 'script-worker.js');
  let seq = 0;

  // ---- before-save worker: synchronous request/response over shared memory ----
  const ctrlBuf = new SharedArrayBuffer(12), dataBuf = new SharedArrayBuffer(BUF);
  const ctrl = new Int32Array(ctrlBuf), data = new Uint8Array(dataBuf);
  let syncW = null, syncReady = null;
  function startSync() {
    syncW = new Worker(file, { workerData: { dbPath: ctx.dbPath, syncMs: SYNC_MS, asyncMs: ASYNC_MS, ctrl: ctrlBuf, data: dataBuf }, resourceLimits: { maxOldGenerationSizeMb: 256 } });
    const w = syncW;
    syncReady = new Promise((r) => w.once('message', (m) => m.ready && r()));
    w.on('error', (e) => log.warn('script worker error', { err: e }));
    w.on('exit', (c) => { if (syncW === w) { log.warn('script worker stopped – restarting', { code: c }); startSync(); } });
  }
  function callSync(msg) {
    const id = ++seq;
    Atomics.store(ctrl, 0, 0);
    syncW.postMessage({ ...msg, id });
    // Wait for the worker (time limit + margin for startup). If it doesn't answer, replace it.
    const res = Atomics.wait(ctrl, 0, 0, SYNC_MS + 4000);
    if (res === 'timed-out' || Atomics.load(ctrl, 2) !== id) {
      const old = syncW; syncW = null; old.terminate(); startSync();
      return { error: { message: 'The script engine did not respond and was restarted', line: null }, logs: [], messages: [], record: msg.record };
    }
    return JSON.parse(Buffer.from(data.subarray(0, Atomics.load(ctrl, 1))).toString('utf8'));
  }

  // ---- after-save worker: asynchronous ----
  let asyncW = null, asyncReady = null; const pending = new Map();
  function startAsync() {
    asyncW = new Worker(file, { workerData: { dbPath: ctx.dbPath, syncMs: SYNC_MS, asyncMs: ASYNC_MS }, resourceLimits: { maxOldGenerationSizeMb: 256 } });
    const w = asyncW;
    asyncReady = new Promise((r) => w.once('message', (m) => m.ready && r()));
    w.on('message', (m) => { if (m.id && pending.has(m.id)) { pending.get(m.id)(m.result); pending.delete(m.id); } });
    w.on('error', (e) => log.warn('async script worker error', { err: e }));
    w.on('exit', (c) => {
      for (const [id, done] of pending) { done({ error: { message: 'The script engine stopped while running this script', line: null }, logs: [], messages: [], http: [], record: null }); pending.delete(id); }
      if (asyncW === w) { log.warn('async script worker stopped – restarting', { code: c }); startAsync(); }
    });
  }
  async function callAsync(msg) {
    await asyncReady;
    const id = ++seq;
    return new Promise((resolve) => {
      const timer = setTimeout(() => { if (pending.has(id)) { pending.delete(id); resolve({ error: { message: 'The script took too long and was stopped', line: null }, logs: [], messages: [], http: [], record: msg.record }); const old = asyncW; asyncW = null; old.terminate(); startAsync(); } }, ASYNC_MS + 5000);
      pending.set(id, (r) => { clearTimeout(timer); resolve(r); });
      asyncW.postMessage({ ...msg, id });
    });
  }
  startSync(); startAsync();
  const ready = Promise.all([syncReady, asyncReady]);

  const clean = (def) => ({ forms: def.forms || [], functions: def.functions || [] });   // only what scripts need
  const runSync = ({ code, record, appId, def }) => { const r = callSync({ kind: 'sync', code, record, appId, def: clean(def) }); return { ...r, record: r.record ?? record }; };
  const runAsync = async ({ code, record, appId, def }) => { const r = await callAsync({ kind: 'async', code, record, appId, def: clean(def) }); return { ...r, http: r.http || [], record: r.record ?? record }; };
  const check = (code, def) => callSync({ kind: 'check', code, def: clean(def || {}) }).error;
  const changes = (a, b) => { const out = {}; for (const k of new Set([...Object.keys(a || {}), ...Object.keys(b || {})])) if (JSON.stringify(a?.[k]) !== JSON.stringify(b?.[k])) out[k] = [a?.[k] ?? null, b?.[k] ?? null]; return out; };

  async function handle(req, res, parts, url, me) {
    if (parts[0] !== 'api' || parts[1] !== 'apps' || parts[3] !== 'scripts' || req.method !== 'POST') return false;
    if (!me) throw new HttpError(401, 'Not signed in');
    need(canBuild(me), 'Only admins and developers can run scripts');
    const row = db.prepare('SELECT * FROM apps WHERE id = ?').get(parts[2]);
    if (!row) throw new HttpError(404, 'App not found');
    const b = await readBody(req), def = JSON.parse(row.definition);
    if (Array.isArray(b.functions)) def.functions = b.functions;          // test unsaved function edits
    await ready;
    if (parts[4] === 'check') return send(res, 200, { error: check(String(b.code || ''), def) }), true;
    if (parts[4] === 'test') {
      const form = (def.forms || []).find((f) => f.id === b.formId);
      if (!form) throw new HttpError(400, 'Pick a form to test with');
      let record = b.data && typeof b.data === 'object' && !Array.isArray(b.data) ? b.data : {};
      if (b.recordId) { const r = db.prepare('SELECT data FROM records WHERE id = ? AND app_id = ? AND form_id = ?').get(b.recordId, row.id, form.id); if (!r) throw new HttpError(404, 'Record not found'); record = JSON.parse(r.data); }
      const t0 = Date.now();
      const out = b.mode === 'after' ? await runAsync({ code: String(b.code || ''), record, appId: row.id, def }) : runSync({ code: String(b.code || ''), record, appId: row.id, def });
      return send(res, 200, { ok: !out.error, error: out.error, logs: out.logs || [], messages: out.messages || [], http: out.http || [], before: record, after: out.record, changes: changes(record, out.record), ms: Date.now() - t0 }), true;
    }
    throw new HttpError(404, 'No such endpoint');
  }
  return { handle, ready, runSync, runAsync, check, stop: () => { const a = syncW, b = asyncW; syncW = asyncW = null; a?.terminate(); b?.terminate(); } };
};
