/* AppForge – more report types (#35): calendar, timeline, pivot table and map.
   Small forms use the records already in the browser; large forms (#45) ask the server (bigQuery / lib/query.js).
   Uses the main page's globals (V, app, form, esc, render, recordModal, display, recTitle, fieldText, ftype, dateMs, DAY,
   bucketOf, bucketLabel, agg, AGGS, aggLabel, fmtNum, NUMF, isBig, bigQuery, bigServerConds, quickRules, condsOf, toast). */
(function () {
  const TYPES = { calendar: 'Calendar', timeline: 'Timeline', pivot: 'Pivot table', map: 'Map' };
  const EXTR = new Set(Object.keys(TYPES)); window.EXTR = EXTR;
  const COLORS = ['#3b5bdb', '#2b8a3e', '#d9480f', '#9c36b5', '#0b7285', '#c2255c', '#5c940d', '#495057'];
  const pad = (n) => String(n).padStart(2, '0');
  const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const day0 = (v) => { const s = String(v ?? '').slice(0, 10); return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : null; };
  const addDays = (s, n) => { const [y, m, d] = s.split('-').map(Number); return ymd(new Date(y, m - 1, d + n)); };
  const fieldOf = (f, n) => f.fields.find((x) => x.name === n);
  // A record's one-line label: its first field, as text.
  const plain = (a, x, v) => (v == null || v === '' ? '' : x.type === 'lookup' ? recTitle(a, x.lookupForm, v) : window.EXTF?.has(x.type) ? fieldText(x, v) : Array.isArray(v) ? v.join(', ') : x.type === 'checkbox' ? (v ? 'Yes' : 'No') : String(v));
  const titleOf = (a, f, rc) => plain(a, f.fields[0], rc.data[f.fields[0]?.name]) || '(untitled)';
  function colorer(f, r) {
    const x = r.colorBy && fieldOf(f, r.colorBy); if (!x) return () => COLORS[0];
    const opts = (x.options || []).map(String), seen = new Map();
    return (rc) => { const v = String(rc.data[x.name] ?? ''); let i = opts.indexOf(v); if (i < 0) { if (!seen.has(v)) seen.set(v, opts.length + seen.size); i = seen.get(v); } return COLORS[i % COLORS.length]; };
  }
  function legend(a, f, r, list) {
    const x = r.colorBy && fieldOf(f, r.colorBy); if (!x) return '';
    const col = colorer(f, r), keys = new Map();
    for (const o of x.options || []) keys.set(String(o), { data: { [x.name]: o } });
    for (const rc of list) { const k = String(rc.data[x.name] ?? ''); if (!keys.has(k)) keys.set(k, rc); }
    return `<div class="row" style="gap:12px;margin:-4px 0 10px;font-size:13px"><span class="muted">${esc(x.label)}:</span>${[...keys].map(([k, rc]) => `<span class="row" style="gap:4px"><i style="width:10px;height:10px;border-radius:3px;background:${col(rc)};display:inline-block"></i>${esc(k ? plain(a, x, rc.data[x.name]) : '(none)')}</span>`).join('')}</div>`;
  }

  // ---------- report editor settings ----------
  window.reportTypeOptions = (r) => Object.entries(TYPES).map(([k, l]) => `<option value="${k}" ${r.type === k ? 'selected' : ''}>${l}</option>`).join('');
  const sel = (key, label, fields, cur, optional, redraw = true) => `<label class="f" style="flex:1"><span class="muted">${label}</span><select onchange="RP.${key}=this.value${redraw ? ';rpDraw()' : ''}">${optional ? `<option value="">${optional}</option>` : '<option value="">—</option>'}${fields.map((x) => `<option value="${esc(x.name)}" ${x.name === cur ? 'selected' : ''}>${esc(x.label)}</option>`).join('')}</select></label>`;
  const UNITS = (key, cur) => `<label class="f" style="flex:1"><span class="muted">Group dates by</span><select onchange="RP.${key}=this.value">${['day', 'week', 'month', 'year'].map((u) => `<option ${u === (cur || 'month') ? 'selected' : ''}>${u}</option>`).join('')}</select></label>`;
  window.reportProps = (a, f, r) => {
    if (!EXTR.has(r.type)) return '';
    const dates = f.fields.filter((x) => ftype(x) === 'date'), nums = f.fields.filter((x) => NUMF.includes(x.type) || x.type === 'formula');
    const cats = f.fields.filter((x) => ['dropdown', 'radio', 'checkbox', 'lookup'].includes(x.type));
    const axes = f.fields.filter((x) => ['dropdown', 'radio', 'lookup', 'checkbox', 'date', 'datetime', 'text', 'email'].includes(x.type));
    if (r.type === 'calendar') return `<div class="row f">${sel('dateField', 'Date field', dates, r.dateField)}${sel('endField', 'Ends on (optional)', dates, r.endField, 'Single day')}</div>${sel('colorBy', 'Colour by (optional)', cats, r.colorBy, 'One colour', false)}`;
    if (r.type === 'timeline') return `<div class="row f">${sel('dateField', 'Start date', dates, r.dateField)}${sel('endField', 'End date (optional)', dates, r.endField, 'Same as start')}</div>${sel('colorBy', 'Colour by (optional)', cats, r.colorBy, 'One colour', false)}`;
    if (r.type === 'map') return `<div class="row f">${sel('latField', 'Latitude field', nums, r.latField)}${sel('lngField', 'Longitude field', nums, r.lngField)}</div>${sel('colorBy', 'Colour by (optional)', cats, r.colorBy, 'One colour', false)}
      <small class="muted" style="display:block;margin:-6px 0 10px">Records need numeric latitude and longitude (e.g. 18.52 and 73.86). Map tiles come from OpenStreetMap.</small>`;
    if (r.type === 'pivot') {
      const x1 = fieldOf(f, r.rowField), x2 = fieldOf(f, r.colField);
      return `<div class="row f">${sel('rowField', 'Rows', axes, r.rowField)}${x1 && ftype(x1) === 'date' ? UNITS('rowUnit', r.rowUnit) : ''}</div>
        <div class="row f">${sel('colField', 'Columns (optional)', axes, r.colField, 'None')}${x2 && ftype(x2) === 'date' ? UNITS('colUnit', r.colUnit) : ''}</div>
        <div class="row f"><span>Values</span><select style="width:auto" onchange="RP.agg=this.value;rpDraw()">${AGGS.map(([k, l]) => `<option value="${k}" ${k === (r.agg || 'count') ? 'selected' : ''}>${l}</option>`).join('')}</select>
        ${r.agg && r.agg !== 'count' ? ` of <select style="width:auto" onchange="RP.aggField=this.value"><option value="">—</option>${nums.map((x) => `<option value="${esc(x.name)}" ${x.name === r.aggField ? 'selected' : ''}>${esc(x.label)}</option>`).join('')}</select>` : ''}</div>`;
    }
    return '';
  };
  window.reportCheck = (d) => {
    const f = form(app(), d.formId), has = (n) => !!(n && fieldOf(f, n));
    if (d.type === 'calendar' && !has(d.dateField)) return 'Pick the date field';
    if (d.type === 'timeline' && !has(d.dateField)) return 'Pick the start date field';
    if (d.type === 'map' && (!has(d.latField) || !has(d.lngField))) return 'Pick the latitude and longitude fields';
    if (d.type === 'pivot' && !has(d.rowField)) return 'Pick the field for the rows';
    if (d.type === 'pivot' && d.agg && d.agg !== 'count' && !has(d.aggField)) return 'Pick the number field to summarise';
    return null;
  };

  // ---------- data: the browser's records, or a server query for large forms ----------
  // Returns {list, total, more} or null while loading. `and` = extra condition sets (server only; applied here too for small forms).
  function data(a, f, r, list, and, limit) {
    if (!isBig(a, f.id)) return { list, total: list.length };
    const e = bigQuery(a, f, r, { and, limit });
    if (!e.data) return e.err ? { err: e.err } : null;
    return { list: e.data.records, total: e.data.total, more: e.data.total > e.data.records.length };
  }
  const loading = (d) => (d?.err ? `<div class="card req">${esc(d.err)}</div>` : '<div class="card muted">Loading…</div>');

  // ---------- calendar ----------
  function calendar(a, f, r, list) {
    const df = fieldOf(f, r.dateField); if (!df) return '<div class="card muted">Pick a date field in Edit report.</div>';
    const ef = fieldOf(f, r.endField);
    const st = V.cal && V.cal.rid === r.id ? V.cal : { rid: r.id, ym: ymd(new Date()).slice(0, 7) };
    const [y, m] = st.ym.split('-').map(Number), first = new Date(y, m - 1, 1);
    const gridStart = ymd(new Date(y, m - 1, 1 - ((first.getDay() + 6) % 7)));
    const weeks = Math.ceil((((first.getDay() + 6) % 7) + new Date(y, m, 0).getDate()) / 7), gridEnd = addDays(gridStart, weeks * 7);
    const and = [{ match: 'all', rules: [{ field: df.name, op: 'range', value: null, value2: gridEnd }] }];
    and.push(ef ? { match: 'any', rules: [{ field: ef.name, op: 'range', value: gridStart, value2: null }, { field: df.name, op: 'range', value: gridStart, value2: null }] } : { match: 'all', rules: [{ field: df.name, op: 'range', value: gridStart, value2: null }] });
    const d = data(a, f, r, list, and, 2000); if (!d) return loading(d); if (d.err) return loading(d);
    const col = colorer(f, r), byDay = new Map();
    for (const rc of d.list) {
      const s = day0(rc.data[df.name]); if (!s) continue;
      let e = ef ? day0(rc.data[ef.name]) || s : s; if (e < s) e = s;
      for (let k = s < gridStart ? gridStart : s, n = 0; k <= e && k < gridEnd && n < 62; k = addDays(k, 1), n++) (byDay.get(k) || byDay.set(k, []).get(k)).push(rc);
    }
    const today = ymd(new Date()), mon = (n) => { const t = new Date(y, m - 1 + n, 1); return `${t.getFullYear()}-${pad(t.getMonth() + 1)}`; };
    const go = (ym) => `V.cal={rid:'${r.id}',ym:'${ym}'};render()`;
    let cells = '';
    for (let i = 0; i < weeks * 7; i++) {
      const k = addDays(gridStart, i), recs = byDay.get(k) || [], other = k.slice(0, 7) !== st.ym;
      cells += `<div class="calday${other ? ' other' : ''}${k === today ? ' today' : ''}" role="gridcell" aria-label="${k}"><div class="calnum">${+k.slice(8)}</div>
        ${recs.slice(0, 3).map((rc) => `<button class="calchip" style="background:${col(rc)}" title="${esc(titleOf(a, f, rc))}" onclick="recordModal('${f.id}','${rc.id}')">${esc(titleOf(a, f, rc))}</button>`).join('')}
        ${recs.length > 3 ? `<button class="calmore" onclick="calDay('${r.id}','${k}')">${t('+{n} more', { n: recs.length - 3 })}</button>` : ''}</div>`;
    }
    window._calDays = { rid: r.id, f, byDay };
    return `${legend(a, f, r, d.list)}<div class="card"><div class="row" style="margin-bottom:10px"><button class="sm" aria-label="${t('Previous month')}" onclick="${go(mon(-1))}">‹</button>
      <b style="min-width:150px;text-align:center">${first.toLocaleDateString(undefined, { month: 'long', year: 'numeric' })}</b><button class="sm" aria-label="${t('Next month')}" onclick="${go(mon(1))}">›</button>
      <button class="sm" onclick="${go(today.slice(0, 7))}">${t('Today')}</button>${d.more ? `<span class="muted">Showing ${d.list.length.toLocaleString()} of ${d.total.toLocaleString()} – filter to see all</span>` : ''}</div>
      <div class="calgrid" role="grid">${['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((w) => `<div class="calhead" role="columnheader">${w}</div>`).join('')}${cells}</div></div>`;
  }
  window.calDay = (rid, k) => {
    const c = window._calDays; if (!c || c.rid !== rid) return; const a = app(), recs = c.byDay.get(k) || [];
    modal(`<div class="row"><h3 style="flex:1">${new Date(k + 'T12:00').toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}</h3><button class="sm" onclick="closeModal()">Close</button></div>
      ${recs.map((rc) => `<button class="calchip" style="background:${colorer(c.f, a.reports.find((x) => x.id === rid))(rc)};margin-bottom:6px" onclick="recordModal('${c.f.id}','${rc.id}')">${esc(titleOf(a, c.f, rc))}</button>`).join('')}`);
  };

  // ---------- timeline ----------
  const SPANS = [[14, '2 weeks'], [31, 'Month'], [92, 'Quarter'], [365, 'Year']];
  function timeline(a, f, r, list) {
    const sf = fieldOf(f, r.dateField); if (!sf) return '<div class="card muted">Pick a start date field in Edit report.</div>';
    const ef = fieldOf(f, r.endField);
    const st = V.tl && V.tl.rid === r.id ? V.tl : { rid: r.id, from: addDays(ymd(new Date()), -14), span: 92 };
    const wStart = st.from, wEnd = addDays(wStart, st.span);
    const and = [{ match: 'all', rules: [{ field: sf.name, op: 'range', value: null, value2: wEnd }] },
      ef ? { match: 'any', rules: [{ field: ef.name, op: 'range', value: wStart, value2: null }, { field: sf.name, op: 'range', value: wStart, value2: null }] } : { match: 'all', rules: [{ field: sf.name, op: 'range', value: wStart, value2: null }] }];
    const d = data(a, f, r, list, and, 500); if (!d || d.err) return loading(d);
    const t0 = dateMs(wStart), span = dateMs(wEnd) - t0, pct = (t) => Math.max(0, Math.min(100, ((t - t0) / span) * 100));
    const rows = d.list.map((rc) => { const s = day0(rc.data[sf.name]); if (!s) return null; let e = ef ? day0(rc.data[ef.name]) || s : s; if (e < s) e = s; return { rc, s, e }; })
      .filter((x) => x && x.s < wEnd && x.e >= wStart).sort((p, q) => (p.s < q.s ? -1 : p.s > q.s ? 1 : 0));
    const col = colorer(f, r);
    // axis ticks: months for long windows, weeks otherwise
    const ticks = []; let tk = wStart;
    if (st.span > 62) { tk = `${wStart.slice(0, 7)}-01`; while (tk < wEnd) { if (tk >= wStart) ticks.push([tk, new Date(tk + 'T12:00').toLocaleDateString(undefined, { month: 'short', year: st.span > 200 ? '2-digit' : undefined })]); const [y, m] = tk.split('-').map(Number); tk = ymd(new Date(y, m, 1)); } }
    else { const dd = new Date(wStart + 'T12:00'); tk = addDays(wStart, (8 - dd.getDay()) % 7); while (tk < wEnd) { ticks.push([tk, new Date(tk + 'T12:00').toLocaleDateString(undefined, { day: 'numeric', month: 'short' })]); tk = addDays(tk, 7); } }
    const today = ymd(new Date()), shift = (n) => `V.tl={rid:'${r.id}',from:'${addDays(wStart, n)}',span:${st.span}};render()`;
    const grid = ticks.map(([k]) => `<i style="left:${pct(dateMs(k))}%"></i>`).join('');
    return `${legend(a, f, r, d.list)}<div class="card"><div class="row" style="margin-bottom:10px">
      <button class="sm" aria-label="Earlier" onclick="${shift(-Math.round(st.span / 2))}">‹</button><b>${new Date(wStart + 'T12:00').toLocaleDateString()} – ${new Date(addDays(wEnd, -1) + 'T12:00').toLocaleDateString()}</b>
      <button class="sm" aria-label="Later" onclick="${shift(Math.round(st.span / 2))}">›</button><button class="sm" onclick="V.tl={rid:'${r.id}',from:'${addDays(today, -Math.round(st.span / 6))}',span:${st.span}};render()">Today</button>
      <select style="width:auto" aria-label="Zoom" onchange="V.tl={rid:'${r.id}',from:'${wStart}',span:+this.value};render()">${SPANS.map(([n, l]) => `<option value="${n}" ${n === st.span ? 'selected' : ''}>${l}</option>`).join('')}</select>
      <span class="muted">${rows.length.toLocaleString()} record${rows.length === 1 ? '' : 's'}${d.more ? ` (first ${d.list.length} of ${d.total.toLocaleString()})` : ''}</span></div>
      <div class="tl"><div class="tlrow tlaxis"><div class="tllabel"></div><div class="tltrack">${ticks.map(([k, l]) => `<span style="left:${pct(dateMs(k))}%">${esc(l)}</span>`).join('')}</div></div>
      ${rows.map(({ rc, s, e }) => { const L = pct(dateMs(s)), R = pct(dateMs(e) + DAY), t = titleOf(a, f, rc);
        return `<div class="tlrow"><div class="tllabel" title="${esc(t)}">${esc(t)}</div><div class="tltrack">${grid}${today >= wStart && today < wEnd ? `<b class="tltoday" style="left:${pct(dateMs(today))}%"></b>` : ''}
          <button class="tlbar" style="left:${L}%;width:${Math.max(0.8, R - L)}%;background:${col(rc)}" title="${esc(t)}: ${s}${e !== s ? ' – ' + e : ''}" onclick="recordModal('${f.id}','${rc.id}')"></button></div></div>`; }).join('') || '<div class="muted" style="padding:10px">No records in this period.</div>'}</div></div>`;
  }

  // ---------- pivot ----------
  function keyOf(x, v, unit) { if (ftype(x) === 'date') return bucketOf(x, v, unit || 'month'); if (x.type === 'checkbox') return v == null || v === '' ? '' : v ? 'true' : 'false'; return String(v ?? ''); }
  function labelOf(a, x, k, unit) { if (k === '') return '(none)'; const b = bucketLabel(x, k, unit || 'month'); if (b != null) return b; if (x.type === 'lookup') return recTitle(a, x.lookupForm, k) || k; if (x.type === 'checkbox') return k === 'true' ? 'Yes' : 'No'; return k; }
  function order(x, keys) {
    const opts = (x.options || []).map(String);
    return [...keys].sort((p, q) => (p === '' ? 1 : q === '' ? -1 : opts.length ? (opts.indexOf(p) - opts.indexOf(q)) || (p < q ? -1 : 1) : p < q ? -1 : p > q ? 1 : 0));
  }
  function pivot(a, f, r, list) {
    const x1 = fieldOf(f, r.rowField); if (!x1) return '<div class="card muted">Pick the rows field in Edit report.</div>';
    const x2 = fieldOf(f, r.colField), u1 = r.rowUnit || 'month', u2 = r.colUnit || 'month', fmt = (v) => fmtNum(v, !r.agg || r.agg === 'count' ? 'number' : null, f, r.aggField);
    let cell, rowT, colT, total, rk, ck;
    if (!isBig(a, f.id)) {
      const g = new Map(), gr = new Map(), gc = new Map(), push = (m, k, rc) => (m.get(k) || m.set(k, []).get(k)).push(rc);
      for (const rc of list) { const k1 = keyOf(x1, rc.data[x1.name], u1), k2 = x2 ? keyOf(x2, rc.data[x2.name], u2) : ''; push(g, k1 + '\u0000' + k2, rc); push(gr, k1, rc); push(gc, k2, rc); }
      cell = (k1, k2) => (g.has(k1 + '\u0000' + k2) ? agg(g.get(k1 + '\u0000' + k2), r) : null);
      rowT = (k1) => agg(gr.get(k1) || [], r); colT = (k2) => agg(gc.get(k2) || [], r); total = agg(list, r);
      rk = order(x1, gr.keys()); ck = x2 ? order(x2, gc.keys()) : [''];
    } else {
      const base = { agg: r.agg, aggField: r.aggField };
      const both = bigQuery(a, f, r, { group: { field: x1.name, unit: u1, field2: x2?.name, unit2: u2, ...base } });
      const rows = bigQuery(a, f, r, { group: { field: x1.name, unit: u1, ...base } });
      const cols = x2 ? bigQuery(a, f, r, { group: { field: x2.name, unit: u2, ...base } }) : null;
      const all = bigQuery(a, f, r, { aggregate: base });
      for (const e of [both, rows, cols, all]) if (e && e.err) return loading(e);
      if (![both, rows, all].every((e) => e.data) || (cols && !cols.data)) return loading(null);
      const val = (g) => (!r.agg || r.agg === 'count' || !r.aggField ? g.count : g.value);
      const m = new Map(both.data.groups.map((g) => [g.key + '\u0000' + (g.key2 ?? ''), val(g)]));
      const mr = new Map(rows.data.groups.map((g) => [g.key, val(g)])), mc = cols ? new Map(cols.data.groups.map((g) => [g.key, val(g)])) : new Map([['', null]]);
      cell = (k1, k2) => (m.has(k1 + '\u0000' + k2) ? m.get(k1 + '\u0000' + k2) : null); rowT = (k) => mr.get(k); colT = (k) => (cols ? mc.get(k) : all.data.value);
      total = !r.agg || r.agg === 'count' || !r.aggField ? all.data.total : all.data.value;
      rk = order(x1, mr.keys()); ck = x2 ? order(x2, mc.keys()) : [''];
    }
    if (!rk.length) return '<div class="card muted">No records match.</div>';
    return `<div class="card tablewrap"><div class="muted" style="margin-bottom:8px">${esc(aggLabel(r, f))} by ${esc(x1.label)}${x2 ? ` and ${esc(x2.label)}` : ''}</div>
      <table class="pivot"><thead><tr><th style="cursor:default">${esc(x1.label)}${x2 ? ` \\ ${esc(x2.label)}` : ''}</th>${x2 ? ck.map((k) => `<th style="cursor:default;text-align:right">${esc(labelOf(a, x2, k, u2))}</th>`).join('') : ''}<th style="cursor:default;text-align:right">Total</th></tr></thead>
      <tbody>${rk.map((k1) => `<tr><th scope="row" style="cursor:default;text-transform:none;font-size:14px;color:var(--ink)">${esc(labelOf(a, x1, k1, u1))}</th>${x2 ? ck.map((k2) => { const v = cell(k1, k2); return `<td style="text-align:right">${v == null ? '<span class="muted">–</span>' : fmt(v)}</td>`; }).join('') : ''}<td style="text-align:right;font-weight:600">${fmt(rowT(k1))}</td></tr>`).join('')}</tbody>
      <tfoot><tr><td style="font-weight:600;border-top:2px solid var(--line)">Total</td>${x2 ? ck.map((k2) => `<td style="text-align:right;font-weight:600;border-top:2px solid var(--line)">${fmt(colT(k2))}</td>`).join('') : ''}<td style="text-align:right;font-weight:700;border-top:2px solid var(--line)">${fmt(total)}</td></tr></tfoot></table></div>`;
  }

  // ---------- map ----------
  let leaflet = null, maps = [];
  function loadLeaflet() {
    if (window.L) return Promise.resolve(window.L);
    if (leaflet) return leaflet;
    const css = document.createElement('link'); css.rel = 'stylesheet'; css.href = (window.STATIC || '/static/') + 'vendor/leaflet/leaflet.css'; document.head.appendChild(css);
    leaflet = new Promise((ok, fail) => { const s = document.createElement('script'); s.src = (window.STATIC || '/static/') + 'vendor/leaflet/leaflet.js'; s.onload = () => ok(window.L); s.onerror = () => fail(new Error('Could not load the map library')); document.head.appendChild(s); });
    return leaflet;
  }
  function mapReport(a, f, r, list) {
    const la = fieldOf(f, r.latField), ln = fieldOf(f, r.lngField); if (!la || !ln) return '<div class="card muted">Pick the latitude and longitude fields in Edit report.</div>';
    const and = [{ match: 'all', rules: [{ field: la.name, op: 'not empty' }, { field: ln.name, op: 'not empty' }] }];
    const d = data(a, f, r, list, and, 5000); if (!d || d.err) return loading(d);
    const col = colorer(f, r);
    const num = (v) => (v === '' || v == null || typeof v === 'boolean' ? NaN : Number(v));   // empty is "no location", not 0°
    const pts = d.list.map((rc) => ({ rc, lat: num(rc.data[la.name]), lng: num(rc.data[ln.name]) }))
      .filter((p) => Number.isFinite(p.lat) && Number.isFinite(p.lng) && Math.abs(p.lat) <= 90 && Math.abs(p.lng) <= 180);
    const id = 'map_' + r.id.replace(/\W/g, '');
    setTimeout(() => drawMap(id, a, f, pts.map((p) => ({ ...p, color: col(p.rc), title: titleOf(a, f, p.rc) }))), 0);
    return `${legend(a, f, r, d.list)}<div class="card" style="padding:0;overflow:hidden"><div id="${id}" class="mapbox" role="region" aria-label="Map of ${esc(r.name)}" data-points="${pts.length}"></div></div>
      <div class="muted" style="margin-top:6px">${pts.length.toLocaleString()} record${pts.length === 1 ? '' : 's'} on the map${d.list.length > pts.length ? ` · ${(d.list.length - pts.length).toLocaleString()} without a valid location` : ''}${d.more ? ` · first ${d.list.length.toLocaleString()} of ${d.total.toLocaleString()}` : ''}</div>`;
  }
  async function drawMap(id, a, f, pts) {
    const el = document.getElementById(id); if (!el) return;
    for (const m of maps) if (!document.body.contains(m.getContainer())) m.remove();
    maps = maps.filter((m) => document.body.contains(m.getContainer()));
    let L; try { L = await loadLeaflet(); } catch (e) { el.innerHTML = `<div class="req" style="padding:16px">${esc(e.message)}</div>`; return; }
    if (!document.body.contains(el)) return;
    // Two quick redraws (e.g. a filter change renders twice) can reach here for the same container: the latest wins.
    const old = maps.find((m) => m.getContainer() === el); if (old) { old.remove(); maps = maps.filter((m) => m !== old); }
    const map = L.map(el, { scrollWheelZoom: false }); maps.push(map);
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a> contributors' }).addTo(map);
    const layer = L.featureGroup().addTo(map);
    for (const p of pts) {
      const pop = document.createElement('div');
      const b = document.createElement('b'); b.textContent = p.title; pop.appendChild(b);
      const btn = document.createElement('button'); btn.className = 'sm'; btn.style.display = 'block'; btn.style.marginTop = '6px'; btn.textContent = 'Open record';
      btn.addEventListener('click', () => recordModal(f.id, p.rc.id)); pop.appendChild(btn);
      L.circleMarker([p.lat, p.lng], { radius: 7, color: '#fff', weight: 2, fillColor: p.color, fillOpacity: 0.9 }).bindPopup(pop).bindTooltip(p.title).addTo(layer);
    }
    if (pts.length) map.fitBounds(layer.getBounds(), { padding: [30, 30], maxZoom: 14 }); else map.setView([20, 0], 2);
  }

  window.extraReport = (a, f, list, r) => ({ calendar, timeline, pivot, map: mapReport }[r.type] || (() => ''))(a, f, r, list);
})();
