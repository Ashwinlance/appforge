/* AppForge – PDF and print in the browser (#46): record PDFs (standard layout or a record template), report PDFs,
   printing, the Build → Record templates page, and the "attach PDF" option of email actions.
   PDFs are made on the server (lib/pdf.js). Uses the main page's globals (app, form, V, API, esc, uid, modal, closeModal,
   toast, save, render, call, viewForm, quickRules, bigServerConds, fieldInput, fieldRead, rteSync, EXT). */
(function () {
  const tplFor = (a, fid) => (a.templates || []).filter((t) => t.formId === fid);
  const pdfUrl = (a, fid, rid, t) => `/api/apps/${encodeURIComponent(a.id)}/forms/${encodeURIComponent(fid)}/records/${encodeURIComponent(rid)}/pdf${t && t !== 'default' ? '?template=' + encodeURIComponent(t) : ''}`;

  // ---------- record dialog: PDF (choose a template when there are some) and Print ----------
  window.recordActions = (a, fid, rid) => {
    if (!rid) return '';
    const print = `<button class="sm" onclick="printRecord()">${t('Print')}</button>`;
    if (!API) return print;
    const ts = tplFor(a, fid);
    const pdf = ts.length
      ? `<select class="sm" style="width:auto;padding:3px 6px" aria-label="Download as PDF" onchange="if(this.value)recPdf('${fid}','${rid}',this.value);this.value=''"><option value="">PDF…</option><option value="default">Standard layout</option>${ts.map((t) => `<option value="${esc(t.id)}">${esc(t.name)}</option>`).join('')}</select>`
      : `<button class="sm" onclick="recPdf('${fid}','${rid}')">PDF</button>`;
    return pdf + print;
  };
  window.recPdf = (fid, rid, t) => window.open(pdfUrl(app(), fid, rid, t), '_blank', 'noopener');
  window.printRecord = () => {
    document.body.classList.add('print-modal');
    const done = () => { document.body.classList.remove('print-modal'); removeEventListener('afterprint', done); };
    addEventListener('afterprint', done); window.print(); setTimeout(done, 500);
  };

  // ---------- reports: PDF of the matching records, and Print ----------
  window.reportActions = (a, r) => `${API ? `<button onclick="reportPdf('${r.id}')">PDF</button>` : ''}<button onclick="window.print()">${t('Print')}</button>`;
  window.reportPdf = async (rid) => {
    const a = app(), r = a.reports.find((x) => x.id === rid), f = viewForm(a, form(a, r.formId));
    const body = { title: r.name, columns: r.type === 'table' ? r.columns : null, filters: bigServerConds(f, r.filters || r.filter),
      quick: bigServerConds(f, { match: 'all', rules: quickRules(f, r) }), search: V.q || '', sort: V.sort ? { field: V.sort[0], dir: V.sort[1] } : null };
    toast('Preparing PDF…');
    try {
      const res = await fetch(`/api/apps/${encodeURIComponent(a.id)}/forms/${encodeURIComponent(f.id)}/pdf-table`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || 'Could not make the PDF');
      const u = URL.createObjectURL(await res.blob()), l = document.createElement('a');
      l.href = u; l.download = (r.name || 'report').replace(/[^\w .-]+/g, '_') + '.pdf'; document.body.appendChild(l); l.click(); l.remove();
      setTimeout(() => URL.revokeObjectURL(u), 5000); toast('PDF downloaded');
    } catch (e) { toast(e.message); }
  };

  // ---------- email action: attach the record as a PDF ----------
  window.attachPdfSelect = (P, i, ac, a, f) => (!f ? '' : `<label class="row" style="margin-top:6px;gap:6px"><span class="muted">Attach the record as a PDF</span>
    <select style="width:auto" onchange="${P}[${i}].attachPdf=this.value||undefined"><option value="">No attachment</option><option value="default" ${ac.attachPdf === 'default' ? 'selected' : ''}>Standard layout</option>${tplFor(a, f.id).map((t) => `<option value="${esc(t.id)}" ${ac.attachPdf === t.id ? 'selected' : ''}>${esc(t.name)}</option>`).join('')}</select></label>
    ${ac.attachPdf ? '<small class="muted" style="display:block">The PDF shows every field of the record – including ones hidden from some users – to the recipients above.</small>' : ''}`);

  // ---------- Build → Record templates ----------
  let TE = null;
  function renderTemplates(a) {
    const list = a.templates || [];
    return `<div class="top"><h1>Record templates</h1><button class="primary" onclick="teOpen()">+ New template</button></div>
      <p class="muted" style="margin-top:-8px">Layouts for PDFs of single records – invoices, certificates, receipts. People pick one from the record’s PDF button, and email actions can attach one.</p>
      <div class="grid">${list.map((t, i) => `<div class="card"><b>${esc(t.name)}</b><div class="muted">${esc(form(a, t.formId)?.name || '(form deleted)')} · ${t.pageSize || 'A4'}${t.landscape ? ' landscape' : ''}</div>
        <div class="row" style="margin-top:8px"><button class="sm" onclick="teOpen(${i})">Edit</button><button class="sm danger" onclick="teDelete(${i})">Delete</button></div></div>`).join('') || '<div class="card muted">No templates yet. Without one, PDFs use the standard layout (every field in a table).</div>'}</div>`;
  }
  window.teOpen = (i) => {
    const a = app(); if (!a.forms.length) return toast('Create a form first');
    const f0 = a.forms[0];
    TE = i != null ? { ...JSON.parse(JSON.stringify(a.templates[i])), i } : { id: uid(), name: '', formId: f0.id, title: f0.fields[0] ? `${f0.name} {{${f0.fields[0].name}}}` : f0.name, body: '<p>{{_all}}</p>', pageSize: 'A4', landscape: false, i: null };
    teDraw();
  };
  function teRead() {
    const m = document.getElementById('modal'); if (!m || !TE) return;
    TE.name = m.querySelector('#te_name').value.trim(); TE.title = m.querySelector('#te_title').value;
    TE.pageSize = m.querySelector('#te_size').value; TE.landscape = m.querySelector('#te_land').checked;
    TE.body = fieldRead({ type: 'richtext', name: 'te_body' }, m) || '';
  }
  function teDraw() {
    const a = app(), f = form(a, TE.formId) || a.forms[0];
    const ph = [...f.fields.map((x) => [x.name, x.label]), ['_all', 'All fields (table)'], ['_app', 'App name'], ['_form', 'Form name'], ['_date', 'Today'], ['_id', 'Record id']];
    modal(`<h3>${TE.i != null ? 'Edit' : 'New'} record template</h3>
      <div class="row f"><label style="flex:2"><span class="muted">Name</span><input id="te_name" value="${esc(TE.name)}" placeholder="Invoice"></label>
        <label style="flex:1"><span class="muted">Form</span><select onchange="teForm(this.value)">${a.forms.map((o) => `<option value="${o.id}" ${o.id === f.id ? 'selected' : ''}>${esc(o.name)}</option>`).join('')}</select></label></div>
      <label class="f"><span>Heading</span><input id="te_title" value="${esc(TE.title)}" placeholder="Invoice {{Number}}"></label>
      <div class="row f"><label class="row" style="gap:4px"><span class="muted">Page</span><select id="te_size" style="width:auto">${['A4', 'Letter'].map((s) => `<option ${s === (TE.pageSize || 'A4') ? 'selected' : ''}>${s}</option>`).join('')}</select></label>
        <label class="row" style="gap:4px"><input type="checkbox" id="te_land" ${TE.landscape ? 'checked' : ''}> Landscape</label></div>
      <div class="f fx"><span>Body</span>${fieldInput(a, { type: 'richtext', name: 'te_body', label: 'Body' }, TE.body)}</div>
      <div class="muted" style="font-size:13px;margin:-4px 0 10px">Insert a value: ${ph.map(([k, l]) => `<button type="button" class="sm" title="${esc(l)}" onmousedown="event.preventDefault();teInsert('${esc(k)}')">{{${esc(k)}}}</button>`).join(' ')}
        <br>Subform, image and signature fields on a line of their own print as a table / picture.</div>
      <div class="row"><button class="primary" onclick="teSave()">Save</button><button onclick="tePreview()">Save & preview</button><button onclick="closeModal()">Cancel</button></div>`);
  }
  window.teForm = (fid) => { teRead(); TE.formId = fid; teDraw(); };
  window.teInsert = (k) => { const ed = document.querySelector('#modal .rte-ed'); if (!ed) return; ed.focus(); document.execCommand('insertText', false, `{{${k}}}`); rteSync(ed); };
  function teStore() {
    teRead(); if (!TE.name) { toast('Name the template'); return false; }
    const a = app(), list = a.templates ||= [], { i, ...t } = TE;
    if (i != null) list[i] = t; else { list.push(t); TE.i = list.length - 1; }
    save(); return true;
  }
  window.teSave = () => { if (!teStore()) return; closeModal(); TE = null; render(); toast('Template saved'); };
  window.tePreview = async () => {
    if (!teStore()) return;
    const a = app(), t = a.templates[TE.i];
    try {
      await chain;                                          // the template must reach the server first
      const r = await call('POST', `api/apps/${encodeURIComponent(a.id)}/forms/${encodeURIComponent(t.formId)}/query`, { limit: 1, sort: null });
      if (!r.records.length) return toast('Add a record to this form to preview the template');
      window.open(pdfUrl(a, t.formId, r.records[0].id, t.id), '_blank', 'noopener');
    } catch (e) { toast(e.message); }
  };
  window.teDelete = (i) => {
    const a = app(), t = a.templates[i]; if (!confirm(`Delete the template "${t.name}"? Email actions that attach it will send the standard layout instead.`)) return;
    a.templates.splice(i, 1);
    for (const w of a.workflows || []) for (const ac of w.actions || []) if (ac.attachPdf === t.id) ac.attachPdf = 'default';
    save(); render();
  };
  EXT.appPages.templates = renderTemplates;
  EXT.appLinks.push({ sec: 'templates', label: 'Record templates', api: true });
})();
