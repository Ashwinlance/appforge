// Feature #39 – MCP access: AI assistants (Claude Desktop/Code, other MCP clients and agents) can use AppForge apps.
// Model Context Protocol over "Streamable HTTP", stateless, JSON responses:  POST /api/mcp  (JSON-RPC 2.0)
// Authentication: the person's API key (My account → API key) as "Authorization: Bearer <key>", or their session.
// Every tool acts as that person: app access, roles, record rules, hidden fields, publishing, validation, workflows and
// record history apply exactly as in the app. Browser pages from other sites are refused (Origin check), which also
// protects against DNS-rebinding attacks on a local server.
const PROTOCOLS = ['2025-06-18', '2025-03-26', '2024-11-05'];
const LIMIT = 100;

module.exports = function mcp(ctx) {
  const { db, send, readBody, HttpError, canBuild } = ctx;
  const S = { type: 'string' };
  const appForm = { app: { ...S, description: 'App name or id (see list_apps)' }, form: { ...S, description: 'Form name or id' } };
  const OPS = ['=', '!=', 'contains', 'not contains', 'starts', '>', '<', '>=', '<=', 'between', 'in', 'not in', 'empty', 'not empty'];
  const filterSchema = { type: 'array', description: 'Conditions that must all match (or any, see match)', items: { type: 'object', properties: {
    field: { ...S, description: 'Field link name' },
    op: { type: 'string', enum: ['=', '!=', 'contains', 'not contains', 'starts', '>', '<', '>=', '<=', 'between', 'in', 'not in', 'empty', 'not empty', 'before', 'after', 'on'] },
    value: { description: 'Value to compare with (a list for in / not in; YYYY-MM-DD for dates)' }, value2: { description: 'Upper bound for between' } }, required: ['field', 'op'] } };
  const TOOLS = [
    { name: 'list_apps', title: 'List apps', description: 'The AppForge apps you can use, with their forms and record counts.', inputSchema: { type: 'object', properties: {} }, annotations: { readOnlyHint: true, openWorldHint: false } },
    { name: 'describe_form', title: 'Describe a form', description: 'The fields of a form: link name, label, type, choices, whether mandatory, and which form a lookup points to.', inputSchema: { type: 'object', properties: appForm, required: ['app', 'form'] }, annotations: { readOnlyHint: true, openWorldHint: false } },
    { name: 'search_records', title: 'Search records', description: 'Find records in a form with conditions, free-text search and sorting. Lookup values come back as {id, title}.', inputSchema: { type: 'object', properties: { ...appForm, filters: filterSchema, match: { type: 'string', enum: ['all', 'any'] }, search: { ...S, description: 'Free text matched against every visible field' }, sort_field: S, sort_desc: { type: 'boolean' }, limit: { type: 'integer', minimum: 1, maximum: LIMIT }, offset: { type: 'integer', minimum: 0 } }, required: ['app', 'form'] }, annotations: { readOnlyHint: true, openWorldHint: false } },
    { name: 'summarize_records', title: 'Summarize records', description: 'Count, sum, average, minimum or maximum over the matching records, optionally grouped by a field (dates group by day/week/month/year).', inputSchema: { type: 'object', properties: { ...appForm, agg: { type: 'string', enum: ['count', 'sum', 'avg', 'min', 'max'] }, field: { ...S, description: 'Number field for sum/avg/min/max' }, group_by: { ...S, description: 'Field to group by (optional)' }, date_unit: { type: 'string', enum: ['day', 'week', 'month', 'year'] }, filters: filterSchema, match: { type: 'string', enum: ['all', 'any'] } }, required: ['app', 'form'] }, annotations: { readOnlyHint: true, openWorldHint: false } },
    { name: 'get_record', title: 'Get a record', description: 'One record by id.', inputSchema: { type: 'object', properties: { ...appForm, id: S }, required: ['app', 'form', 'id'] }, annotations: { readOnlyHint: true, openWorldHint: false } },
    { name: 'create_record', title: 'Create a record', description: 'Add a record. data maps field link names to values; lookups accept the linked record’s id or title. The form’s workflows run.', inputSchema: { type: 'object', properties: { ...appForm, data: { type: 'object', additionalProperties: true } }, required: ['app', 'form', 'data'] }, annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false } },
    { name: 'update_record', title: 'Update a record', description: 'Change some fields of a record (fields not given keep their value). The form’s workflows run.', inputSchema: { type: 'object', properties: { ...appForm, id: S, data: { type: 'object', additionalProperties: true } }, required: ['app', 'form', 'id', 'data'] }, annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false } },
    { name: 'delete_record', title: 'Delete a record', description: 'Permanently delete a record (it stays in record history and backups).', inputSchema: { type: 'object', properties: { ...appForm, id: S }, required: ['app', 'form', 'id'] }, annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false } },
  ];

  // ---------- helpers ----------
  const fail = (msg) => { throw Object.assign(new Error(msg), { tool: true }); };
  function appsOf(me) { return canBuild(me) ? db.prepare('SELECT * FROM apps ORDER BY rowid').all() : db.prepare('SELECT apps.* FROM apps JOIN app_access ON app_access.app_id = apps.id WHERE app_access.user_id = ? ORDER BY apps.rowid').all(me.id); }
  function findApp(me, key) {
    const k = String(key || '').trim().toLowerCase();
    const row = appsOf(me).find((r) => r.id === key) || appsOf(me).find((r) => r.name.toLowerCase() === k);
    if (!row) fail(`No app "${key}" that you can use. Call list_apps to see them.`);
    const live = ctx.liveRow(row, me);
    return { ...JSON.parse(live.definition), id: row.id, name: live.name };
  }
  function findForm(app, key) {
    const k = String(key || '').trim().toLowerCase();
    const f = (app.forms || []).find((x) => x.id === key) || (app.forms || []).find((x) => x.name.toLowerCase() === k);
    if (!f) fail(`No form "${key}" in ${app.name}. Forms: ${(app.forms || []).map((x) => x.name).join(', ')}`);
    return f;
  }
  const policy = (me, app, f) => ctx.perms.policy(me, app, app.id, f.id);
  const visibleForm = (p, f) => (p.full ? f : { ...f, fields: f.fields.filter((x) => !p.hidden.has(x.name)) });
  const DATE = (x) => x && (x.type === 'date' || x.type === 'datetime');
  const nextDay = (d) => { const t = new Date(d + 'T00:00:00Z'); t.setUTCDate(t.getUTCDate() + 1); return t.toISOString().slice(0, 10); };
  // The tool's filter list → the query engine's condition set (date comparisons become date ranges).
  function conds(f, filters, match) {
    // A filter given as one condition instead of a list is accepted; anything else malformed is an error – silently
    // ignoring it would answer about all records (a wrong count is worse than an error).
    if (filters == null || filters === '') return null;
    if (!Array.isArray(filters)) { if (typeof filters === 'object' && filters.field) filters = [filters]; else fail('filters must be a list of {field, op, value}'); }
    if (!filters.length) return null;
    return { match: match === 'any' ? 'any' : 'all', rules: filters.map((r) => {
      if (!r || typeof r !== 'object') fail('each filter must be {field, op, value}');
      const x = f.fields.find((y) => y.name === r.field); if (!x) fail(`No field "${r.field}" in ${f.name}`);
      if (DATE(x) && !['empty', 'not empty'].includes(r.op)) {
        const d = (v) => { const s = String(v ?? ''); if (!/^\d{4}-\d{2}-\d{2}/.test(s)) fail(`${x.label}: use dates like 2026-11-20`); return s.slice(0, 10); };
        switch (r.op) {
          case '=': case 'on': return { field: x.name, op: 'range', value: d(r.value), value2: nextDay(d(r.value)) };
          case 'before': case '<': return { field: x.name, op: 'range', value: null, value2: d(r.value) };
          case '<=': return { field: x.name, op: 'range', value: null, value2: nextDay(d(r.value)) };
          case 'after': case '>': return { field: x.name, op: 'range', value: nextDay(d(r.value)), value2: null };
          case '>=': return { field: x.name, op: 'range', value: d(r.value), value2: null };
          case 'between': return { field: x.name, op: 'range', value: d(r.value), value2: nextDay(d(r.value2)) };
          default: fail(`${x.label} is a date: use on, before, after or between`);
        }
      }
      if (['dropdown', 'radio', 'lookup'].includes(x.type) && (r.op === '=' || r.op === '!=')) return { field: x.name, op: r.op === '=' ? 'in' : 'not in', value: [].concat(r.value ?? '') };
      if (!OPS.includes(r.op)) fail(`Unknown condition "${r.op}" – use one of: ${OPS.join(', ')}`);
      return { field: x.name, op: r.op, value: r.value, value2: r.value2 };
    }) };
  }
  const titleField = (app, formId) => (app.forms || []).find((f) => f.id === formId)?.fields.find((x) => x.type !== 'lookup')?.name;
  function present(app, f, rec, titles) {
    const data = { ...rec.data };
    for (const x of f.fields) if (x.type === 'lookup' && data[x.name]) data[x.name] = { id: data[x.name], title: titles?.[x.lookupForm]?.[data[x.name]] ?? null };
    return { id: rec.id, created_at: new Date(rec.createdAt).toISOString(), updated_at: rec.updatedAt ? new Date(rec.updatedAt).toISOString() : null, data, ...(rec.approval ? { approval: rec.approval.status } : {}) };
  }
  // Lookup values may be given as the linked record's id or its title.
  function resolveLookups(app, f, me, data) {
    const out = { ...data };
    for (const x of f.fields) {
      if (x.type !== 'lookup' || !(x.name in out) || out[x.name] == null || out[x.name] === '') continue;
      const v = typeof out[x.name] === 'object' ? out[x.name].id ?? out[x.name].title : out[x.name];
      const target = (app.forms || []).find((y) => y.id === x.lookupForm), tf = titleField(app, x.lookupForm);
      const byId = db.prepare('SELECT id FROM records WHERE app_id = ? AND form_id = ? AND id = ?').get(app.id, x.lookupForm, String(v));
      if (byId) { out[x.name] = byId.id; continue; }
      const hits = tf ? db.prepare('SELECT id FROM records WHERE app_id = ? AND form_id = ? AND lower(CAST(json_extract(data, ?) AS TEXT)) = lower(?) LIMIT 2').all(app.id, x.lookupForm, `$."${tf}"`, String(v)) : [];
      if (hits.length !== 1) fail(hits.length ? `More than one ${target?.name} record is called "${v}" – use its id` : `No ${target?.name || 'linked'} record "${v}" for ${x.label}`);
      out[x.name] = hits[0].id;
    }
    return out;
  }
  const rowOf = (app, f, id) => db.prepare('SELECT * FROM records WHERE id = ? AND app_id = ? AND form_id = ?').get(String(id), app.id, f.id);
  function writeRun(app, me, fn) {
    const run = new ctx.WorkflowRun(app.id, app, me);
    const result = ctx.tx(() => fn(run));
    run.finish();
    return { ...result, messages: run.messages };
  }
  const httpErr = (e) => { if (e instanceof HttpError) fail(e.message); throw e; };

  // ---------- tools ----------
  const run = {
    list_apps(me) {
      return { apps: appsOf(me).map((row) => {
        const a = { ...JSON.parse(ctx.liveRow(row, me).definition), id: row.id };
        return { id: row.id, name: row.name, forms: (a.forms || []).filter((f) => { const p = policy(me, a, f); return p.full || p.view !== 'none' || p.create; })
          .map((f) => { const p = policy(me, a, f); return { id: f.id, name: f.name, records: p.full || p.view !== 'none' ? ctx.query.runQuery(a, f, me, { limit: 0 }).total : null }; }) };
      }) };
    },
    describe_form(me, a) {
      const app = findApp(me, a.app), f = findForm(app, a.form), p = policy(me, app, f);
      return { app: app.name, form: f.name, id: f.id, can: { view: p.full ? 'all' : p.view, create: !!(p.full || p.create), edit: p.full ? 'all' : p.edit, delete: p.full ? 'all' : p.delete },
        fields: visibleForm(p, f).fields.map((x) => ({ name: x.name, label: x.label, type: x.type, ...(x.required ? { required: true } : {}), ...(x.options ? { choices: x.options } : {}),
          ...(x.type === 'lookup' ? { links_to: (app.forms || []).find((y) => y.id === x.lookupForm)?.name } : {}), ...(x.formula ? { formula: x.formula, read_only: true } : {}),
          ...(p.readonly?.has?.(x.name) ? { read_only: true } : {}), ...(x.subFields ? { columns: x.subFields.map((s) => ({ name: s.name, label: s.label, type: s.type })) } : {}) })) };
    },
    search_records(me, a) {
      const app = findApp(me, a.app), f = findForm(app, a.form);
      const limit = Math.min(Math.max(1, +a.limit || 20), LIMIT);
      const r = ctx.query.runQuery(app, f, me, { filters: conds(f, a.filters, a.match), search: a.search || '', sort: a.sort_field ? { field: a.sort_field, dir: a.sort_desc ? -1 : 1 } : null, limit, offset: Math.max(0, +a.offset || 0) });
      return { total: r.total, returned: r.records.length, offset: Math.max(0, +a.offset || 0), records: r.records.map((x) => present(app, f, x, r.titles)) };
    },
    summarize_records(me, a) {
      const app = findApp(me, a.app), f = findForm(app, a.form), agg = a.agg || 'count';
      if (agg !== 'count' && !a.field) fail(`Give the number field to ${agg}`);
      const base = { filters: conds(f, a.filters, a.match), limit: 0 };
      if (!a.group_by) { const r = ctx.query.runQuery(app, f, me, { ...base, aggregate: { agg, aggField: a.field } }); return { records: r.total, [agg]: agg === 'count' ? r.total : r.value }; }
      const r = ctx.query.runQuery(app, f, me, { ...base, group: { field: a.group_by, unit: a.date_unit || 'month', agg, aggField: a.field } });
      const g = f.fields.find((x) => x.name === a.group_by);
      const titles = g?.type === 'lookup' ? Object.fromEntries((r.groups || []).filter((x) => x.key).map((x) => [x.key, db.prepare('SELECT data FROM records WHERE id = ?').get(x.key)])) : {};
      return { records: r.total, groups: (r.groups || []).map((x) => ({ [a.group_by]: g?.type === 'lookup' && titles[x.key] ? JSON.parse(titles[x.key].data)[titleField(app, g.lookupForm)] ?? x.key : x.key || '(none)', records: x.count, ...(agg !== 'count' ? { [agg]: x.value } : {}) })) };
    },
    get_record(me, a) {
      const app = findApp(me, a.app), f = findForm(app, a.form), p = policy(me, app, f), row = rowOf(app, f, a.id);
      if (!row || !ctx.perms.canSee(p, me, row)) fail(`No ${f.name} record ${a.id} that you can see`);
      const rec = ctx.withApproval(ctx.recOut(row), app); rec.data = ctx.perms.strip(p, rec.data);
      const titles = {};
      for (const x of f.fields) if (x.type === 'lookup' && rec.data[x.name]) { const t = db.prepare('SELECT data FROM records WHERE id = ?').get(rec.data[x.name]); (titles[x.lookupForm] ||= {})[rec.data[x.name]] = t ? JSON.parse(t.data)[titleField(app, x.lookupForm)] ?? null : null; }
      return { record: present(app, f, rec, titles) };
    },
    create_record(me, a) {
      const app = findApp(me, a.app), f = findForm(app, a.form), p = policy(me, app, f);
      if (!p.create) fail(`You can't add ${f.name} records`);
      if (!a.data || typeof a.data !== 'object' || Array.isArray(a.data)) fail('data must be an object of field link names and values');
      let data; try { data = ctx.cleanData(f, ctx.perms.guardInput(p, resolveLookups(app, f, me, a.data), null), {}, { defaults: true }); } catch (e) { httpErr(e); }
      const out = writeRun(app, me, (run) => {
        const rec = { id: ctx.newId(), createdAt: Date.now(), updatedAt: null, createdBy: me.id, data };
        db.prepare('INSERT INTO records (id, app_id, form_id, data, created_at, updated_at, created_by) VALUES (?, ?, ?, ?, ?, NULL, ?)').run(rec.id, app.id, f.id, JSON.stringify(data), rec.createdAt, me.id);
        run.fire(f, rec, 'create');
        return { id: rec.id, data: ctx.perms.strip(p, rec.data) };
      });
      return { created: out.id, data: out.data, ...(out.messages.length ? { messages: out.messages } : {}) };
    },
    update_record(me, a) {
      const app = findApp(me, a.app), f = findForm(app, a.form), p = policy(me, app, f), row = rowOf(app, f, a.id);
      if (!row || !ctx.perms.canSee(p, me, row)) fail(`No ${f.name} record ${a.id} that you can see`);
      if (!ctx.perms.canEdit(p, me, row)) fail(`You can't edit this ${f.name} record`);
      if (!a.data || typeof a.data !== 'object' || Array.isArray(a.data)) fail('data must be an object of field link names and values');
      const prev = JSON.parse(row.data);
      let data; try { data = ctx.cleanData(f, ctx.perms.guardInput(p, resolveLookups(app, f, me, a.data), prev), prev); } catch (e) { httpErr(e); }
      const out = writeRun(app, me, (run) => {
        const rec = { ...ctx.recOut(row), updatedAt: Date.now(), data };
        db.prepare('UPDATE records SET data = ?, updated_at = ? WHERE id = ?').run(JSON.stringify(data), rec.updatedAt, row.id);
        run.fire(f, rec, 'edit');
        return { data: ctx.perms.strip(p, rec.data) };
      });
      return { updated: row.id, data: out.data, ...(out.messages.length ? { messages: out.messages } : {}) };
    },
    delete_record(me, a) {
      const app = findApp(me, a.app), f = findForm(app, a.form), p = policy(me, app, f), row = rowOf(app, f, a.id);
      if (!row || !ctx.perms.canSee(p, me, row)) fail(`No ${f.name} record ${a.id} that you can see`);
      if (!ctx.perms.canDelete(p, me, row)) fail(`You can't delete this ${f.name} record`);
      const out = writeRun(app, me, (run) => { db.prepare('DELETE FROM records WHERE id = ?').run(row.id); run.fire(f, ctx.recOut(row), 'delete'); return {}; });
      return { deleted: row.id, ...(out.messages.length ? { messages: out.messages } : {}) };
    },
  };

  // ---------- JSON-RPC ----------
  const ok = (id, result) => ({ jsonrpc: '2.0', id, result });
  const err = (id, code, message) => ({ jsonrpc: '2.0', id: id ?? null, error: { code, message } });
  function dispatch(msg, me) {
    if (!msg || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') return err(msg?.id, -32600, 'Invalid request');
    const isNote = msg.id === undefined || msg.id === null;
    if (isNote) return null;   // notifications (e.g. notifications/initialized) need no answer
    switch (msg.method) {
      case 'initialize': {
        const want = msg.params?.protocolVersion;
        return ok(msg.id, { protocolVersion: PROTOCOLS.includes(want) ? want : PROTOCOLS[0], capabilities: { tools: { listChanged: false } },
          serverInfo: { name: 'AppForge', title: 'AppForge', version: ctx.version },
          instructions: `You are connected to AppForge as ${me.name}. Use list_apps, then describe_form before searching or changing records. Everything happens with ${me.name}'s permissions.` });
      }
      case 'ping': return ok(msg.id, {});
      case 'tools/list': return ok(msg.id, { tools: TOOLS });
      case 'tools/call': {
        const name = msg.params?.name, args = msg.params?.arguments || {};
        if (!run[name]) return err(msg.id, -32602, `Unknown tool: ${name}`);
        try {
          const result = run[name](me, args);
          if (TOOLS.find((t) => t.name === name).annotations.readOnlyHint === false) ctx.auditLog?.('mcp.' + name, { target: `${args.app} / ${args.form}${args.id ? ' / ' + args.id : ''}` });
          return ok(msg.id, { content: [{ type: 'text', text: JSON.stringify(result, null, 1) }], structuredContent: result });
        } catch (e) {
          if (e.tool || e instanceof HttpError) return ok(msg.id, { content: [{ type: 'text', text: e.message }], isError: true });
          ctx.log.error('mcp tool failed', { err: e, tool: name });
          return ok(msg.id, { content: [{ type: 'text', text: 'The tool failed on the server.' }], isError: true });
        }
      }
    }
    return err(msg.id, -32601, `Method not found: ${msg.method}`);
  }

  async function handle(req, res, parts, url, me) {
    if (parts[0] !== 'api' || parts[1] !== 'mcp' || parts.length !== 2) return false;
    if (req.method !== 'POST') { res.writeHead(405, { Allow: 'POST', 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Use POST (this server answers each request directly; it has no event stream)' })); return true; }
    if (!me) { res.writeHead(401, { 'Content-Type': 'application/json', 'WWW-Authenticate': 'Bearer realm="AppForge"' }); res.end(JSON.stringify(err(null, -32001, 'Sign in with your AppForge API key: Authorization: Bearer <key>'))); return true; }
    if (me.role === 'portal') throw new HttpError(403, 'Portal accounts cannot use MCP');
    ctx.rateLimit('mcp|' + me.id, 600, 60e3, 'Too many MCP requests – try again in a minute');
    let body; try { body = await readBody(req); } catch (e) { return send(res, 400, err(null, -32700, 'Parse error')), true; }
    const batch = Array.isArray(body), replies = (batch ? body : [body]).slice(0, 50).map((m) => dispatch(m, me)).filter(Boolean);
    if (!replies.length) { res.writeHead(202); res.end(); return true; }
    return send(res, 200, batch ? replies : replies[0]), true;
  }
  ctx.mcpRun = run; ctx.mcpTools = TOOLS;   // the in-app assistant and agents (#38) use the same tools
  return { handle, tools: TOOLS };
};
