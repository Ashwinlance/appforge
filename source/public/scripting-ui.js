/* AppForge – script editor with test-run debugger, and the Functions page (#32).
   Uses the main page's globals (app, form, call, esc, modal, closeModal, toast, save, render, recTitle, display, EXT). */
(function () {
  const HELP = `<details style="margin-top:8px"><summary class="muted">What scripts can use</summary><div class="muted" style="font-size:13px;line-height:1.6">
    <code>record</code> – this record's fields (change them to update it) · <code>records('Form name')</code> – another form's records (read-only)<br>
    <code>alert(text)</code> – message shown to the user · <code>console.log(…)</code> – shown in test runs · <code>fn.name(…)</code> – the app's functions<br>
    After-save scripts only: <code>http.get(url, {headers})</code>, <code>http.post(url, body, {headers})</code> → <code>{status, body}</code> (no private/local addresses)<br>
    Limits: 1 s of computing (30 s incl. HTTP after save), 32 MB memory, 10 HTTP calls. Scripts can't reach files, the server or other apps.</div></details>`;

  // A code box with line numbers; errors highlight their line.
  function codeBox(id, code, rows = 14) {
    const n = Math.max(rows, String(code || '').split('\n').length + 1);
    return `<div style="display:flex;border:1px solid var(--line);border-radius:6px;background:var(--panel);overflow:hidden">
      <pre id="${id}_g" aria-hidden="true" style="margin:0;padding:8px 6px;text-align:right;color:var(--muted);background:var(--bg);font:13px/1.5 monospace;user-select:none;min-width:2.5em;overflow:hidden">${Array.from({ length: n }, (_, i) => i + 1).join('\n')}</pre>
      <textarea id="${id}" spellcheck="false" wrap="off" style="flex:1;border:0;border-radius:0;font:13px/1.5 monospace;min-height:${rows * 1.5 + 1}em;resize:vertical;white-space:pre;overflow:auto"
        oninput="seGutter('${id}')" onscroll="document.getElementById('${id}_g').scrollTop=this.scrollTop" onkeydown="seTab(event)">${esc(code || '')}</textarea></div>`;
  }
  window.seGutter = (id, bad) => { const t = document.getElementById(id), g = document.getElementById(id + '_g'); if (!t || !g) return; const n = Math.max(t.value.split('\n').length + 1, 14); g.innerHTML = Array.from({ length: n }, (_, i) => i + 1 === bad ? `<span style="background:var(--danger);color:#fff;border-radius:3px;padding:0 3px">${i + 1}</span>` : i + 1).join('\n'); };
  window.seTab = (e) => { if (e.key !== 'Tab') return; e.preventDefault(); const t = e.target, s = t.selectionStart; t.value = t.value.slice(0, s) + '  ' + t.value.slice(t.selectionEnd); t.selectionStart = t.selectionEnd = s + 2; };

  function resultHTML(r) {
    if (!r) return '';
    const a = app(), f = form(a, SE.formId);
    const fieldVal = (k, v) => { const x = f?.fields.find((y) => y.name === k); return v == null || v === '' ? '<span class="muted">empty</span>' : x ? display(a, x, v) : esc(JSON.stringify(v)); };
    return `<div class="card" style="margin-top:10px;padding:10px">
      <b style="color:${r.ok ? 'var(--ok)' : 'var(--danger)'}">${r.ok ? '✓ Ran without errors' : '✗ ' + esc(r.error?.message || 'Failed')}${r.error?.line ? ` (line ${r.error.line})` : ''}</b> <span class="muted">· ${r.ms} ms · nothing was saved</span>
      ${r.messages?.length ? `<div style="margin-top:6px"><b>Messages:</b> ${r.messages.map(esc).join(' · ')}</div>` : ''}
      ${r.http?.length ? `<div style="margin-top:6px"><b>HTTP calls:</b><br>${r.http.map((h) => `<code>${esc(h.method)} ${esc(h.url)}</code> → ${h.status ?? `<span class="req">${esc(h.error)}</span>`}`).join('<br>')}</div>` : ''}
      <div style="margin-top:6px"><b>Changes to the record:</b> ${Object.keys(r.changes || {}).length ? `<table>${Object.entries(r.changes).map(([k, [o, n]]) => `<tr><td class="muted">${esc(f?.fields.find((x) => x.name === k)?.label || k)}</td><td>${fieldVal(k, o)} → ${fieldVal(k, n)}</td></tr>`).join('')}</table>` : '<span class="muted">none</span>'}</div>
      ${r.logs?.length ? `<div style="margin-top:6px"><b>Log:</b><pre style="margin:4px 0 0;padding:8px;background:var(--bg);border-radius:6px;white-space:pre-wrap;font:12px/1.5 monospace;max-height:200px;overflow:auto">${r.logs.map(esc).join('\n')}</pre></div>` : ''}</div>`;
  }

  // ---- script editor for a workflow / approval script action ----
  let SE = null;
  window.scriptEditor = ({ path, formId, redraw }) => {
    const ac = getPath(path); // e.g. "WF.actions[2]"
    SE = { path, formId, redraw, code: ac.code || '', after: !!ac.after, recordId: '', result: null };
    seDraw();
  };
  function seDraw() {
    const a = app(), f = form(a, SE.formId), recs = (a.records[SE.formId] || []).slice(0, 200);
    modal(`<div class="row"><h3 style="flex:1">Script</h3><button class="sm" onclick="seDone()">Done</button></div>
      <label class="row" style="margin-bottom:8px"><input type="checkbox" ${SE.after ? 'checked' : ''} onchange="SE_after(this.checked)"> Run after the record is saved (can call external services)</label>
      ${codeBox('se_code', SE.code)}${HELP}
      <div class="row" style="margin-top:10px"><span class="muted">Test with</span>
        <select style="width:auto;max-width:260px" onchange="SE_rec(this.value)"><option value="">an empty ${esc(f?.name || '')} record</option>${recs.map((r) => `<option value="${r.id}" ${r.id === SE.recordId ? 'selected' : ''}>${esc(recTitle(a, SE.formId, r.id) || r.id)}</option>`).join('')}</select>
        <button onclick="seCheck()">Check syntax</button><button class="primary" onclick="seTest()">Test run</button></div>
      <div id="se_result">${resultHTML(SE.result)}</div>`);
    if (SE.result?.error?.line) seGutter('se_code', SE.result.error.line);
  }
  const readCode = () => { const t = document.getElementById('se_code'); if (t) SE.code = t.value; };
  window.SE_after = (v) => { SE.after = v; };
  window.SE_rec = (v) => { readCode(); SE.recordId = v; };
  window.seCheck = async () => {
    readCode();
    try { const r = await call('POST', `api/apps/${app().id}/scripts/check`, { code: SE.code, functions: app().functions || [] }); SE.result = null; seDraw(); toast(r.error ? `Line ${r.error.line ?? '?'}: ${r.error.message}` : 'No syntax errors'); if (r.error?.line) seGutter('se_code', r.error.line); }
    catch (e) { toast(e.message); }
  };
  window.seTest = async () => {
    readCode();
    document.getElementById('se_result').innerHTML = '<p class="muted">Running…</p>';
    try { SE.result = await call('POST', `api/apps/${app().id}/scripts/test`, { code: SE.code, mode: SE.after ? 'after' : 'before', formId: SE.formId, recordId: SE.recordId || undefined, data: SE.recordId ? undefined : {}, functions: app().functions || [] }); }
    catch (e) { SE.result = { ok: false, error: { message: e.message }, ms: 0 }; }
    seDraw();
  };
  window.seDone = () => { readCode(); const ac = getPath(SE.path); ac.code = SE.code; ac.after = SE.after; const rd = SE.redraw; SE = null; window[rd](); };

  // ---- Functions page (Build → Functions) ----
  let FE = null;
  function renderFunctions(a) {
    const fns = a.functions || [];
    return `<div class="top"><h1>Functions</h1><button class="primary" onclick="feOpen()">+ New function</button></div>
      <p class="muted" style="margin-top:-8px">Reusable code for this app's scripts – call them as <code>fn.name(…)</code>. They run in the same sandbox as scripts.</p>
      <div class="grid">${fns.map((f, i) => `<div class="card"><b><code>fn.${esc(f.name)}(${esc(f.params || '')})</code></b>
        <pre style="margin:8px 0;font:12px/1.4 monospace;white-space:pre-wrap;max-height:90px;overflow:hidden" class="muted">${esc((f.code || '').slice(0, 300))}</pre>
        <div class="row"><button class="sm" onclick="feOpen(${i})">Edit</button><button class="sm danger" onclick="feDelete(${i})">Delete</button></div></div>`).join('') || '<div class="card muted">No functions yet.</div>'}</div>`;
  }
  window.feOpen = (i) => { const a = app(); const f = i != null ? a.functions[i] : { name: '', params: '', code: 'return 0;' }; FE = { i: i ?? null, ...JSON.parse(JSON.stringify(f)), call: '', result: null }; feDraw(); };
  function feDraw() {
    modal(`<h3>${FE.i != null ? 'Edit' : 'New'} function</h3>
      <div class="row f"><label style="flex:1"><span class="muted">Name</span><input id="fe_name" value="${esc(FE.name)}" placeholder="withTax"></label>
        <label style="flex:1"><span class="muted">Parameters (comma-separated)</span><input id="fe_params" value="${esc(FE.params)}" placeholder="amount, percent"></label></div>
      ${codeBox('fe_code', FE.code, 10)}
      <div class="row" style="margin-top:10px"><input id="fe_call" style="flex:1" placeholder="Try it, e.g. fn.withTax(100, 18)" value="${esc(FE.call)}"><button onclick="feTest()">Run</button></div>
      <div id="fe_result">${FE.result ? (FE.result.ok ? `<p>Result: <code>${esc(FE.result.logs?.[0] ?? 'undefined')}</code></p>` : `<p class="req">${esc(FE.result.error?.message)}${FE.result.error?.line ? ' (line ' + FE.result.error.line + ')' : ''}</p>`) : ''}</div>
      <div class="row" style="margin-top:10px"><button class="primary" onclick="feSave()">Save</button><button onclick="closeModal()">Cancel</button></div>`);
  }
  const feRead = () => { FE.name = document.getElementById('fe_name').value.trim(); FE.params = document.getElementById('fe_params').value.trim(); FE.code = document.getElementById('fe_code').value; FE.call = document.getElementById('fe_call').value; };
  const feList = () => { const list = JSON.parse(JSON.stringify(app().functions || [])); const me = { id: FE.id || uid(), name: FE.name, params: FE.params, code: FE.code }; if (FE.i != null) list[FE.i] = me; else list.push(me); return list; };
  window.feTest = async () => {
    feRead(); if (!FE.call) return toast('Type a call to try, e.g. fn.' + (FE.name || 'name') + '(1, 2)');
    const a = app(); if (!a.forms[0]) return toast('The app needs at least one form');
    try { FE.result = await call('POST', `api/apps/${a.id}/scripts/test`, { code: `console.log(JSON.stringify(${FE.call}));`, mode: 'before', formId: a.forms[0].id, data: {}, functions: feList() }); }
    catch (e) { FE.result = { ok: false, error: { message: e.message } }; }
    feDraw(); if (FE.result?.error?.line) toast('The error is in the function or the call');
  };
  window.feSave = async () => {
    feRead();
    if (!/^[A-Za-z_$][\w$]*$/.test(FE.name)) return toast('The name must be a single word (letters, digits, _)');
    const a = app(); if ((a.functions || []).some((f, j) => f.name === FE.name && j !== FE.i)) return toast('A function with that name already exists');
    try { const r = await call('POST', `api/apps/${a.id}/scripts/check`, { code: '', functions: feList() }); if (r.error) return toast(`Line ${r.error.line ?? '?'}: ${r.error.message}`); } catch (e) { return toast(e.message); }
    a.functions = feList(); save(); closeModal(); FE = null; render(); toast('Function saved');
  };
  window.feDelete = (i) => { const a = app(); if (!confirm(`Delete fn.${a.functions[i].name}? Scripts that use it will fail.`)) return; a.functions.splice(i, 1); save(); render(); };

  EXT.appPages.functions = renderFunctions;
  EXT.appLinks.push({ sec: 'functions', label: 'Functions', api: true });
  Object.defineProperty(window, 'SE', { get: () => SE });
})();
