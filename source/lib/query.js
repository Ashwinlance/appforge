// Feature #45 – large data: filtering, search, sorting, paging and aggregation done by SQLite, not the browser.
// Forms with more than LARGE_FORM_THRESHOLD records (default 5000) are not sent with the app; the browser asks:
//   POST /api/apps/:app/forms/:form/query
//        { filters, search, sort:{field,dir}, limit, offset, totals:[field], group:{field,unit,agg,aggField,perGroup},
//          aggregate:{agg,aggField} }
//        → { total, records, totals, groups:[{key,count,value,records?}], value, titles:{formId:{id:title}} }
//   GET  /api/apps/:app/forms/:form/titles?q=…&ids=a,b&limit=20   → { items:[{id,title}] }   (lookup pickers)
//   POST /api/apps/:app/forms/:form/records/bulk  { records:[data], lookupByTitle }   → { created, errors, messages }
//   POST /api/apps/:app/forms/:form/clear         (admins/developers) delete every record of the form
// Filters use the report filter model; the browser turns date periods ("this month") into date ranges
// ({op:'range', value:'YYYY-MM-DD'|null, value2:'YYYY-MM-DD'|null}) so they follow the viewer's time zone.
// Permissions (#31) apply inside the SQL: record rules, own-records, hidden fields (not searchable, sortable or filterable).
const THRESHOLD = Math.max(1, +process.env.LARGE_FORM_THRESHOLD || 5000);
const MAX_LIMIT = 5000;

