/* AppForge – large forms in the browser (#45).
   Forms with more records than the server's LARGE_FORM_THRESHOLD arrive without records (app.large[formId]).
   Their reports, KPIs, lookups, CSV export/import and record edits go to the server (lib/query.js and the REST API)
   instead of using a.records. Small forms are untouched.
   Uses the main page's globals (app, form, V, call, render, esc, toast, closeModal, viewForm, mayDo, condsOf, quickRules,
   dateRange, periodRange, ftype, NUMF, display, recTitle, fmtNum, aggLabel, apBadge, chartBody, qfFields, quickBar,
   describeConds, canBuild, parseCSV, download, validate, ME, EXT). */
(function () {
  const isBig = (a, fid) => !!(a && a.large && a.large[fid]);
  window.isBig = isBig;
  const base = (a, fid) => `api/apps/${encodeURIComponent(a.id)}/forms/${encodeURIComponent(fid)}`;

  // ---------- query cache: render() is synchronous, so queries are fetched, cached and the page re-rendered ----------
  const BQ = new Map();          // key -> {data, err}
  const BIGREC = new Map();      // record id -> record (from the latest pages), for the edit dialog
  let rerenderTimer = null;
  function rerender() {
    if (document.getElementById('modal')) return;              // don't disturb an open dialog; data shows next time
    clearTimeout(rerenderTimer);
    rerenderTimer = setTimeout(() => {
      const act = document.activeElement, sel = act && act.matches?.('main .top input') ? [act.selectionStart, act.selectionEnd] : null;
      render();
      if (sel) { const s = document.querySelector('main .top input'); if (s) { s.focus(); try { s.setSelectionRange(...sel); } catch {} } }
    }, 0);
  }
  function bq(a, fid, body) {
    const key = a.id + '|' + fid + '|' + JSON.stringify(body);
    const hit = BQ.get(key);
    if (hit) return hit;
    const entry = { data: null, err: null };
    BQ.set(key, entry);
    call('POST', base(a, fid) + '/query', body).then((d) => {
      entry.data = d;
      for (const r of d.records || []) BIGREC.set(r.id, { ...r, formId: fid });
      for (const g of d.groups || []) for (const r of g.records || []) BIGREC.set(r.id, { ...r, formId: fid });
      for (const [f, m] of Object.entries(d.titles || {})) Object.assign(TITLES[f] ||= {}, m);
    }).catch((e) => { entry.err = e.message; }).finally(rerender);
    if (BQ.size > 300) BQ.delete(BQ.keys().next().value);
    return entry;
  }
  const bigChanged = () => { BQ.clear(); };
  window.bigChanged = bigChanged;
  const pending = (e) => (e.err ? `<div class="card req">${esc(e.err)}</div>` : `<div class="card muted">${t('Loading…')}</div>`);

  // ---------- record titles for lookups into big forms ----------
  const TITLES = {}; const want = {}; let titleTimer = null;
  window.bigTitle = (fid, id) => {
    const t = TITLES[fid]?.[id];
    if (t !== undefined) return t;
    if (!id) return '';
    (want[fid] ||= new Set()).add(id);
    clearTimeout(titleTimer);
    titleTimer = setTimeout(async () => {
      const a = app(); if (!a) return;
      for (const [f, ids] of Object.entries(want)) {
        const list = [...ids]; delete want[f];
        for (let i = 0; i < list.length; i += 200) {
          const chunk = list.slice(i, i + 200);
          try { const r = await call('GET', `${base(a, f)}/titles?ids=${chunk.map(encodeURIComponent).join(',')}`); const m = TITLES[f] ||= {}; for (const id of chunk) m[id] = ''; for (const it of r.items) m[it.id] = it.title; } catch {}
        }
      }
      rerender();
    }, 30);
    return '';
  };

  // ---------- filters: the browser's model → the server's (date periods become date ranges in this time zone) ----------
  const ymd = (ms) => { if (!Number.isFinite(ms)) return null; const d = new Date(ms), p = (n) => String(n).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`; };
  function serverConds(f, conds) {
    const c = condsOf(conds); if (!c || !c.rules.length) return null;
    return { match: c.match, rules: c.rules.map((r) => {
      const x = f.fields.find((y) => y.name === r.field);
      if (!x || ftype(x) !== 'date' || ['empty', 'not empty'].includes(r.op)) return r;
      let op = r.op; if (['>', '<', '>=', '<='].includes(op)) op = op[0] === '>' ? 'after' : 'before';
      const [s, e] = dateRange(op, r.value, r.value2);
      return { field: r.field, op: 'range', value: ymd(s), value2: ymd(e) };
    }) };
  }
  window.bigServerConds = serverConds;
  // A server query for a report's records plus extras (limit, group, aggregate, extra conditions) – used by report types (#35).
  window.bigQuery = (a, f, r, extra) => bq(a, f.id, { ...reportBody(f, r), limit: 0, ...extra });
  const reportBody = (f, r) => ({ filters: serverConds(f, r.filters || r.filter), quick: serverConds(f, { match: 'all', rules: quickRules(f, r) }), search: V.q || '' });

  // ---------- reports ----------
  const PAGE_SIZES = [25, 50, 100, 200];
  function bigReport(a, r) {
    const f = viewForm(a, form(a, r.formId));
    const saved = describeConds(a, f, r.filters || r.filter);
    let body;
    if (r.type === 'kanban') body = bigKanban(a, f, r);
    else if (window.EXTR?.has(r.type)) body = extraReport(a, f, [], r);
    else if (r.type === 'chart') body = `<div class="card">${bigChart(a, f, r)}</div>`;
    else body = bigTable(a, f, r);
    return `<div class="top"><h1>${esc(r.name)}</h1>
      <input style="max-width:220px" placeholder="${t('Search…')}" aria-label="${t('Search…')}" value="${esc(V.q)}" oninput="bigSearch(this)">
      <button onclick="exportCSV('${r.id}')">${t('Export CSV')}</button>${window.reportActions ? reportActions(a, r) : ''}${mayDo(a, f.id, null, 'create') ? `<button onclick="importCSV('${f.id}')">${t('Import CSV')}</button>` : ''}
      ${canBuild() ? `<button onclick="reportModal('${r.id}')">Edit report</button><button class="danger" onclick="delReport('${r.id}')">Delete</button>` : ''}
      ${mayDo(a, f.id, null, 'create') ? `<button class="primary" onclick="recordModal('${f.id}')">${t('+ Add record')}</button>` : ''}</div>
      ${saved ? `<p class="muted" style="margin:-8px 0 10px">Showing records where ${esc(saved)}</p>` : ''}${quickBar(a, f, r)}${body}`;
  }
  window.bigReport = bigReport;
  // Typing in the search box: wait for a pause, re-run the query, keep the cursor in the box.
  let searchTimer = null;
  window.bigSearch = (inp) => {
    V.q = inp.value; V.bp = null; clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
      const sel = [inp.selectionStart, inp.selectionEnd]; render();
      const s = document.querySelector('main .top input'); if (s) { s.focus(); try { s.setSelectionRange(...sel); } catch {} }
    }, 300);
  };

  function bigTable(a, f, r) {
    const cols = r.columns?.length ? f.fields.filter((x) => r.columns.includes(x.name)) : f.fields;
    const pg = V.bp && V.bp.rid === r.id ? V.bp : { rid: r.id, page: 0, size: 50 };
    const numCols = cols.filter((x) => NUMF.includes(x.type) && x.type !== 'rating').map((x) => x.name);
    const e = bq(a, f.id, { ...reportBody(f, r), sort: V.sort ? { field: V.sort[0], dir: V.sort[1] } : null, limit: pg.size, offset: pg.page * pg.size, totals: numCols });
    if (!e.data) return pending(e);
    const d = e.data, list = d.records, pages = Math.max(1, Math.ceil(d.total / pg.size));
    const hasAp = (a.approvals || []).some((p) => p.formId === f.id) || list.some((rc) => rc.approval);
    const from = d.total ? pg.page * pg.size + 1 : 0, to = Math.min(d.total, (pg.page + 1) * pg.size);
    return `<div class="card tablewrap"><table><thead><tr>${cols.map((x) => `<th onclick="V.sort=['${x.name}',V.sort&&V.sort[0]==='${x.name}'?-V.sort[1]:1];V.bp=null;render()">${esc(x.label)}${V.sort && V.sort[0] === x.name ? (V.sort[1] > 0 ? ' ▲' : ' ▼') : ''}</th>`).join('')}${hasAp ? '<th>Approval</th>' : ''}<th></th></tr></thead>
      <tbody>${list.map((rc) => `<tr>${cols.map((x) => `<td>${display(a, x, rc.data[x.name])}</td>`).join('')}${hasAp ? `<td>${apBadge(rc.approval)}</td>` : ''}
        <td style="white-space:nowrap"><button class="sm" onclick="recordModal('${f.id}','${rc.id}')">${mayDo(a, f.id, rc, 'edit') ? t('Edit') : t('View')}</button> ${mayDo(a, f.id, null, 'create') ? `<button class="sm" onclick="dupRecord('${f.id}','${rc.id}')">${t('Copy')}</button>` : ''} ${mayDo(a, f.id, rc, 'delete') ? `<button class="sm danger" onclick="delRecord('${f.id}','${rc.id}')">${t('Delete')}</button>` : ''}</td></tr>`).join('')
        || `<tr><td colspan="${cols.length + 2}" class="muted">${t('No records match.')}</td></tr>`}</tbody>
      ${d.total && numCols.length ? `<tfoot><tr>${cols.map((x, i) => `<td style="font-weight:600;border-top:2px solid var(--line)">${d.totals?.[x.name] != null ? fmtNum(d.totals[x.name], null, f, x.name) : i === 0 ? 'Total' : ''}</td>`).join('')}${hasAp ? '<td></td>' : ''}<td></td></tr></tfoot>` : ''}</table>
      <div class="row" style="margin-top:8px"><span class="muted" style="flex:1">${t('{from}–{to} of {n} records', { from: from.toLocaleString(), to: to.toLocaleString(), n: d.total.toLocaleString() })}${d.total && numCols.length ? ' · totals cover all matching records' : ''}</span>
        <select style="width:auto" aria-label="Rows per page" onchange="V.bp={rid:'${r.id}',page:0,size:+this.value};render()">${PAGE_SIZES.map((n) => `<option ${n === pg.size ? 'selected' : ''}>${n}</option>`).join('')}</select>
        <button class="sm" ${pg.page ? '' : 'disabled'} onclick="V.bp={rid:'${r.id}',page:0,size:${pg.size}};render()" aria-label="First page">«</button>
        <button class="sm" ${pg.page ? '' : 'disabled'} onclick="V.bp={rid:'${r.id}',page:${pg.page - 1},size:${pg.size}};render()">${t('‹ Prev')}</button>
        <span class="muted">${t('Page {p} of {n}', { p: (pg.page + 1).toLocaleString(), n: pages.toLocaleString() })}</span>
        <button class="sm" ${pg.page < pages - 1 ? '' : 'disabled'} onclick="V.bp={rid:'${r.id}',page:${pg.page + 1},size:${pg.size}};render()">${t('Next ›')}</button>
        <button class="sm" ${pg.page < pages - 1 ? '' : 'disabled'} onclick="V.bp={rid:'${r.id}',page:${pages - 1},size:${pg.size}};render()" aria-label="Last page">»</button></div></div>`;
  }

  const PER_COLUMN = 50;
  function bigKanban(a, f, r) {
    const g = f.fields.find((x) => x.name === r.groupBy); if (!g) return '<div class="card muted">Pick a group-by field in Edit report.</div>';
    const e = bq(a, f.id, { ...reportBody(f, r), group: { field: g.name, perGroup: PER_COLUMN }, limit: 0 });
    if (!e.data) return pending(e);
    const groups = new Map(e.data.groups.map((x) => [x.key, x]));
    const cols = g.options ? [...g.options] : [...groups.keys()].filter((k) => k !== '');
    if (groups.has('') || [...groups.keys()].some((k) => !cols.includes(k))) cols.push('');
    const title = f.fields[0];
    return `<div class="kanban">${cols.map((c) => { const gr = groups.get(c) || { count: 0, records: [] };
      return `<div class="col" data-form="${f.id}" data-field="${esc(g.name)}" data-val="${esc(JSON.stringify(c))}" ondragover="event.preventDefault();this.classList.add('over')" ondragleave="this.classList.remove('over')" ondrop="this.classList.remove('over');moveCard(event,'${f.id}','${g.name}',${JSON.stringify(c).replace(/"/g, '&quot;')})">
      <b>${esc(c ? tl(a, c) : t('(none)'))}</b> <span class="muted">${gr.count.toLocaleString()}</span>
      ${(gr.records || []).map((rc) => `<div class="kcard" data-id="${rc.id}" draggable="${mayDo(a, f.id, rc, 'edit')}" ondragstart="event.dataTransfer.setData('id','${rc.id}')" onclick="recordModal('${f.id}','${rc.id}')">
        <b>${display(a, title, rc.data[title.name])}</b>${f.fields.slice(1, 4).filter((x) => x !== g).map((x) => `<div class="muted">${esc(x.label)}: ${display(a, x, rc.data[x.name])}</div>`).join('')}</div>`).join('')}
      ${gr.count > (gr.records || []).length ? `<div class="muted" style="margin-top:8px;font-size:12px">Showing ${(gr.records || []).length} of ${gr.count.toLocaleString()} – search or filter to narrow down</div>` : ''}</div>`; }).join('')}</div>`;
  }

  function groupVals(a, f, r, g, groups) {
    const isDate = ftype(g) === 'date', unit = r.dateGroup || 'month';
    const m = new Map();
    if (!isDate && g.options) for (const o of g.options) m.set(o, { key: o, count: 0, value: r.agg && r.agg !== 'count' && r.aggField ? (r.agg === 'sum' ? 0 : null) : 0 });
    for (const x of groups) m.set(x.key, x);
    let vals = [...m.values()].map((x) => [x.key, bucketLabel(g, x.key, unit) ?? (g.type === 'lookup' ? recTitle(a, g.lookupForm, x.key) : x.key), !r.agg || r.agg === 'count' || !r.aggField ? x.count : x.value]);
    if (isDate) vals.sort((p, q) => (p[0] === '' ? 1 : q[0] === '' ? -1 : p[0] < q[0] ? -1 : 1));
    if (r.sortBy === 'value') vals.sort((p, q) => (q[2] ?? -Infinity) - (p[2] ?? -Infinity));
    return vals;
  }
  function bigChart(a, f, r, extra) {
    const g = f.fields.find((x) => x.name === r.groupBy); if (!g) return '<div class="muted">Pick a group-by field in Edit report.</div>';
    const e = bq(a, f.id, { ...(extra || reportBody(f, r)), group: { field: g.name, unit: ftype(g) === 'date' ? r.dateGroup || 'month' : undefined, agg: r.agg, aggField: r.aggField }, limit: 0 });
    if (!e.data) return e.err ? `<div class="req">${esc(e.err)}</div>` : `<div class="muted">${t('Loading…')}</div>`;
    return chartBody(a, f, r, g, groupVals(a, f, r, g, e.data.groups), e.data.total);
  }

  // Dashboard widgets
  window.bigWidget = (a, r, i) => {
    const f = viewForm(a, form(a, r.formId)), body = { filters: serverConds(f, r.filters || r.filter), quick: null, search: '' };
    if (r.type === 'chart') return bigChart(a, f, r, body);
    const e = bq(a, f.id, { ...body, limit: 0 });
    return `${e.data ? e.data.total.toLocaleString() : '…'} records · <a href="#" onclick="V.qf=null;go({sec:'report',id:'${r.id}'});return false">open</a>`;
  };
  window.bigKpi = (a, w) => {
    const f = form(a, w.formId), filters = serverConds(f, w.filters);
    const q = (extra) => bq(a, f.id, { filters, quick: extra ? { match: 'all', rules: [extra] } : null, aggregate: { agg: w.agg, aggField: w.aggField }, limit: 0 });
    const all = q(null); if (!all.data) return { f, total: 0, value: null, loading: true };
    const out = { f, total: all.data.total };
    const val = (d) => (!w.agg || w.agg === 'count' || !w.aggField ? d.total : d.value);
    if (w.compare?.dateField && f.fields.some((x) => x.name === w.compare.dateField)) {
      const rng = (back) => { const [s, e] = periodRange(w.compare.period || 'month', back); return { field: w.compare.dateField, op: 'range', value: ymd(s), value2: ymd(e) }; };
      const cur = q(rng(0)), prev = q(rng(1));
      if (!cur.data || !prev.data) return { ...out, value: null, loading: true };
      out.value = val(cur.data); out.prev = val(prev.data);
      out.change = out.value != null && out.prev ? ((out.value - out.prev) / Math.abs(out.prev)) * 100 : null;
    } else out.value = val(all.data);
    return out;
  };

  // ---------- record writes go straight to the REST API ----------
  async function rest(method, url, body, okMsg) {
    try {
      const r = await call(method, url, body);
      bigChanged(); toast(r?.messages?.length ? r.messages.join(' · ') : okMsg); return r;
    } catch (e) { toast(e.message); bigChanged(); throw e; } finally { rerender(); }
  }
  window.bigRecord = (fid, id) => BIGREC.get(id) || null;
  window.bigSave = async (a, f, d, editId, formEl) => {
    try {
      if (editId) await rest('PATCH', `${base(a, f.id)}/records/${encodeURIComponent(editId)}`, { data: d }, 'Record updated');
      else await rest('POST', `${base(a, f.id)}/records`, { data: d }, 'Record added');
      closeModal(); if (!editId) formEl?.reset?.();
    } catch {}
  };
  window.bigDelete = (a, fid, id) => rest('DELETE', `${base(a, fid)}/records/${encodeURIComponent(id)}`, undefined, 'Record deleted').catch(() => {});
  window.bigDup = (a, fid, id) => { const r = BIGREC.get(id); if (r) rest('POST', `${base(a, fid)}/records`, { data: JSON.parse(JSON.stringify(r.data)) }, 'Record copied').catch(() => {}); };
  window.bigMove = (a, fid, field, val, id) => rest('PATCH', `${base(a, fid)}/records/${encodeURIComponent(id)}`, { data: { [field]: val } }, 'Record moved').catch(() => {});
  window.bigClear = (a, fid) => call('POST', `${base(a, fid)}/clear`).then((r) => { bigChanged(); return r; });

  // ---------- CSV ----------
  window.bigExportCSV = async (a, r) => {
    const f = viewForm(a, form(a, r.formId)), q = (s) => '"' + String(s ?? '').replace(/"/g, '""') + '"';
    const lines = [f.fields.map((x) => q(x.label)).join(',')];
    const body = { ...reportBody(f, r), sort: V.sort ? { field: V.sort[0], dir: V.sort[1] } : null };
    toast('Preparing export…');
    try {
      for (let offset = 0; ; offset += 5000) {
        const d = await call('POST', base(a, f.id) + '/query', { ...body, limit: 5000, offset });
        for (const [fid, m] of Object.entries(d.titles || {})) Object.assign(TITLES[fid] ||= {}, m);
        for (const rc of d.records) lines.push(f.fields.map((x) => q(window.EXTF?.has(x.type) ? fieldText(x, rc.data[x.name]) : x.type === 'lookup' ? recTitle(a, x.lookupForm, rc.data[x.name]) : [].concat(rc.data[x.name] ?? '').join('; '))).join(','));
        if (offset + 5000 >= d.total) break;
      }
      download(r.name + '.csv', lines.join('\n'), 'text/csv'); toast(`${(lines.length - 1).toLocaleString()} records exported`);
    } catch (e) { toast('Export failed: ' + e.message); }
  };
  window.bigImportCSV = async (a, f, text) => {
    const [hdr, ...data] = parseCSV(text); const map = hdr.map((h) => f.fields.find((x) => x.label === h.trim() || x.name === h.trim()));
    const recs = []; const skipped = [];
    data.forEach((r, ri) => {
      if (!r.some(Boolean)) return; const d = {}; let bad = '';
      map.forEach((x, j) => { if (!x || x.type === 'formula') return; let v = r[j];
        if (window.EXTF?.has(x.type)) { if (x.type === 'richtext' && v) d[x.name] = '<p>' + esc(v) + '</p>'; else if (x.type === 'address' && v) d[x.name] = { street: v }; return; }
        if (['number', 'decimal', 'currency', 'rating'].includes(x.type)) { if (v !== '' && Number.isNaN(Number(v))) bad = bad || x.label + ' must be a number'; v = v === '' ? '' : Number(v); }
        if (x.type === 'checkbox') v = /^(true|yes|1|✓)$/i.test(v);
        if (x.type === 'multiselect') v = v ? v.split(';').map((s) => s.trim()) : [];
        d[x.name] = v; });
      if (bad) skipped.push('row ' + (ri + 2) + ': ' + bad); else recs.push(d);
    });
    let created = 0, failed = 0; const firstErrs = [];
    toast(`Importing ${recs.length.toLocaleString()} records…`);
    for (let i = 0; i < recs.length; i += 2000) {
      try { const r = await call('POST', base(a, f.id) + '/records/bulk', { records: recs.slice(i, i + 2000), lookupByTitle: true }); created += r.created; failed += r.errorCount; for (const e of r.errors.slice(0, 3)) if (firstErrs.length < 3) firstErrs.push('row ' + (i + e.index + 2) + ': ' + e.error); }
      catch (e) { toast('Import stopped: ' + e.message); break; }
    }
    bigChanged(); rerender();
    const sk = [...skipped, ...firstErrs], n = skipped.length + failed;
    toast(`${created.toLocaleString()} records imported` + (n ? ` · ${n} skipped (${sk.slice(0, 3).join('; ')}${n > 3 ? '…' : ''})` : ''));
  };

  // ---------- lookup picker: search-as-you-type instead of a 100,000-option list ----------
  const CB = {}; let cbN = 0, findTimer = null;
  window.lookupPicker = (a, x, v, onPick) => {
    const id = 'lk' + (++cbN); if (onPick) CB[id] = onPick;
    const t = v ? bigTitle(x.lookupForm, v) : '';
    return `<span class="lkp" style="position:relative;display:block" data-form="${x.lookupForm}" id="${id}">
      ${onPick ? '' : `<input type="hidden" name="${esc(x.name)}" value="${esc(v || '')}">`}
      <input class="lkq" value="${esc(t)}" placeholder="Type to search ${esc(form(a, x.lookupForm)?.name || '')}…" autocomplete="off" role="combobox" aria-autocomplete="list" aria-expanded="false"
        oninput="lkFind(this)" onfocus="lkFind(this)" onkeydown="lkKey(event,this)" onblur="setTimeout(()=>lkClose(this),200)">
      <div class="lkres" role="listbox" hidden style="position:absolute;left:0;right:0;top:100%;z-index:9;background:var(--panel);border:1px solid var(--line);border-radius:6px;box-shadow:var(--shadow);max-height:240px;overflow:auto"></div></span>`;
  };
  window.lkFind = (inp) => {
    const box = inp.closest('.lkp'), hidden = box.querySelector('input[type=hidden]');
    if (hidden && inp.value !== inp.dataset.picked) hidden.value = '';            // typed text no longer matches the pick
    clearTimeout(findTimer);
    findTimer = setTimeout(async () => {
      const a = app(), res = box.querySelector('.lkres');
      try {
        const r = await call('GET', `${base(a, box.dataset.form)}/titles?q=${encodeURIComponent(inp.value)}&limit=20`);
        const m = TITLES[box.dataset.form] ||= {}; for (const it of r.items) m[it.id] = it.title;
        res.innerHTML = r.items.map((it, i) => `<div role="option" class="lkopt" data-id="${esc(it.id)}" tabindex="-1" style="padding:8px 10px;cursor:pointer${i ? ';border-top:1px solid var(--line)' : ''}" onmousedown="event.preventDefault();lkPick(this)">${esc(it.title)}</div>`).join('')
          + (r.total > r.items.length ? `<div class="muted" style="padding:6px 10px;font-size:12px">${(r.total - r.items.length).toLocaleString()} more – keep typing</div>` : '')
          || '<div class="muted" style="padding:8px 10px">No matches</div>';
        res.hidden = false; inp.setAttribute('aria-expanded', 'true');
      } catch (e) { res.innerHTML = `<div class="req" style="padding:8px">${esc(e.message)}</div>`; res.hidden = false; }
    }, 200);
  };
  window.lkPick = (opt) => {
    const box = opt.closest('.lkp'), inp = box.querySelector('.lkq'), hidden = box.querySelector('input[type=hidden]');
    const id = opt.dataset.id, title = opt.textContent;
    if (CB[box.id]) { CB[box.id](id, title); return; }
    hidden.value = id; inp.value = title; inp.dataset.picked = title; lkClose(inp);
  };
  window.lkKey = (e, inp) => {
    const res = inp.closest('.lkp').querySelector('.lkres'), opts = [...res.querySelectorAll('.lkopt')];
    const cur = opts.findIndex((o) => o.classList.contains('on'));
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); const n = opts[(cur + (e.key === 'ArrowDown' ? 1 : -1) + opts.length) % opts.length]; opts.forEach((o) => { o.classList.remove('on'); o.style.background = ''; }); if (n) { n.classList.add('on'); n.style.background = 'var(--accent-soft)'; n.scrollIntoView({ block: 'nearest' }); } }
    else if (e.key === 'Enter' && cur >= 0) { e.preventDefault(); lkPick(opts[cur]); }
    else if (e.key === 'Escape') lkClose(inp);
  };
  window.lkClose = (inp) => { const res = inp.closest('.lkp')?.querySelector('.lkres'); if (res) res.hidden = true; inp.setAttribute('aria-expanded', 'false'); };
})();
