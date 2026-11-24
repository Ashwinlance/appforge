/* AppForge – inputs and display for the extra field types (#34): file, image, subform, rich text, signature, address.
   The server checks every value (lib/fields.js); this file only builds the widgets.
   Uses the main page's globals (TYPES, esc, uid, ident, toast, save, render, curField, app, V, API, AFRich, AFFormula). */
(function () {
  Object.assign(TYPES, { file: 'File upload', image: 'Image', subform: 'Subform (line items)', richtext: 'Rich text', signature: 'Signature', address: 'Address' });
  const EXTF = new Set(['file', 'image', 'subform', 'richtext', 'signature', 'address']);
  window.EXTF = EXTF;
  const SUB_TYPES = { text: 'Single line', number: 'Number', decimal: 'Decimal', currency: 'Currency', date: 'Date', email: 'Email', dropdown: 'Dropdown', checkbox: 'Checkbox', formula: 'Formula' };
  const ADDR = [['street', 'Street address'], ['city', 'City'], ['state', 'State / region'], ['postal', 'Postal code'], ['country', 'Country']];   // labels shown through t()
  const json = (v) => esc(JSON.stringify(v ?? ''));
  const size = (n) => (n >= 1048576 ? (n / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(n / 1024)) + ' KB');
  const fileUrl = (v) => `/api/files/${encodeURIComponent(v.id)}`;
  const uploadApp = () => (/^\/portal\//.test(location.pathname) && typeof PT !== 'undefined' ? PT.appId : V.appId);

  // ---------- inputs ----------
  function filePreview(kind, v) {
    if (!v || !v.id) return `<span class="muted">${t('No file')}</span>`;
    const link = `<a href="${fileUrl(v)}" target="_blank" rel="noopener">${esc(v.name)}</a> <span class="muted">${size(v.size)}</span>`;
    return `${kind === 'image' ? `<img src="${fileUrl(v)}" alt="${esc(v.name)}" style="max-height:120px;max-width:100%;border-radius:6px;display:block;margin-bottom:4px">` : '📎 '}${link}
      <button type="button" class="sm" onclick="fuClear(this)">${t('Remove')}</button>`;
  }
  function subInput(s, v) {
    const a = `data-sub="${esc(s.name)}"`;
    switch (s.type) {
      case 'number': return `<input type="number" step="1" ${a} value="${esc(v)}" style="min-width:70px">`;
      case 'decimal': case 'currency': return `<input type="number" step="0.01" ${a} value="${esc(v)}" style="min-width:80px">`;
      case 'date': return `<input type="date" ${a} value="${esc(v)}">`;
      case 'email': return `<input type="email" ${a} value="${esc(v)}">`;
      case 'checkbox': return `<input type="checkbox" ${a} ${v === true ? 'checked' : ''}>`;
      case 'dropdown': return `<select ${a}><option value="">–</option>${(s.options || []).map((o) => `<option ${o == v ? 'selected' : ''}>${esc(o)}</option>`).join('')}</select>`;
      case 'formula': return `<span data-subf="${esc(s.name)}" class="muted">${esc(v ?? '')}</span>`;
      default: return `<input ${a} value="${esc(v)}" style="min-width:120px">`;
    }
  }
  const subRow = (subs, row) => `<tr data-id="${esc(row._id || uid())}">${subs.map((s) => `<td>${subInput(s, row[s.name] ?? '')}</td>`).join('')}<td><button type="button" class="sm danger" aria-label="Remove row" onclick="sfDel(this)">✕</button></td></tr>`;
  window.fieldInput = (a, x, v) => {
    const n = `name="${esc(x.name)}"`;
    switch (x.type) {
      case 'file': case 'image':
        if (!API) return '<span class="muted">File uploads need the AppForge server.</span>';
        return `<div class="fu" data-kind="${x.type}"><input type="hidden" ${n} value="${json(v && v.id ? v : '')}"><div class="fu-cur" style="margin-bottom:6px">${filePreview(x.type, v)}</div>
          <input type="file" ${x.type === 'image' ? 'accept="image/png,image/jpeg,image/gif,image/webp"' : ''} onchange="fuPick(this)" aria-label="Choose ${esc(x.label)}"></div>`;
      case 'richtext':
        return `<div class="rte" style="border:1px solid var(--line);border-radius:6px;background:var(--panel)">
          <div class="row" style="gap:4px;padding:4px;border-bottom:1px solid var(--line)" role="toolbar" aria-label="Formatting">
            ${[['bold', '<b>B</b>', 'Bold'], ['italic', '<i>I</i>', 'Italic'], ['underline', '<u>U</u>', 'Underline'], ['insertUnorderedList', '• List', 'Bulleted list'], ['insertOrderedList', '1. List', 'Numbered list'], ['h3', 'Heading', 'Heading'], ['link', 'Link', 'Link'], ['removeFormat', 'Clear', 'Clear formatting']]
              .map(([c, l, t]) => `<button type="button" class="sm" title="${t}" aria-label="${t}" onmousedown="event.preventDefault()" onclick="rteCmd(this,'${c}')">${l}</button>`).join('')}</div>
          <div class="rte-ed" contenteditable="true" tabindex="0" role="textbox" aria-multiline="true" aria-label="${esc(x.label)}" style="min-height:90px;padding:8px 10px;outline:none" oninput="rteSync(this)" onpaste="rtePaste(event,this)" ondrop="rtePaste(event,this)">${AFRich.sanitize(v || '')}</div>
          <input type="hidden" ${n} value="${esc(v || '')}"></div>`;
      case 'signature':
        return `<div class="sig"><input type="hidden" ${n} value="${esc(v || '')}">
          ${v ? `<div class="sig-cur"><img src="${esc(v)}" alt="Signature" style="max-height:120px;max-width:100%;background:#fff;border-radius:6px;display:block"></div>` : ''}
          <canvas width="600" height="180" style="${v ? 'display:none;' : ''}width:100%;max-width:600px;height:150px;border:1px dashed var(--line);border-radius:6px;background:#fff;touch-action:none;cursor:crosshair"
            aria-label="Signature pad" onpointerdown="sigDown(event,this)" onpointermove="sigMove(event,this)" onpointerup="sigUp(this)" onpointerleave="sigUp(this)"></canvas>
          <div class="row" style="margin-top:4px"><button type="button" class="sm" onclick="sigClear(this)">${v ? t('Sign again') : t('Clear')}</button><span class="muted">${t('Sign with a mouse, pen or finger')}</span></div></div>`;
      case 'address': {
        const o = v && typeof v === 'object' ? v : {};
        const inp = ([k, l]) => `<input data-k="${k}" placeholder="${t(l)}" aria-label="${esc(x.label)}: ${t(l)}" value="${esc(o[k] || '')}" autocomplete="${{ street: 'street-address', city: 'address-level2', state: 'address-level1', postal: 'postal-code', country: 'country-name' }[k]}">`;
        return `<div class="addr" style="display:grid;gap:6px"><input type="hidden" ${n} value="">${inp(ADDR[0])}
          <div class="row" style="flex-wrap:nowrap">${inp(ADDR[1])}${inp(ADDR[2])}</div><div class="row" style="flex-wrap:nowrap">${inp(ADDR[3])}${inp(ADDR[4])}</div></div>`;
      }
      case 'subform': {
        const subs = x.subFields || [], rows = Array.isArray(v) ? v : [];
        return `<div class="subf" data-subs="${json(subs)}"><input type="hidden" ${n} value="">
          <div class="tablewrap"><table><thead><tr>${subs.map((s) => `<th style="cursor:default">${esc(s.label)}${s.required ? ' <span class="req">*</span>' : ''}</th>`).join('')}<th></th></tr></thead>
          <tbody oninput="sfCalc(this.closest('.subf'))" onchange="sfCalc(this.closest('.subf'))">${rows.map((r) => subRow(subs, r)).join('')}</tbody></table></div>
          <button type="button" class="sm" onclick="sfAdd(this)">${t('+ Add row')}</button></div>`;
      }
    }
    return '';
  };

  // ---------- reading a form ----------
  function subRows(box) {
    const subs = JSON.parse(box.dataset.subs || '[]');
    return [...box.querySelectorAll('tbody tr')].map((tr) => {
      const row = { _id: tr.dataset.id };
      for (const s of subs) {
        if (s.type === 'formula') continue;
        const el = tr.querySelector(`[data-sub="${CSS.escape(s.name)}"]`); if (!el) continue;
        let v = s.type === 'checkbox' ? el.checked : el.value.trim();
        if (['number', 'decimal', 'currency'].includes(s.type) && v !== '') v = Number(v);
        if (v !== '' && v !== false) row[s.name] = v;
      }
      const vals = { ...row };
      for (const s of subs) if (s.type === 'formula' && s.formula) row[s.name] = vals[s.name] = AFFormula.evaluate(s.formula, vals);
      return row;
    }).filter((r) => Object.keys(r).some((k) => k !== '_id' && !subs.find((s) => s.name === k && s.type === 'formula')));
  }
  window.fieldRead = (x, el) => {
    const h = el.querySelector(`[name="${CSS.escape(x.name)}"]`); if (!h) return '';
    switch (x.type) {
      case 'file': case 'image': try { return JSON.parse(h.value || '""'); } catch { return ''; }
      case 'richtext': { const ed = h.closest('.rte').querySelector('.rte-ed'); const html = AFRich.sanitize(ed.innerHTML); return AFRich.toText(html) || /<(ul|ol|li)/.test(html) ? html : ''; }
      case 'signature': return h.value || '';
      case 'address': { const o = {}; for (const i of h.closest('.addr').querySelectorAll('[data-k]')) if (i.value.trim()) o[i.dataset.k] = i.value.trim(); return Object.keys(o).length ? o : ''; }
      case 'subform': return subRows(h.closest('.subf'));
    }
    return '';
  };

  // ---------- display ----------
  window.fieldText = (x, v) => {
    if (v == null || v === '') return '';
    switch (x.type) {
      case 'file': case 'image': return v.name || '';
      case 'richtext': return AFRich.toText(v);
      case 'signature': return 'Signed';
      case 'address': return ADDR.map(([k]) => v[k]).filter(Boolean).join(', ');
      case 'subform': return (Array.isArray(v) ? v : []).map((r) => (x.subFields || []).filter((s) => r[s.name] !== undefined && r[s.name] !== '').map((s) => `${s.label}: ${r[s.name]}`).join(', ')).join(' | ');
    }
    return String(v);
  };
  window.fieldDisplay = (a, x, v, full) => {
    if (v == null || v === '') return '';
    switch (x.type) {
      case 'file': return v.id ? `<a href="${fileUrl(v)}" target="_blank" rel="noopener" onclick="event.stopPropagation()">📎 ${esc(v.name)}</a>${full ? ` <span class="muted">${size(v.size)}</span>` : ''}` : '';
      case 'image': return v.id ? `<a href="${fileUrl(v)}" target="_blank" rel="noopener" onclick="event.stopPropagation()"><img src="${fileUrl(v)}" alt="${esc(v.name)}" loading="lazy" style="max-height:${full ? 240 : 40}px;max-width:${full ? '100%' : '80px'};border-radius:4px;vertical-align:middle"></a>` : '';
      case 'signature': return /^data:image\/png;base64,/.test(v) ? `<img src="${esc(v)}" alt="Signature" style="max-height:${full ? 120 : 36}px;max-width:100%;background:#fff;border-radius:4px;vertical-align:middle">` : '';
      case 'richtext': { if (full) return `<div class="rt">${AFRich.sanitize(v)}</div>`; const t = AFRich.toText(v); return esc(t.length > 80 ? t.slice(0, 80) + '…' : t); }
      case 'address': return ADDR.map(([k]) => v[k]).filter(Boolean).map(esc).join(full ? '<br>' : ', ');
      case 'subform': {
        const rows = Array.isArray(v) ? v : [], subs = x.subFields || [];
        if (!full) return `${rows.length} row${rows.length === 1 ? '' : 's'}`;
        const cell = (s, val) => (val == null || val === '' ? '' : s.type === 'checkbox' ? (val ? '✓' : '') : s.type === 'currency' ? esc(fmtMoney(val, a)) : esc(val));
        return rows.length ? `<div class="tablewrap"><table><thead><tr>${subs.map((s) => `<th style="cursor:default">${esc(s.label)}</th>`).join('')}</tr></thead><tbody>${rows.map((r) => `<tr>${subs.map((s) => `<td>${cell(s, r[s.name])}</td>`).join('')}</tr>`).join('')}</tbody></table></div>` : '<span class="muted">No rows</span>';
      }
    }
    return esc(v);
  };

  // ---------- widget handlers ----------
  window.fuPick = async (inp) => {
    const file = inp.files[0]; if (!file) return;
    const box = inp.closest('.fu'), cur = box.querySelector('.fu-cur'), h = box.querySelector('input[type=hidden]');
    if (box.dataset.kind === 'image' && !/^image\/(png|jpeg|gif|webp)$/.test(file.type)) { inp.value = ''; return toast('Choose a PNG, JPEG, GIF or WebP image'); }
    cur.innerHTML = `<span class="muted">Uploading ${esc(file.name)}…</span>`; inp.disabled = true;
    try {
      const r = await fetch(`/api/apps/${encodeURIComponent(uploadApp())}/files?name=${encodeURIComponent(file.name)}`, { method: 'POST', headers: { 'Content-Type': file.type || 'application/octet-stream' }, body: file });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error || 'Upload failed');
      if (box.dataset.kind === 'image' && j.kind !== 'image') throw new Error('That file is not a PNG, JPEG, GIF or WebP image');
      h.value = JSON.stringify(j); cur.innerHTML = filePreview(box.dataset.kind, j);
    } catch (e) { toast(e.message); let v = ''; try { v = JSON.parse(h.value || '""'); } catch {} cur.innerHTML = filePreview(box.dataset.kind, v); }
    finally { inp.disabled = false; inp.value = ''; }
  };
  window.fuClear = (btn) => { const box = btn.closest('.fu'); box.querySelector('input[type=hidden]').value = '""'; box.querySelector('.fu-cur').innerHTML = filePreview(box.dataset.kind, ''); };

  window.rteSync = (ed) => { ed.closest('.rte').querySelector('input[type=hidden]').value = AFRich.sanitize(ed.innerHTML); };
  // Remember each editor's last selection: a toolbar button reached with the keyboard takes the focus (and the
  // selection) away from the editor, so it is put back before formatting.
  document.addEventListener('selectionchange', () => {
    const sel = getSelection(); if (!sel.rangeCount) return;
    const ed = sel.anchorNode && (sel.anchorNode.nodeType === 1 ? sel.anchorNode : sel.anchorNode.parentElement)?.closest?.('.rte-ed');
    if (ed) ed._range = sel.getRangeAt(0).cloneRange();
  });
  window.rteCmd = (btn, c) => {
    const ed = btn.closest('.rte').querySelector('.rte-ed'), r = ed._range; ed.focus();
    if (r && ed.contains(r.commonAncestorContainer)) { const sel = getSelection(); sel.removeAllRanges(); sel.addRange(r); }
    if (c === 'h3') document.execCommand('formatBlock', false, 'h3');
    else if (c === 'link') { const u = prompt('Link address (https://…)'); if (!u) return; if (!/^(https?:\/\/|mailto:)/i.test(u.trim())) return toast('Links must start with https://, http:// or mailto:'); document.execCommand('createLink', false, u.trim()); }
    else document.execCommand(c, false);
    rteSync(ed);
  };
  // Pasted or dropped content is cleaned before it enters the editor (so nothing in it can run, even locally).
  window.rtePaste = (e, ed) => {
    e.preventDefault();
    const dt = e.clipboardData || e.dataTransfer; if (!dt) return;
    if (e.type === 'drop' && document.caretRangeFromPoint) { const r = document.caretRangeFromPoint(e.clientX, e.clientY); if (r) { const s = getSelection(); s.removeAllRanges(); s.addRange(r); } }
    const html = dt.getData('text/html'), txt = dt.getData('text/plain');
    document.execCommand('insertHTML', false, html ? AFRich.sanitize(html) : esc(txt).replace(/\n/g, '<br>'));
    rteSync(ed);
  };

  let drawing = null;
  const pt = (e, c) => { const r = c.getBoundingClientRect(); return [(e.clientX - r.left) * (c.width / r.width), (e.clientY - r.top) * (c.height / r.height)]; };
  window.sigDown = (e, c) => {
    e.preventDefault(); c.setPointerCapture?.(e.pointerId);
    const g = c.getContext('2d');
    if (!c.dataset.ready) { g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); c.dataset.ready = '1'; }
    g.strokeStyle = '#111'; g.lineWidth = 2.5; g.lineCap = g.lineJoin = 'round';
    const [x, y] = pt(e, c); g.beginPath(); g.moveTo(x, y); drawing = c; c.dataset.drawn = '1';
  };
  window.sigMove = (e, c) => { if (drawing !== c) return; const [x, y] = pt(e, c), g = c.getContext('2d'); g.lineTo(x, y); g.stroke(); };
  window.sigUp = (c) => { if (drawing !== c) return; drawing = null; c.closest('.sig').querySelector('input[type=hidden]').value = c.toDataURL('image/png'); };
  window.sigClear = (btn) => {
    const box = btn.closest('.sig'), c = box.querySelector('canvas');
    box.querySelector('.sig-cur')?.remove(); c.style.display = ''; btn.textContent = 'Clear';
    const g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); c.dataset.ready = '1'; delete c.dataset.drawn;
    box.querySelector('input[type=hidden]').value = '';
  };

  window.sfAdd = (btn) => { const box = btn.closest('.subf'); box.querySelector('tbody').insertAdjacentHTML('beforeend', subRow(JSON.parse(box.dataset.subs || '[]'), {})); box.querySelector('tbody tr:last-child input, tbody tr:last-child select')?.focus(); };
  window.sfDel = (btn) => { const box = btn.closest('.subf'); btn.closest('tr').remove(); sfCalc(box); };
  window.sfCalc = (box) => {
    const subs = JSON.parse(box.dataset.subs || '[]'), f = subs.filter((s) => s.type === 'formula' && s.formula); if (!f.length) return;
    const rows = subRows(box), trs = [...box.querySelectorAll('tbody tr')];
    for (const tr of trs) { const row = rows.find((r) => r._id === tr.dataset.id) || {}; for (const s of f) { const el = tr.querySelector(`[data-subf="${CSS.escape(s.name)}"]`); if (el) el.textContent = row[s.name] ?? ''; } }
  };

  // ---------- form builder: sub-fields of a subform ----------
  window.subformDefaults = () => [{ id: uid(), type: 'text', label: 'Item', name: 'Item', required: true }, { id: uid(), type: 'number', label: 'Qty', name: 'Qty' },
    { id: uid(), type: 'currency', label: 'Rate', name: 'Rate' }, { id: uid(), type: 'formula', label: 'Amount', name: 'Amount', formula: 'Qty * Rate' }];
  window.subformProps = (x) => {
    const subs = x.subFields ||= [];
    return `<div class="f"><span style="font-weight:600;display:block;margin-bottom:4px">Columns</span>
      ${subs.map((s, i) => `<div class="card" style="padding:8px;margin-bottom:6px">
        <div class="row" style="flex-wrap:nowrap"><input value="${esc(s.label)}" aria-label="Column label" onchange="sfSet(${i},'label',this.value)" style="flex:1">
          <select style="width:auto" aria-label="Column type" onchange="sfSet(${i},'type',this.value)">${Object.entries(SUB_TYPES).map(([k, l]) => `<option value="${k}" ${k === s.type ? 'selected' : ''}>${l}</option>`).join('')}</select>
          <button class="sm" aria-label="Move up" onclick="sfMove(${i},-1)">↑</button><button class="sm danger" aria-label="Remove column" onclick="sfRemove(${i})">✕</button></div>
        <div class="muted" style="font-size:12px;margin-top:4px">Link name <code>${esc(s.name)}</code>${s.type !== 'formula' ? ` · <label style="display:inline-flex;gap:4px;align-items:center"><input type="checkbox" ${s.required ? 'checked' : ''} onchange="sfSet(${i},'required',this.checked)"> Mandatory</label>` : ''}</div>
        ${s.type === 'dropdown' ? `<textarea style="margin-top:4px;min-height:50px" placeholder="Choices, one per line" onchange="sfSet(${i},'options',this.value)">${esc((s.options || []).join('\n'))}</textarea>` : ''}
        ${s.type === 'formula' ? `<input style="margin-top:4px" placeholder="Qty * Rate" value="${esc(s.formula || '')}" onchange="sfSet(${i},'formula',this.value)">` : ''}</div>`).join('')}
      <button class="sm" onclick="sfNew()">+ Add column</button>
      <small class="muted" style="display:block;margin-top:6px">Use the rows in the form's formulas: <code>SUMOF(${esc(x.name)}, "Amount")</code>, <code>COUNTOF(${esc(x.name)})</code>.</small></div>`;
  };
  const sub = () => { const [, x] = curField(); return x.subFields ||= []; };
  window.sfSet = (i, k, v) => {
    const s = sub()[i];
    if (k === 'options') v = v.split('\n').map((t) => t.trim()).filter(Boolean);
    if (k === 'formula') { const err = AFFormula.check(v); if (err) { toast(err); return render(); } }
    s[k] = v; if (k === 'type' && v === 'dropdown' && !s.options) s.options = ['Option 1', 'Option 2'];
    save(); render();
  };
  window.sfNew = () => { const list = sub(); let name = 'Column', n = 1; while (list.some((s) => s.name === name)) name = 'Column_' + (++n); list.push({ id: uid(), type: 'text', label: name.replace('_', ' '), name }); save(); render(); };
  window.sfRemove = (i) => { const list = sub(); if (!confirm(`Remove the column "${list[i].label}"? Its values in existing rows are dropped when those records are saved.`)) return; list.splice(i, 1); save(); render(); };
  window.sfMove = (i, d) => { const list = sub(), j = i + d; if (j < 0 || j >= list.length) return; [list[i], list[j]] = [list[j], list[i]]; save(); render(); };
})();