module.exports = function query(ctx) {
  const { db, send, readBody, HttpError, need, canBuild, recOut } = ctx;
  // Helpers callable from SQL (deterministic, so SQLite may cache them).
  // af_text: the value as the browser shows it in text comparisons (arrays joined with ", "), lower-cased.
  db.function('af_text', { deterministic: true }, (v, type) => {
    if (v == null) return '';
    if (type === 'array') { try { return JSON.parse(v).join(', ').toLowerCase(); } catch { return String(v).toLowerCase(); } }
    if (type === 'true') return 'true'; if (type === 'false') return 'false';
    return String(v).toLowerCase();
  });
  // af_num: JavaScript's Number(v), with NaN as NULL (so comparisons with it are false, as in the browser).
  db.function('af_num', { deterministic: true }, (v) => { if (v == null) return null; const n = Number(v); return Number.isNaN(n) ? null : n; });
  const SAFE = /^[^"\\\u0000-\u001f]+$/;
  const pathOf = (name) => { if (!SAFE.test(name)) throw new HttpError(400, `Field name ${JSON.stringify(name)} can't be queried`); return `$."${name}"`; };
  const NUMERIC = ['number', 'decimal', 'currency', 'rating', 'formula'];
  const ftype = (x) => NUMERIC.includes(x.type) ? 'number' : x.type === 'date' || x.type === 'datetime' ? 'date' : ['dropdown', 'radio', 'lookup'].includes(x.type) ? 'choice' : x.type === 'checkbox' ? 'bool' : x.type === 'multiselect' ? 'multi' : 'text';
  const condsOf = (c) => (!c ? null : c.rules ? c : c.field ? { match: 'all', rules: [{ ...c }] } : null);

  // One condition → SQL. `args` collects bound values. Unknown fields are ignored (like the browser does).
  function ruleSql(form, r, args, visible, me) {
    const x = form.fields.find((y) => y.name === r.field);
    if (!x) return null;
    if (!visible.has(x.name)) throw new HttpError(403, 'You can’t filter on that field');
    const P = pathOf(x.name);
    const J = () => { args.push(P); return 'json_extract(r.data, ?)'; };
    const T = () => { args.push(P, P); return 'af_text(json_extract(r.data, ?), json_type(r.data, ?))'; };
    const empty = () => { args.push(P, P, P, P); return `(json_extract(r.data, ?) IS NULL OR json_extract(r.data, ?) = '' OR (json_type(r.data, ?) = 'array' AND json_array_length(r.data, ?) = 0))`; };
    let op = r.op; const t = ftype(x);
    if (op === 'empty') return empty();
    if (op === 'not empty') return `NOT ${empty()}`;
    if (t === 'choice' && (op === '=' || op === '!=')) op = op === '=' ? 'in' : 'not in';
    const num = (o, v) => { const e = empty(); const j = J(); args.push(Number(v)); return `(NOT ${e} AND af_num(${j}) ${o} ?)`; };
    const OPS = { '=': '=', '!=': '<>', '>': '>', '>=': '>=', '<': '<', '<=': '<=' };
    switch (t) {
      case 'number':
        if (op === 'between') { const lo = Math.min(+r.value, +r.value2), hi = Math.max(+r.value, +r.value2); const e = empty(), j = J(); args.push(lo, hi); return `(NOT ${e} AND af_num(${j}) BETWEEN ? AND ?)`; }
        return OPS[op] ? num(OPS[op], r.value) : null;
      case 'date': {
        if (op !== 'range') throw new HttpError(400, 'Date conditions must be sent as ranges');
        const e = empty(); let s = `NOT ${e}`;
        if (r.value) { s += ` AND ${J()} >= ?`; args.push(String(r.value)); }
        if (r.value2) { s += ` AND ${J()} < ?`; args.push(String(r.value2)); }
        return `(${s})`;
      }
      case 'choice': {
        const list = [].concat(r.value ?? []).map(String);
        if (!list.length) return op === 'not in' ? '1' : '0';
        const j = J(); args.push(...list);
        return `(COALESCE(CAST(${j} AS TEXT), '') ${op === 'not in' ? 'NOT IN' : 'IN'} (${list.map(() => '?').join(',')}))`;
      }
      case 'bool': { const j = J(); const on = `(${j} IS NOT NULL AND ${J()} NOT IN (0, ''))`; return op === 'false' ? `NOT ${on}` : on; }
      case 'multi': args.push(P, r.value); return 'EXISTS (SELECT 1 FROM json_each(r.data, ?) WHERE value = ?)';
      default: {
        if (OPS[op] && !['=', '!='].includes(op)) { const j = J(); args.push(Number(r.value)); return `(af_num(${j}) ${OPS[op]} ?)`; }
        const w = String(r.value ?? '').toLowerCase(), s = T();
        if (op === 'not contains') { args.push(w); return `(instr(${s}, ?) = 0)`; }
        if (op === '=') { args.push(w); return `(${s} = ?)`; }
        if (op === '!=') { args.push(w); return `(${s} <> ?)`; }
        if (op === 'starts') { args.push(w.length, w); return `(substr(${s}, 1, ?) = ?)`; }
        args.push(w); return `(instr(${s}, ?) > 0)`;
      }
    }
  }
  function condsSql(form, conds, args, visible, me) {
    const c = condsOf(conds); if (!c || !c.rules?.length) return null;
    const parts = c.rules.map((r) => ruleSql(form, r, args, visible, me)).filter(Boolean);
    return parts.length ? `(${parts.join(c.match === 'any' ? ' OR ' : ' AND ')})` : null;
  }
  // Record-level permission rules (#31) → SQL, with the same meaning as lib/permissions.js.
  function permSql(form, p, me, args) {
    if (p.full || p.view === 'all') return null;
    if (p.view === 'own') { args.push(me.id); return 'r.created_by = ?'; }
    if (p.view !== 'rule') return '0';
    const rules = p.rule?.rules || []; if (!rules.length) return null;
    const parts = rules.map((r) => {
      if (!form.fields.some((x) => x.name === r.field)) return '0';
      const P = pathOf(r.field), val = (v) => ctx.perms.token(v, me);
      const T = () => { args.push(P, P); return 'af_text(json_extract(r.data, ?), json_type(r.data, ?))'; };
      const empty = () => { args.push(P, P, P, P); return `(json_extract(r.data, ?) IS NULL OR json_extract(r.data, ?) = '' OR (json_type(r.data, ?) = 'array' AND json_array_length(r.data, ?) = 0))`; };
      switch (r.op) {
        case 'empty': return empty(); case 'not empty': return `NOT ${empty()}`;
        case '=': { const s = T(); args.push(String(val(r.value) ?? '').toLowerCase()); return `${s} = ?`; }
        case '!=': { const s = T(); args.push(String(val(r.value) ?? '').toLowerCase()); return `${s} <> ?`; }
        case 'contains': { const s = T(); args.push(String(val(r.value) ?? '').toLowerCase()); return `instr(${s}, ?) > 0`; }
        case 'in': case 'not in': { const list = [].concat(val(r.value) ?? []).map((x) => String(val(x)).toLowerCase()); if (!list.length) return r.op === 'in' ? '0' : '1'; const s = T(); args.push(...list); return `${s} ${r.op === 'in' ? 'IN' : 'NOT IN'} (${list.map(() => '?').join(',')})`; }
        case '>': case '<': case '>=': case '<=': { args.push(P, Number(val(r.value))); return `af_num(json_extract(r.data, ?)) ${r.op} ?`; }
      }
      return '0';
    });
    return `(${parts.join(p.rule.match === 'any' ? ' OR ' : ' AND ')})`;
  }
  // Free-text search over the visible fields; lookups match the linked record's title.
  function searchSql(app, form, q, args, visible) {
    const w = String(q || '').trim().toLowerCase(); if (!w) return null;
    const parts = [];
    for (const x of form.fields) {
      if (!visible.has(x.name) || !SAFE.test(x.name)) continue;
      const P = pathOf(x.name);
      if (x.type === 'lookup') {
        const tf = titleField(app, x.lookupForm); if (!tf) continue;
        args.push(P, app.id, x.lookupForm, pathOf(tf), pathOf(tf), w);
        parts.push(`json_extract(r.data, ?) IN (SELECT t.id FROM records t WHERE t.app_id = ? AND t.form_id = ? AND instr(af_text(json_extract(t.data, ?), json_type(t.data, ?)), ?) > 0)`);
      } else { args.push(P, P, w); parts.push('instr(af_text(json_extract(r.data, ?), json_type(r.data, ?)), ?) > 0'); }
    }
    return parts.length ? `(${parts.join(' OR ')})` : '0';
  }
  const titleField = (app, formId) => (app.forms || []).find((f) => f.id === formId)?.fields.find((x) => x.type !== 'lookup')?.name;
  // id → title for lookup values, only for records this user may see.
  function titlesFor(app, me, formId, ids) {
    ids = [...new Set(ids.filter((v) => typeof v === 'string' && v))].slice(0, 2000);
    const f = (app.forms || []).find((x) => x.id === formId), tf = titleField(app, formId), out = {};
    if (!f || !ids.length) return out;
    const p = ctx.perms.policy(me, app, app.id, formId); if (!p.full && p.view === 'none') return out;
    const args = [app.id, formId, ...ids]; const ps = permSql(f, p, me, args);
    const rows = db.prepare(`SELECT r.id, r.data FROM records r WHERE r.app_id = ? AND r.form_id = ? AND r.id IN (${ids.map(() => '?').join(',')})${ps ? ' AND ' + ps : ''}`).all(...args);
    for (const r of rows) { const d = JSON.parse(r.data); out[r.id] = String(tf && !p.hidden.has(tf) ? d[tf] ?? r.id : r.id); }
    return out;
  }
  function aggSql(agg, aggField, form, visible, args) {
    if (!agg || agg === 'count' || !aggField) return 'COUNT(*)';
    const x = form.fields.find((y) => y.name === aggField);
    if (!x) return 'NULL';
    if (!visible.has(x.name)) throw new HttpError(403, 'You can’t summarise that field');
    const P = pathOf(x.name);
    // only real numbers count (like the browser: empty and non-numeric values are skipped)
    args.push(P, P, P);
    const v = `CASE WHEN json_extract(r.data, ?) IS NULL OR json_extract(r.data, ?) = '' THEN NULL ELSE af_num(json_extract(r.data, ?)) END`;
    return { sum: `COALESCE(SUM(${v}), 0)`, avg: `AVG(${v})`, min: `MIN(${v})`, max: `MAX(${v})` }[agg] || 'COUNT(*)';
  }
  // Group key for charts and kanban columns, matching the browser's grouping.
  function groupKey(form, field, unit, args) {
    const x = form.fields.find((y) => y.name === field); if (!x) throw new HttpError(400, 'Unknown group-by field');
    const P = pathOf(x.name);
    if (x.type === 'date' || x.type === 'datetime') {
      args.push(P, P); const d = `(CASE WHEN json_extract(r.data, ?) GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]*' THEN substr(json_extract(r.data, ?), 1, 10) END)`;
      if (unit === 'day') return `COALESCE(${d}, '')`;
      if (unit === 'year') return `COALESCE(substr(${d}, 1, 4), '')`;
      if (unit === 'week') { args.push(P, P); const d2 = `(CASE WHEN json_extract(r.data, ?) GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]*' THEN substr(json_extract(r.data, ?), 1, 10) END)`; return `COALESCE(date(${d}, '-' || ((CAST(strftime('%w', ${d2}) AS INTEGER) + 6) % 7) || ' days'), '')`; }
      return `COALESCE(substr(${d}, 1, 7), '')`;
    }
    if (x.type === 'checkbox') { args.push(P, P); return `(CASE WHEN json_extract(r.data, ?) IS NULL THEN '' WHEN json_extract(r.data, ?) IN (0, '') THEN 'false' ELSE 'true' END)`; }
    args.push(P); return `COALESCE(CAST(json_extract(r.data, ?) AS TEXT), '')`;
  }

  // Shape one record for this user: hidden fields removed, rights and approval attached.
  function shape(app, form, p, me, row) {
    const rec = ctx.withApproval(recOut(row), app);
    if (p.full) return rec;
    return { ...rec, data: ctx.perms.strip(p, rec.data), canEdit: ctx.perms.canEdit(p, me, row), canDelete: ctx.perms.canDelete(p, me, row) };
  }
  function lookupTitles(app, form, me, records) {
    const out = {};
    for (const x of form.fields) if (x.type === 'lookup' && x.lookupForm) {
      const ids = records.map((r) => r.data[x.name]).filter(Boolean);
      if (ids.length) Object.assign(out[x.lookupForm] ||= {}, titlesFor(app, me, x.lookupForm, ids));
    }
    return out;
  }

  function runQuery(app, form, me, b) {
    const p = ctx.perms.policy(me, app, app.id, form.id);
    need(p.full || p.view !== 'none', `You can't see ${form.name} records`);
    const visible = new Set(form.fields.map((x) => x.name).filter((n) => p.full || !p.hidden.has(n)));
    const wArgs = [app.id, form.id], where = ['r.app_id = ?', 'r.form_id = ?'];
    const add = (sql) => { if (sql) where.push(sql); };
    add(permSql(form, p, me, wArgs));
    add(condsSql(form, b.filters, wArgs, visible, me));
    add(condsSql(form, b.quick, wArgs, visible, me));
    for (const c of [].concat(b.and || []).slice(0, 5)) add(condsSql(form, c, wArgs, visible, me));   // extra condition sets, all required (calendar/timeline windows)
    add(searchSql(app, form, b.search, wArgs, visible));
    const W = where.join(' AND ');
    const out = {};
    const t0 = Date.now();
    out.total = db.prepare(`SELECT COUNT(*) AS n FROM records r WHERE ${W}`).get(...wArgs).n;
    const limit = Math.max(0, Math.min(+b.limit || 0, MAX_LIMIT)), offset = Math.max(0, +b.offset || 0);
    let order = 'r.created_at, r.rowid'; const oArgs = [];
    if (b.sort?.field) {
      const x = form.fields.find((y) => y.name === b.sort.field);
      if (x && visible.has(x.name)) { oArgs.push(pathOf(x.name)); order = `json_extract(r.data, ?) ${b.sort.dir < 0 || b.sort.dir === 'desc' ? 'DESC' : 'ASC'}, ${order}`; }
    }
    if (limit) {
      const rows = db.prepare(`SELECT r.* FROM records r WHERE ${W} ORDER BY ${order} LIMIT ? OFFSET ?`).all(...wArgs, ...oArgs, limit, offset);
      out.records = rows.map((row) => shape(app, form, p, me, row));
    } else out.records = [];
    if (Array.isArray(b.totals) && b.totals.length) {
      out.totals = {};
      for (const name of b.totals.slice(0, 50)) {
        const x = form.fields.find((y) => y.name === name); if (!x || !visible.has(name)) continue;
        const sArgs = []; const sql = aggSql('sum', name, form, visible, sArgs);
        out.totals[name] = db.prepare(`SELECT ${sql} AS v FROM records r WHERE ${W}`).get(...sArgs, ...wArgs).v;
      }
    }
    if (b.aggregate) {
      const aArgs = []; const sql = aggSql(b.aggregate.agg, b.aggregate.aggField, form, visible, aArgs);
      out.value = db.prepare(`SELECT ${sql} AS v FROM records r WHERE ${W}`).get(...aArgs, ...wArgs).v;
    }
    if (b.group?.field) {
      const g = b.group, x = form.fields.find((y) => y.name === g.field);
      if (!x) throw new HttpError(400, 'Unknown group-by field');
      if (!visible.has(x.name)) throw new HttpError(403, 'You can’t group by that field');
      const aArgs = [], vSql = aggSql(g.agg, g.aggField, form, visible, aArgs);
      let rows;
      if (x.type === 'multiselect') {
        rows = db.prepare(`SELECT COALESCE(CAST(je.value AS TEXT), '') AS k, COUNT(*) AS n, ${vSql} AS v FROM records r LEFT JOIN json_each(r.data, ?) je WHERE ${W} GROUP BY k`).all(...aArgs, pathOf(x.name), ...wArgs);
      } else if (g.field2) {
        // Pivot tables (#35): two keys – rows × columns
        const x2 = form.fields.find((y) => y.name === g.field2);
        if (!x2 || x2.type === 'multiselect') throw new HttpError(400, 'Pick a different column field');
        if (!visible.has(x2.name)) throw new HttpError(403, 'You can’t group by that field');
        const kArgs = [], k = groupKey(form, x.name, g.unit, kArgs), k2Args = [], k2 = groupKey(form, x2.name, g.unit2, k2Args);
        rows = db.prepare(`SELECT ${k} AS k, ${k2} AS k2, COUNT(*) AS n, ${vSql} AS v FROM records r WHERE ${W} GROUP BY k, k2`).all(...kArgs, ...k2Args, ...aArgs, ...wArgs);
      } else {
        const kArgs = [], k = groupKey(form, x.name, g.unit, kArgs);
        rows = db.prepare(`SELECT ${k} AS k, COUNT(*) AS n, ${vSql} AS v FROM records r WHERE ${W} GROUP BY k`).all(...kArgs, ...aArgs, ...wArgs);
      }
      out.groups = rows.map((r) => (g.field2 ? { key: r.k, key2: r.k2, count: r.n, value: r.v } : { key: r.k, count: r.n, value: r.v }));
      // Kanban: the first records of each column
      const per = Math.min(+g.perGroup || 0, 200);
      if (per && x.type !== 'multiselect' && !g.field2) {
        for (const gr of out.groups) {
          const kArgs = [], k = groupKey(form, x.name, g.unit, kArgs);
          const rs = db.prepare(`SELECT r.* FROM records r WHERE ${W} AND ${k} = ? ORDER BY ${order} LIMIT ?`).all(...wArgs, ...kArgs, gr.key, ...oArgs, per);
          gr.records = rs.map((row) => shape(app, form, p, me, row));
        }
      }
    }
    const all = [...out.records, ...(out.groups || []).flatMap((g) => g.records || [])];
    out.titles = lookupTitles(app, form, me, all);
    out.ms = Date.now() - t0;
    return out;
  }

  async function handle(req, res, parts, url, me) {
    // /api/apps/:app/forms/:form/(query|titles|records/bulk|clear)
    if (parts[0] !== 'api' || parts[1] !== 'apps' || parts[3] !== 'forms') return false;
    const action = parts[5] === 'records' && parts[6] === 'bulk' && parts.length === 7 ? 'bulk' : parts.length === 6 ? parts[5] : null;
    if (!['query', 'titles', 'bulk', 'clear'].includes(action)) return false;
    if (!me) throw new HttpError(401, 'Not signed in');
    need(me.role !== 'portal' && ctx.canSeeApp(me, parts[2]), 'You do not have access to this app');
    const row = ctx.liveRow(db.prepare('SELECT * FROM apps WHERE id = ?').get(parts[2]), me, url.searchParams.get('env'));
    if (!row) throw new HttpError(404, 'App not found');
    const app = { ...JSON.parse(row.definition), id: row.id, name: row.name };
    const form = (app.forms || []).find((f) => f.id === parts[4] || f.name === parts[4]);
    if (!form) throw new HttpError(404, 'Form not found');

    if (action === 'query' && req.method === 'POST') return send(res, 200, runQuery(app, form, me, await readBody(req))), true;
    if (action === 'titles' && req.method === 'GET') {
      const ids = (url.searchParams.get('ids') || '').split(',').filter(Boolean);
      if (ids.length) return send(res, 200, { items: Object.entries(titlesFor(app, me, form.id, ids)).map(([id, title]) => ({ id, title })) }), true;
      const tf = titleField(app, form.id), limit = Math.min(+url.searchParams.get('limit') || 20, 100);
      const r = runQuery(app, form, me, { search: url.searchParams.get('q') || '', limit, sort: tf ? { field: tf, dir: 1 } : null });
      return send(res, 200, { total: r.total, items: r.records.map((x) => ({ id: x.id, title: String((tf && x.data[tf]) ?? x.id) })) }), true;
    }
    if (action === 'clear' && req.method === 'POST') {
      need(canBuild(me), 'Only admins and developers can clear a form');
      ctx.pauseHistory?.(true);
      let n; try { n = db.prepare('DELETE FROM records WHERE app_id = ? AND form_id = ?').run(app.id, form.id).changes; } finally { ctx.pauseHistory?.(false); }
      ctx.auditLog?.('form.cleared', { appId: app.id, target: form.name, records: n });
      return send(res, 200, { deleted: n }), true;
    }
    if (action === 'bulk' && req.method === 'POST') {
      const b = await readBody(req);
      if (!Array.isArray(b.records) || b.records.length > MAX_LIMIT) throw new HttpError(400, `Send 1–${MAX_LIMIT} records at a time`);
      const p = ctx.perms.policy(me, app, app.id, form.id);
      need(p.create, `You can't add ${form.name} records`);
      // Lookup values given as titles (e.g. from a CSV) → record ids
      const lookups = b.lookupByTitle ? form.fields.filter((x) => x.type === 'lookup' && x.lookupForm) : [];
      const byTitle = new Map();
      for (const x of lookups) {
        const tf = titleField(app, x.lookupForm); if (!tf) continue;
        const want = [...new Set(b.records.map((d) => d?.[x.name]).filter((v) => typeof v === 'string' && v))];
        const m = new Map();
        for (let i = 0; i < want.length; i += 500) {
          const chunk = want.slice(i, i + 500);
          for (const r of db.prepare(`SELECT id, json_extract(data, ?) AS t FROM records WHERE app_id = ? AND form_id = ? AND (id IN (${chunk.map(() => '?').join(',')}) OR json_extract(data, ?) IN (${chunk.map(() => '?').join(',')}))`).all(pathOf(tf), app.id, x.lookupForm, ...chunk, pathOf(tf), ...chunk)) {
            if (chunk.includes(r.id)) m.set(r.id, r.id); if (!m.has(r.t)) m.set(String(r.t), r.id);
          }
        }
        byTitle.set(x.name, m);
      }
      const errors = [], run = new ctx.WorkflowRun(app.id, app, me); let created = 0;
      ctx.tx(() => {
        b.records.forEach((d, i) => {
          try {
            if (!d || typeof d !== 'object' || Array.isArray(d)) throw new HttpError(400, 'Not a record');
            const input = { ...d };
            for (const [name, m] of byTitle) if (input[name]) input[name] = m.get(String(input[name])) || '';
            const rec = { id: ctx.newId(), createdAt: Date.now(), updatedAt: null, createdBy: me.id, data: ctx.cleanData(form, ctx.perms.guardInput(p, input, null), {}, { defaults: true }) };
            db.prepare('INSERT INTO records (id, app_id, form_id, data, created_at, updated_at, created_by) VALUES (?, ?, ?, ?, ?, NULL, ?)').run(rec.id, app.id, form.id, JSON.stringify(rec.data), rec.createdAt, me.id);
            run.fire(form, rec, 'create'); created++;
          } catch (e) { if (!(e instanceof HttpError)) throw e; errors.push({ index: i, error: e.message }); }
        });
      });
      run.finish();
      return send(res, 200, { created, errors: errors.slice(0, 200), errorCount: errors.length, messages: [...new Set(run.messages)].slice(0, 20) }), true;
    }
    throw new HttpError(405, 'Method not allowed');
  }
  return { handle, THRESHOLD, runQuery };
};
