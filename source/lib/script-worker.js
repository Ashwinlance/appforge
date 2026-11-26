// Worker thread that runs scripts in QuickJS (#32). Running here means a script that breaks the WebAssembly
// engine (e.g. runaway recursion) can only take down this worker – the server restarts it and carries on.
// Messages: { id, kind: 'sync' | 'async' | 'check', code, record, appId, def }
//   'sync' and 'check' answer through a SharedArrayBuffer so the server can wait synchronously (inside a save);
//   'async' answers with postMessage.
const { parentPort, workerData } = require('node:worker_threads');
const { getQuickJS, newQuickJSAsyncWASMModule, shouldInterruptAfterDeadline } = require('quickjs-emscripten');
const { DatabaseSync } = require('node:sqlite');
const { request } = require('./netguard');

const MEMORY = 32 * 1024 * 1024, STACK = 256 * 1024, MAX_HTTP = 10, MAX_LOG = 200;
const { dbPath, syncMs, asyncMs, ctrl: ctrlBuf, data: dataBuf } = workerData;
const ctrl = ctrlBuf && new Int32Array(ctrlBuf), out = dataBuf && new Uint8Array(dataBuf);
const db = new DatabaseSync(dbPath, { readOnly: true });     // records() reads committed data only
db.exec('PRAGMA busy_timeout = 5000');   // wait briefly instead of failing if the file is busy (other connection, antivirus)
const IDENT = /^[A-Za-z_$][\w$]*$/;

