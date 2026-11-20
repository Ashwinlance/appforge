/* AppForge – Build → Tests (#50): automated tests for the app being built. Each test enters values into a form (or
   changes a record) and checks what the app does: saved or refused, field values after formulas and workflows,
   messages, workflows run, records created, and emails/webhooks/connectors that would be sent. Runs on the server
   through the real rules and is always undone. Uses the main page's globals (API, V, app, form, call, esc, toast,
   save, render, modal, closeModal, EXT, recTitle, isBig). */
(function () {
  if (!API) return;
  const RESULTS = {};   // test id → last result
  let RUNNING = false, DRAFT = null, TRY = null;
  const OPS = [['=', 'is'], ['!=', 'is not'], ['>', '>'], ['<', '<'], ['>=', '≥'], ['<=', '≤'], ['contains', 'contains'], ['not contains', 'doesn’t contain'], ['empty', 'is empty'], ['not empty', 'is not empty']];
  const uid = () => Math.random().toString(36).slice(2, 10);
  const editable = (f) => f.fields.filter((x) => !['formula', 'file', 'image', 'signature', 'subform'].includes(x.type));
  const badge = (r) => r ? `<span style="font-size:12px;padding:1px 8px;border-radius:999px;background:${r.ok ? 'var(--ok)' : 'var(--danger)'};color:#fff">${r.ok ? 'passed' : 'failed'}</span>` : '<span class="muted" style="font-size:12px">not run</span>';
  const show = (v) => v == null || v === '' ? '(empty)' : Array.isArray(v) ? v.join('; ') : typeof v === 'object' ? JSON.stringify(v) : String(v);

  function details(r) {
    if (!r) return '';
    return `<div style="font-size:13px;margin-top:6px">
      ${r.failures.map((f) => `<div style="color:var(--danger)">✗ ${esc(f)}</div>`).join('')}
      <div class="muted">${r.outcome === 'refused' ? `Refused: ${esc(r.error)}` : 'Saved'}${r.messages.length ? ` · messages: ${r.messages.map(esc).join(' | ')}` : ''}</div>
      ${r.workflows.length ? `<div class="muted">Workflows: ${r.workflows.map((w) => `${esc(w.name)} ${w.ok ? '✓' : '✗ ' + esc(w.detail)}`).join(' · ')}</div>` : ''}
      ${Object.keys(r.created).length ? `<div class="muted">New records: ${Object.entries(r.created).map(([k, n]) => `${n} ${esc(k)}`).join(', ')}</div>` : ''}
      ${r.sends.length ? `<div class="muted">Would send (not sent): ${r.sends.map((s) => `${s.count} ${esc(s.type)}${s.detail ? ` (${esc(s.detail)})` : ''}`).join(', ')}</div>` : ''}</div>`;
  }
  function renderTests(a) {
    const list = a.tests ||= [], fn = (id) => a.forms.find((f) => f.id === id)?.name || '(deleted form)';
    const ran = list.filter((t) => RESULTS[t.id]), failed = ran.filter((t) => !RESULTS[t.id].ok).length;
    return `<div class="top"><h1>Tests</h1><button onclick="atNew()">+ New test</button><button class="primary" onclick="atRunAll()" ${RUNNING || !list.length ? 'disabled' : ''}>${RUNNING ? 'Running…' : '▶ Run all tests'}</button></div>
      <p class="muted" style="margin-top:-6px">Each test fills in a form and checks what this app does with it – validation, formulas, workflows, scripts and approvals – using the draft design. Tests never save anything and never send emails, webhooks, SMS or payments; those are listed as “would send”.</p>
      <div class="card" style="margin-bottom:14px"><label class="row" style="gap:8px"><input type="checkbox" ${a.testsBeforePublish ? 'checked' : ''} onchange="atGate(this.checked)"> Tests must pass before publishing to production <span class="muted">(Build → Publishing)</span></label>
        ${ran.length ? `<div style="margin-top:8px"><b>${ran.length - failed} of ${ran.length} passed</b>${failed ? ` <span style="color:var(--danger)">· ${failed} failed</span>` : ''}</div>` : ''}</div>
      ${list.length ? list.map((t, i) => `<div class="card" style="margin-bottom:10px"><div class="row"><b style="flex:1">${esc(t.name)}</b>${badge(RESULTS[t.id])}
          <button class="sm" onclick="atRunOne('${t.id}')" ${RUNNING ? 'disabled' : ''}>Run</button><button class="sm" onclick="atEdit(${i})">Edit</button><button class="sm" onclick="atDup(${i})">Duplicate</button><button class="sm" onclick="atDel(${i})">Delete</button></div>
        <div class="muted" style="font-size:13px">${t.event === 'edit' ? 'Change a' : 'Add a'} ${esc(fn(t.formId))} record · expects it to be ${t.expect?.outcome === 'refused' ? 'refused' : 'saved'}${(t.expect?.fields || []).length ? ` · ${t.expect.fields.length} value check${t.expect.fields.length === 1 ? '' : 's'}` : ''}</div>
        ${details(RESULTS[t.id])}</div>`).join('') : '<div class="card muted">No tests yet. Add one: choose a form, type the values someone would enter, then “Try it” and “Use these results as expectations”.</div>'}`;
  }
  async function run(ids) {
    RUNNING = true; render();
    try { const r = await call('POST', `api/apps/${app().id}/tests/run`, ids ? { ids } : {}); for (const x of r.results) RESULTS[x.id] = x; toast(`${r.passed} of ${r.ran} passed`); }
    catch (e) { toast(e.message); }
    RUNNING = false; if (V.sec === 'tests') render();
  }
  const flush = async () => { save(); if (typeof chain !== 'undefined') await chain; };
  window.atRunAll = async () => { await flush(); run(null); };
  window.atRunOne = async (id) => { await flush(); run([id]); };
  window.atGate = (on) => { app().testsBeforePublish = on; save(); toast(on ? 'Publishing to production now needs passing tests' : 'Publishing no longer checks tests'); };
  window.atDel = (i) => { if (!confirm('Delete this test?')) return; const t = app().tests.splice(i, 1)[0]; delete RESULTS[t.id]; save(); render(); };
  window.atDup = (i) => { const a = app(), t = JSON.parse(JSON.stringify(a.tests[i])); t.id = uid(); t.name += ' (copy)'; a.tests.splice(i + 1, 0, t); save(); render(); };
  window.atNew = () => { const a = app(); DRAFT = { id: uid(), name: 'New test', formId: a.forms[0]?.id, event: 'create', start: {}, input: {}, expect: { outcome: 'saved', fields: [] }, _new: true }; TRY = null; editor(); };
  window.atEdit = (i) => { DRAFT = JSON.parse(JSON.stringify(app().tests[i])); DRAFT.expect ||= {}; DRAFT.expect.fields ||= []; TRY = RESULTS[DRAFT.id] || null; editor(); };

  // ---------- the editor ----------
  function input(f, key, v) {
    const a = app(), on = `atVal('${key}','${esc(f.name)}',this)`;
    if (['dropdown', 'radio'].includes(f.type)) return `<select onchange="${on}"><option value="">(leave empty)</option>${(f.options || []).map((o) => `<option ${o === v ? 'selected' : ''}>${esc(o)}</option>`).join('')}</select>`;
    if (f.type === 'checkbox') return `<select onchange="${on}"><option value="">(leave empty)</option><option value="true" ${v === true ? 'selected' : ''}>Yes</option><option value="false" ${v === false ? 'selected' : ''}>No</option></select>`;
    if (f.type === 'lookup' && !isBig(a, f.lookupForm)) return `<select onchange="${on}"><option value="">(leave empty)</option>${(a.records[f.lookupForm] || []).slice(0, 500).map((r) => `<option value="${esc(r.id)}" ${r.id === v ? 'selected' : ''}>${esc(recTitle(a, f.lookupForm, r.id))}</option>`).join('')}</select>`;
    const type = { number: 'number', decimal: 'number', currency: 'number', rating: 'number', date: 'date', datetime: 'datetime-local', email: 'email' }[f.type] || 'text';
    return `<input type="${type}" ${type === 'number' ? 'step="any"' : ''} value="${esc(Array.isArray(v) ? v.join('; ') : v ?? '')}" placeholder="${f.type === 'multiselect' ? 'a; b' : '(leave empty)'}" onchange="${on}">`;
  }
  window.atVal = (key, name, el) => {
    const f = form(app(), DRAFT.formId).fields.find((x) => x.name === name); let v = el.value;
    if (v === '') { delete DRAFT[key][name]; return; }
    if (f.type === 'checkbox') v = v === 'true'; else if (f.type === 'multiselect') v = v.split(';').map((s) => s.trim()).filter(Boolean);
    DRAFT[key][name] = v;
  };
  const grid = (f, key) => `<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:8px">${editable(f).map((x) => `<label><span class="muted" style="font-size:12px">${esc(x.label)}${x.required ? ' *' : ''}</span>${input(x, key, DRAFT[key][x.name])}</label>`).join('')}</div>`;
  function editor() {
    const a = app(), f = form(a, DRAFT.formId), x = DRAFT.expect, wfs = (a.workflows || []).filter((w) => w.formId === DRAFT.formId);
    modal(`<h3>${DRAFT._new ? 'New test' : 'Edit test'}</h3>
      <label>Name<input id="atName" value="${esc(DRAFT.name)}" onchange="DRAFT_name(this.value)"></label>
      <div class="row" style="margin-top:8px"><label style="flex:1">Form<select onchange="atForm(this.value)">${a.forms.map((y) => `<option value="${y.id}" ${y.id === DRAFT.formId ? 'selected' : ''}>${esc(y.name)}</option>`).join('')}</select></label>
        <label style="flex:1">What happens<select onchange="atEvent(this.value)"><option value="create" ${DRAFT.event !== 'edit' ? 'selected' : ''}>Someone adds a record</option><option value="edit" ${DRAFT.event === 'edit' ? 'selected' : ''}>Someone changes a record</option></select></label></div>
      ${f ? `${DRAFT.event === 'edit' ? `<h4 style="margin:14px 0 6px">The record before the change</h4>${grid(f, 'start')}<h4 style="margin:14px 0 6px">What they change</h4>` : '<h4 style="margin:14px 0 6px">What they enter</h4>'}${grid(f, 'input')}
      <h4 style="margin:16px 0 6px">What should happen</h4>
      <div class="row"><select style="width:auto" onchange="DRAFT_expect('outcome',this.value)"><option value="saved" ${x.outcome !== 'refused' ? 'selected' : ''}>The record is saved</option><option value="refused" ${x.outcome === 'refused' ? 'selected' : ''}>The record is refused</option></select>
        <input style="flex:1" placeholder="…with an error mentioning (optional)" value="${esc(x.error || '')}" onchange="DRAFT_expect('error',this.value)"></div>
      <div style="margin-top:8px">${(x.fields || []).map((c, i) => `<div class="row" style="margin-bottom:6px"><select style="width:auto" onchange="atCheck(${i},'field',this.value)">${f.fields.map((y) => `<option value="${esc(y.name)}" ${y.name === c.field ? 'selected' : ''}>${esc(y.label)}</option>`).join('')}</select>
          <select style="width:auto" onchange="atCheck(${i},'op',this.value)">${OPS.map(([k, l]) => `<option value="${esc(k)}" ${k === c.op ? 'selected' : ''}>${l}</option>`).join('')}</select>
          <input style="flex:1" value="${esc(c.value ?? '')}" onchange="atCheck(${i},'value',this.value)" ${['empty', 'not empty'].includes(c.op) ? 'disabled' : ''}><button class="sm" onclick="atCheckDel(${i})" aria-label="Remove check">✕</button></div>`).join('')}
        <button class="sm" onclick="atCheckAdd()">+ Check a value</button></div>
      <input style="margin-top:8px" placeholder="A message should mention (optional), e.g. Big order" value="${esc(x.message || '')}" onchange="DRAFT_expect('message',this.value)">
      ${wfs.length ? `<div style="margin-top:8px"><span class="muted">These workflows must run without errors:</span> ${wfs.map((w) => `<label class="row" style="display:inline-flex;gap:4px;margin-right:10px"><input type="checkbox" ${(x.workflows || []).includes(w.name) ? 'checked' : ''} onchange="atWf(${JSON.stringify(w.name).replace(/"/g, '&quot;')},this.checked)"> ${esc(w.name)}</label>`).join('')}</div>` : ''}
      ${(x.created || []).length || (x.sends || []).length ? `<div class="muted" style="margin-top:8px;font-size:13px">Also expects: ${[...(x.created || []).map((c) => `${c.count} new ${esc(c.form)}`), ...(x.sends || []).map((s) => `${s.count} ${esc(s.type)} to send`)].join(', ')} <button class="sm" onclick="DRAFT.expect.created=[];DRAFT.expect.sends=[];atRedraw()">clear</button></div>` : ''}
      <div id="atTry">${TRY ? `<div class="card" style="margin-top:12px;background:var(--bg)"><div class="row"><b style="flex:1">Result</b>${badge(TRY)}</div>${details(TRY)}
        ${TRY.values ? `<details style="margin-top:6px"><summary class="muted">Values after saving</summary><table>${f.fields.map((y) => `<tr><td class="muted">${esc(y.label)}</td><td>${esc(show(TRY.values[y.name]))}</td></tr>`).join('')}</table></details>` : ''}
        <button class="sm" style="margin-top:8px" onclick="atAdopt()">Use these results as expectations</button></div>` : ''}</div>` : '<p class="muted">Choose a form.</p>'}
      <div class="row" style="margin-top:14px;justify-content:flex-end"><button onclick="atTry()">▶ Try it</button><button onclick="closeModal()">Cancel</button><button class="primary" onclick="atSave()">Save test</button></div>`);
  }
  window.atRedraw = () => editor();
  window.DRAFT_name = (v) => { DRAFT.name = v; };
  window.DRAFT_expect = (k, v) => { DRAFT.expect[k] = v; if (k === 'outcome') editor(); };
  window.atForm = (id) => { Object.assign(DRAFT, { formId: id, start: {}, input: {}, expect: { outcome: 'saved', fields: [] } }); TRY = null; editor(); };
  window.atEvent = (v) => { DRAFT.event = v; TRY = null; editor(); };
  window.atCheck = (i, k, v) => { DRAFT.expect.fields[i][k] = v; if (k === 'op') editor(); };
  window.atCheckAdd = () => { const f = form(app(), DRAFT.formId); DRAFT.expect.fields.push({ field: f.fields[0]?.name, op: '=', value: '' }); editor(); };
  window.atCheckDel = (i) => { DRAFT.expect.fields.splice(i, 1); editor(); };
  window.atWf = (name, on) => { const l = DRAFT.expect.workflows ||= []; if (on && !l.includes(name)) l.push(name); if (!on) DRAFT.expect.workflows = l.filter((n) => n !== name); };
  const clean = (t) => { const { _new, ...rest } = t; return JSON.parse(JSON.stringify(rest)); };
  window.atTry = async () => {
    DRAFT.name = document.getElementById('atName')?.value || DRAFT.name;
    await flush();
    try { TRY = await call('POST', `api/apps/${app().id}/tests/try`, { test: clean(DRAFT) }); } catch (e) { return toast(e.message); }
    editor();
  };
  // Snapshot: what happened becomes what should happen (then the builder removes what doesn't matter).
  window.atAdopt = () => {
    const f = form(app(), DRAFT.formId), r = TRY; if (!r) return;
    const x = DRAFT.expect = { outcome: r.outcome, fields: [], message: r.messages[0] || '', workflows: r.workflows.filter((w) => w.ok).map((w) => w.name).filter((n, i, l) => l.indexOf(n) === i) };
    if (r.outcome === 'refused') x.error = r.error;
    else for (const y of f.fields) { const v = r.values[y.name]; if (v == null || v === '' || (Array.isArray(v) && !v.length) || typeof v === 'object' && !Array.isArray(v)) continue; x.fields.push({ field: y.name, op: '=', value: Array.isArray(v) ? v.join('; ') : String(v) }); }
    x.created = Object.entries(r.created).map(([form, count]) => ({ form, count }));
    x.sends = r.sends.map((s) => ({ type: s.type, count: s.count }));
    editor(); toast('Expectations filled in from the result – remove any you don’t need');
  };
  window.atSave = () => {
    DRAFT.name = document.getElementById('atName')?.value || DRAFT.name;
    const a = app(), list = a.tests ||= [], t = clean(DRAFT), i = list.findIndex((y) => y.id === t.id);
    if (i < 0) list.push(t); else list[i] = t;
    delete RESULTS[t.id];   // the expectations may have changed: run it again to see
    save(); closeModal(); render();
  };
  EXT.appPages.tests = renderTests;
  EXT.appLinks.push({ sec: 'tests', label: 'Tests', api: true });
})();
