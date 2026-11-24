// Feature #50 – automated tests for apps built in AppForge. Builders describe what should happen when a record is added
// or changed; AppForge runs it through the app's real rules (field validation, defaults, formulas, workflows, scripts,
// approvals) on the draft design, then undoes everything. Nothing is saved, and no email, webhook, SMS, push, connector,
// payment or AI call goes out – they are reported as "would send".
// App definition: tests: [{ id, name, formId, event: 'create'|'edit', start: {field: value} (edit only),
//   input: {field: value}, expect: { outcome: 'saved'|'refused', error, message, fields: [{field, op, value}],
//   workflows: [workflow names that must run successfully], created: [{form, count}], sends: [{type, count}] } }]
//   POST /api/apps/:app/tests/run { ids? }           → { passed, failed, results: [...] }   (?format=junit for CI)
//   POST /api/apps/:app/tests/try { test }           → one unsaved test's result (and the actual values, to copy)
//   Publishing (#41) can require passing tests: app setting testsBeforePublish (checked by lib/publishing.js).
module.exports = function apptests(ctx) {
  const { db, send, readBody, HttpError, need, canBuild } = ctx;
  const OPS = ['=', '!=', '>', '<', '>=', '<=', 'contains', 'not contains', 'empty', 'not empty'];
  const isEmpty = (v) => v == null || v === '' || (Array.isArray(v) && !v.length);
  const show = (v) => (v == null || v === '' ? '(empty)' : typeof v === 'object' ? JSON.stringify(v) : String(v));
  function check(op, actual, want) {
    const a = Array.isArray(actual) ? actual.join('; ') : actual, n = Number(a), m = Number(want);
    switch (op) {
      case '=': return a != null && a !== '' && !Number.isNaN(n) && String(want).trim() !== '' && !Number.isNaN(m) ? n === m : String(a ?? '') === String(want ?? '');
      case '!=': return !check('=', actual, want);
      case '>': return n > m; case '<': return n < m; case '>=': return n >= m; case '<=': return n <= m;
      case 'contains': return String(a ?? '').toLowerCase().includes(String(want ?? '').toLowerCase());
      case 'not contains': return !String(a ?? '').toLowerCase().includes(String(want ?? '').toLowerCase());
      case 'empty': return isEmpty(actual); case 'not empty': return !isEmpty(actual);
    }
    return false;
  }

  // Runs one test inside a savepoint that is always rolled back. Everything here is synchronous, so no other request
  // can see or interleave with the test's changes.
  function runOne(app, t, me) {
    const out = { id: t.id, name: t.name || 'Test', ok: true, failures: [], outcome: null, error: null, messages: [], workflows: [], created: {}, sends: [], values: null, ms: 0 };
    const fail = (msg) => { out.ok = false; out.failures.push(msg); };
    const form = (app.forms || []).find((f) => f.id === t.formId);
    if (!form) { fail('The test’s form no longer exists'); return out; }
    const t0 = Date.now(), ev = t.event === 'edit' ? 'edit' : 'create';
    const lastRun = db.prepare('SELECT COALESCE(MAX(id), 0) AS n FROM workflow_runs').get().n;
    const lastMail = db.prepare('SELECT COALESCE(MAX(id), 0) AS n FROM emails').get().n;
    const before = Object.fromEntries((app.forms || []).map((f) => [f.id, db.prepare('SELECT COUNT(*) AS n FROM records WHERE app_id = ? AND form_id = ?').get(app.id, f.id).n]));
    db.exec('SAVEPOINT apptest');
    ctx.quiet = true;   // notifications made during the test don't push to devices
    try {
      const run = new ctx.WorkflowRun(app.id, app, me), now = Date.now();
      let rec;
      try {
        if (ev === 'edit') {
          const start = ctx.cleanData(form, t.start || {}, {}, { defaults: true });
          rec = { id: 'test_' + ctx.newId(), createdAt: now, updatedAt: null, createdBy: me.id, data: start };
          db.prepare('INSERT INTO records (id, app_id, form_id, data, created_at, updated_at, created_by) VALUES (?, ?, ?, ?, ?, NULL, ?)').run(rec.id, app.id, form.id, JSON.stringify(start), now, me.id);
          rec = { ...rec, updatedAt: now, data: ctx.cleanData(form, t.input || {}, start) };
          db.prepare('UPDATE records SET data = ?, updated_at = ? WHERE id = ?').run(JSON.stringify(rec.data), now, rec.id);
        } else {
          rec = { id: 'test_' + ctx.newId(), createdAt: now, updatedAt: null, createdBy: me.id, data: ctx.cleanData(form, t.input || {}, {}, { defaults: true }) };
          db.prepare('INSERT INTO records (id, app_id, form_id, data, created_at, updated_at, created_by) VALUES (?, ?, ?, ?, ?, NULL, ?)').run(rec.id, app.id, form.id, JSON.stringify(rec.data), now, me.id);
        }
        run.fire(form, rec, ev);
        out.outcome = 'saved';
      } catch (e) {
        if (!(e instanceof HttpError)) throw e;
        out.outcome = 'refused'; out.error = e.message;
      }
      out.messages = run.messages.slice(0, 50);
      for (const r of db.prepare('SELECT * FROM workflow_runs WHERE id > ? AND app_id = ? ORDER BY id').all(lastRun, app.id)) out.workflows.push({ name: r.workflow_name, ok: !!r.ok, detail: r.detail });
      for (const f of app.forms || []) { const d = db.prepare('SELECT COUNT(*) AS n FROM records WHERE app_id = ? AND form_id = ?').get(app.id, f.id).n - before[f.id] - (f.id === form.id && out.outcome === 'saved' ? 1 : 0); if (d) out.created[f.name] = d; }
      const mails = db.prepare('SELECT to_addr, subject FROM emails WHERE id > ? ORDER BY id').all(lastMail);
      if (mails.length) out.sends.push({ type: 'email', count: mails.length, detail: mails.slice(0, 10).map((m) => `${m.to_addr}: ${m.subject}`).join('; ') });
      const by = {}; for (const h of run.hooks) (by.webhook ||= []).push(h.url); for (const x of run.extra) (by[x.ac.type] ||= []).push(x.ac.type);
      if (run.after.length) by['after-save script'] = run.after.map(() => 'script');
      for (const [type, list] of Object.entries(by)) out.sends.push({ type, count: list.length, detail: type === 'webhook' ? list.join('; ') : '' });
      if (out.outcome === 'saved') out.values = JSON.parse(db.prepare('SELECT data FROM records WHERE id = ?').get(rec.id).data);
    } finally {
      ctx.quiet = false;
      db.exec('ROLLBACK TO apptest'); db.exec('RELEASE apptest');
    }
    // ---------- expectations ----------
    const x = t.expect || {};
    const want = x.outcome === 'refused' ? 'refused' : 'saved';
    if (out.outcome !== want) fail(want === 'saved' ? `Expected the record to be saved, but it was refused: ${out.error}` : 'Expected the record to be refused, but it was saved');
    if (want === 'refused' && x.error && out.outcome === 'refused' && !check('contains', out.error, x.error)) fail(`Expected the error to mention “${x.error}”, got “${out.error}”`);
    if (out.values) for (const c of x.fields || []) {
      if (!c || !c.field) continue;
      const f = form.fields.find((y) => y.name === c.field); if (!f) { fail(`No field "${c.field}" in ${form.name}`); continue; }
      if (!OPS.includes(c.op)) { fail(`Unknown condition "${c.op}"`); continue; }
      if (!check(c.op, out.values[c.field], c.value)) fail(`${f.label}: expected ${c.op} ${['empty', 'not empty'].includes(c.op) ? '' : show(c.value)}, got ${show(out.values[c.field])}`.replace(/  +/g, ' '));
    }
    if (x.message && !out.messages.some((m) => check('contains', m, x.message))) fail(`Expected a message mentioning “${x.message}”${out.messages.length ? `, got: ${out.messages.join(' | ')}` : ', but there was none'}`);
    for (const name of x.workflows || []) {
      const w = out.workflows.filter((r) => r.name === name);
      if (!w.length) fail(`Expected workflow “${name}” to run, but it didn’t`);
      else if (w.some((r) => !r.ok)) fail(`Workflow “${name}” failed: ${w.find((r) => !r.ok).detail}`);
    }
    for (const c of x.created || []) { if (!c?.form) continue; const got = out.created[c.form] || 0; if (got !== Number(c.count)) fail(`Expected ${c.count} new ${c.form} record(s), got ${got}`); }
    for (const c of x.sends || []) { if (!c?.type) continue; const got = out.sends.find((s) => s.type === c.type)?.count || 0; if (got !== Number(c.count)) fail(`Expected ${c.count} ${c.type}(s) to be sent, got ${got}`); }
    out.ms = Date.now() - t0;
    return out;
  }
  function runAll(app, me, ids) {
    const tests = (app.tests || []).filter((t) => !ids || ids.includes(t.id));
    const results = tests.map((t) => runOne(app, t, me));
    return { app: app.name, ran: results.length, passed: results.filter((r) => r.ok).length, failed: results.filter((r) => !r.ok).length, at: new Date().toISOString(), results };
  }
  ctx.appTests = { runAll };
  const esc = (s) => String(s ?? '').replace(/[<>&"']/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' })[c]);
  const junit = (r) => `<?xml version="1.0" encoding="UTF-8"?>\n<testsuite name="${esc(r.app)}" tests="${r.ran}" failures="${r.failed}" timestamp="${r.at}">\n${r.results.map((x) => `  <testcase name="${esc(x.name)}" classname="${esc(r.app)}" time="${(x.ms / 1000).toFixed(3)}">${x.ok ? '' : `<failure message="${esc(x.failures[0])}">${esc(x.failures.join('\n'))}</failure>`}</testcase>`).join('\n')}\n</testsuite>\n`;

  async function handle(req, res, parts, url, me) {
    if (parts[0] !== 'api' || parts[1] !== 'apps' || parts[3] !== 'tests' || parts.length !== 5 || req.method !== 'POST') return false;
    if (!me) throw new HttpError(401, 'Not signed in');
    need(canBuild(me), 'Only admins and developers can run app tests');
    const row = db.prepare('SELECT * FROM apps WHERE id = ?').get(parts[2]); if (!row) throw new HttpError(404, 'App not found');
    const app = { ...JSON.parse(ctx.liveRow(row, me).definition), id: row.id, name: ctx.liveRow(row, me).name };   // builders: the draft
    ctx.rateLimit('apptests|' + me.id, 120, 10 * 60e3, 'Too many test runs – wait a few minutes.');
    const b = await readBody(req);
    if (parts[4] === 'run') {
      const r = runAll(app, me, Array.isArray(b.ids) ? b.ids.map(String) : null);
      ctx.auditLog?.('app.tests', { appId: app.id, target: app.name, passed: r.passed, failed: r.failed });
      if (url.searchParams.get('format') === 'junit') { res.writeHead(200, { 'Content-Type': 'application/xml; charset=utf-8' }); res.end(junit(r)); return true; }
      return send(res, 200, r), true;
    }
    if (parts[4] === 'try') {
      if (!b.test || typeof b.test !== 'object') throw new HttpError(400, 'Send a test');
      return send(res, 200, runOne(app, { ...b.test, id: b.test.id || 'try' }, me)), true;
    }
    throw new HttpError(404, 'No such endpoint');
  }
  return { handle, runAll };
};