function prelude(functions) {
  const fns = (functions || []).filter((f) => IDENT.test(f.name || '')).map((f) => {
    const params = String(f.params || '').split(',').map((s) => s.trim()).filter((s) => IDENT.test(s)).join(', ');
    return `fn[${JSON.stringify(f.name)}] = function (${params}) {\n${f.code || ''}\n};`;
  }).join('\n');
  const head = `"use strict";
const record = JSON.parse(__input);
const console = { log: (...a) => __log(a.map((x) => typeof x === 'string' ? x : JSON.stringify(x)).join(' ')) };
const alert = (m) => __alert(String(m));
const records = (name) => JSON.parse(__records(String(name)));
const http = {
  get: (url, opt) => JSON.parse(__http('GET', String(url), '', JSON.stringify((opt && opt.headers) || {}))),
  post: (url, body, opt) => JSON.parse(__http('POST', String(url), typeof body === 'string' ? body : JSON.stringify(body), JSON.stringify((opt && opt.headers) || {}))),
};
const fn = {};
${fns}
`;
  return { head, lines: head.split('\n').length - 1 };
}
const wrap = (code, pre) => `${pre.head}(function () {\n${code}\n})();\nJSON.stringify(record);`;
function errorOf(vm, handle, pre) {
  const e = vm.dump(handle); handle.dispose();
  const msg = typeof e === 'object' && e ? (e.message || e.name || JSON.stringify(e)) : String(e);
  const m = /:(\d+)/.exec((e && e.stack) || ''); let line = m ? +m[1] - pre.lines - 1 : null;
  if (line !== null && line < 1) line = null;
  return { message: msg === 'interrupted' ? 'The script took too long and was stopped' : String(msg).slice(0, 500), line };
}
function basics(vm, st, appId, def) {
  const add = (name, f) => { const h = vm.newFunction(name, f); vm.setProp(vm.global, name, h); h.dispose(); };
  add('__log', (s) => { if (st.logs.length < MAX_LOG) st.logs.push(vm.getString(s).slice(0, 2000)); });
  add('__alert', (s) => { st.messages.push(vm.getString(s).slice(0, 500)); });
  add('__records', (n) => {
    const name = vm.getString(n), f = (def.forms || []).find((x) => x.name === name || x.id === name);
    const rows = f ? db.prepare('SELECT data FROM records WHERE app_id = ? AND form_id = ? LIMIT 10000').all(appId, f.id).map((r) => JSON.parse(r.data)) : [];
    return vm.newString(JSON.stringify(rows));
  });
}
function finishRun(vm, r, pre, st, record) {
  if (r.error) return { ...st, record, error: errorOf(vm, r.error, pre) };
  const res = JSON.parse(vm.getString(r.value)); r.value.dispose();
  return { ...st, record: res && typeof res === 'object' && !Array.isArray(res) ? res : record, error: null };
}
let Q, AQ;
function runSync({ code, record, appId, def }) {
  const st = { logs: [], messages: [] }, pre = prelude(def.functions);
  const vm = Q.newContext();
  vm.runtime.setMemoryLimit(MEMORY); vm.runtime.setMaxStackSize(STACK); vm.runtime.setInterruptHandler(shouldInterruptAfterDeadline(Date.now() + syncMs));
  try {
    const inH = vm.newString(JSON.stringify(record || {})); vm.setProp(vm.global, '__input', inH); inH.dispose();
    basics(vm, st, appId, def);
    const h = vm.newFunction('__http', () => { throw new Error('http is only available in "after save" scripts'); }); vm.setProp(vm.global, '__http', h); h.dispose();
    return finishRun(vm, vm.evalCode(wrap(code, pre), 'script.js'), pre, st, record);
  } finally { vm.dispose(); }
}
async function runAsync({ code, record, appId, def }) {
  const st = { logs: [], messages: [], http: [] }, pre = prelude(def.functions);
  const vm = AQ.newContext();
  vm.runtime.setMemoryLimit(MEMORY); vm.runtime.setMaxStackSize(STACK); vm.runtime.setInterruptHandler(shouldInterruptAfterDeadline(Date.now() + asyncMs));
  try {
    const inH = vm.newString(JSON.stringify(record || {})); vm.setProp(vm.global, '__input', inH); inH.dispose();
    basics(vm, st, appId, def);
    const h = vm.newAsyncifiedFunction('__http', async (mH, uH, bH, hH) => {
      const method = vm.getString(mH), url = vm.getString(uH), body = vm.getString(bH); let headers = {};
      try { headers = JSON.parse(vm.getString(hH)); } catch {}
      if (st.http.length >= MAX_HTTP) throw new Error(`a script can make at most ${MAX_HTTP} HTTP calls`);
      const entry = { method, url: url.slice(0, 300) }; st.http.push(entry);
      try { const r = await request(method, url, { body, headers }); entry.status = r.status; return vm.newString(JSON.stringify({ status: r.status, body: r.body })); }
      catch (e) { entry.error = e.message; throw new Error(`HTTP ${method} ${url} failed: ${e.message}`); }
    });
    vm.setProp(vm.global, '__http', h); h.dispose();
    return finishRun(vm, await vm.evalCodeAsync(wrap(code, pre), 'script.js'), pre, st, record);
  } finally { vm.dispose(); }
}
function check({ code, def }) {
  const pre = prelude(def && def.functions), vm = Q.newContext();
  try {
    const r = vm.evalCode(wrap(code, pre), 'script.js', { compileOnly: true });
    if (r.error) return { error: errorOf(vm, r.error, pre) };
    r.value.dispose(); return { error: null };
  } finally { vm.dispose(); }
}
// Answer a synchronous request: write JSON into the shared buffer, then wake the waiting server thread.
function reply(id, result) {
  let bytes = Buffer.from(JSON.stringify(result));
  if (bytes.length > out.length) bytes = Buffer.from(JSON.stringify({ error: { message: 'script result is too large', line: null }, logs: [], messages: [], record: null }));
  out.set(bytes);
  Atomics.store(ctrl, 1, bytes.length);
  Atomics.store(ctrl, 2, id);
  Atomics.store(ctrl, 0, 1);
  Atomics.notify(ctrl, 0);
}
const fatal = (e) => e instanceof WebAssembly.RuntimeError || /Aborted|out of bounds|unreachable/i.test(String(e && e.message));
(async () => {
  [Q, AQ] = await Promise.all([getQuickJS(), newQuickJSAsyncWASMModule()]);
  parentPort.on('message', async (m) => {
    if (m.kind === 'async') {
      try { parentPort.postMessage({ id: m.id, result: await runAsync(m) }); }
      catch (e) { parentPort.postMessage({ id: m.id, result: { error: { message: 'script engine error: ' + e.message, line: null }, logs: [], messages: [], http: [], record: m.record } }); if (fatal(e)) process.exit(1); }
      return;
    }
    try { reply(m.id, m.kind === 'check' ? check(m) : runSync(m)); }
    catch (e) { reply(m.id, { error: { message: fatal(e) ? 'The script crashed the script engine (for example by recursing too deeply) and was stopped' : 'script engine error: ' + e.message, line: null }, logs: [], messages: [], record: m.record }); if (fatal(e)) process.exit(1); }
  });
  parentPort.postMessage({ ready: true });
})();
