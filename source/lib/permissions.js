// Feature #31 – advanced permissions: custom roles per app, record-level and field-level rules, enforced on the server.
// App definition:
//   permissions: { defaultRoleId?: string, roles: [{ id, name, forms: { [formId]: {
//       view:   'all' | 'own' | 'rule' | 'none',   rule: { match: 'all'|'any', rules: [{ field, op, value }] },
//       create: true|false,
//       edit:   'all' | 'own' | 'none',            delete: 'all' | 'own' | 'none',
//       hidden: [field names], readonly: [field names] } } }] }
// • Admins and developers always have full access. Users (role "user") get the custom role assigned to them in
//   this app (Build → Permissions), else the app's default role, else the standard behaviour (see everything,
//   add, edit everything, delete only their own records).
// • A custom role that doesn't mention a form gives no access to that form.
// • Rule values can use $me.email, $me.name and $me.id – e.g. "Sales rep = $me.email".
// • Hidden fields are never sent to the user; hidden and read-only fields keep their stored value when the user saves.
//   GET /api/apps/:app/members            – admins/developers: users with access and their app role
//   PUT /api/apps/:app/members/:userId    – { roleId | null }
module.exports = function permissions(ctx) {
  const { db, send, readBody, HttpError, need, canBuild } = ctx;
  if (!db.prepare('PRAGMA table_info(app_access)').all().some((c) => c.name === 'role_id')) db.exec('ALTER TABLE app_access ADD COLUMN role_id TEXT');
  const roleOf = db.prepare('SELECT role_id FROM app_access WHERE user_id = ? AND app_id = ?');
  const FULL = Object.freeze({ full: true, view: 'all', create: true, edit: 'all', delete: 'all', hidden: new Set(), readonly: new Set() });
  const STANDARD = Object.freeze({ view: 'all', create: true, edit: 'all', delete: 'own', hidden: new Set(), readonly: new Set(), role: null });

  // The rules that apply to `me` for one form.
  function policy(me, def, appId, formId) {
    if (!me || canBuild(me)) return FULL;
    const roles = def.permissions?.roles || [];
    const roleId = roleOf.get(me.id, appId)?.role_id || def.permissions?.defaultRoleId;
    const role = roleId && roles.find((r) => r.id === roleId);
    if (!role) return STANDARD;
    const p = role.forms?.[formId];
    if (!p) return { view: 'none', create: false, edit: 'none', delete: 'none', hidden: new Set(), readonly: new Set(), role: role.name };
    return { view: p.view || 'none', rule: p.rule, create: !!p.create, edit: p.edit || 'none', delete: p.delete || 'none',
      hidden: new Set(p.hidden || []), readonly: new Set(p.readonly || []), role: role.name };
  }
  const token = (v, me) => (typeof v === 'string' ? v.replace(/\$me\.(email|name|id)\b/g, (_, k) => String(me[k] ?? '')) : v);
  function ruleOk(r, data, me) {
    const v = data[r.field], empty = v == null || v === '' || (Array.isArray(v) && !v.length);
    const want = Array.isArray(r.value) ? r.value.map((x) => token(x, me)) : token(r.value, me);
    const s = String(Array.isArray(v) ? v.join(', ') : v ?? '').toLowerCase(), w = String(want ?? '').toLowerCase();
    switch (r.op) {
      case 'empty': return empty; case 'not empty': return !empty;
      case '=': return s === w; case '!=': return s !== w;
      case 'contains': return s.includes(w);
      case 'in': return [].concat(want ?? []).map((x) => String(x).toLowerCase()).includes(s);
      case 'not in': return ![].concat(want ?? []).map((x) => String(x).toLowerCase()).includes(s);
      case '>': return Number(v) > Number(want); case '<': return Number(v) < Number(want);
      case '>=': return Number(v) >= Number(want); case '<=': return Number(v) <= Number(want);
    }
    return false;
  }
  const ruleSetOk = (set, data, me) => { const rules = set?.rules || []; if (!rules.length) return true; const res = rules.map((r) => ruleOk(r, data, me)); return set.match === 'any' ? res.some(Boolean) : res.every(Boolean); };
  const own = (rec, me) => (rec.createdBy ?? rec.created_by) === me.id;
  const dataOf = (rec) => (typeof rec.data === 'string' ? JSON.parse(rec.data) : rec.data || {});
  function canSee(p, me, rec) {
    if (p.full || p.view === 'all') return true;
    if (p.view === 'own') return own(rec, me);
    if (p.view === 'rule') return ruleSetOk(p.rule, dataOf(rec), me);
    return false;
  }
  const canChange = (mode, p, me, rec) => (p.full ? true : !canSee(p, me, rec) ? false : mode === 'all' ? true : mode === 'own' ? own(rec, me) : false);
  const canEdit = (p, me, rec) => canChange(p.edit, p, me, rec);
  const canDelete = (p, me, rec) => canChange(p.delete, p, me, rec);
  const strip = (p, data) => { if (p.full || !p.hidden.size) return data; const out = {}; for (const [k, v] of Object.entries(data || {})) if (!p.hidden.has(k)) out[k] = v; return out; };
  // What the user sends: hidden and read-only fields can't be set – they keep their stored value (or stay unset).
  function guardInput(p, input, prev) {
    if (p.full || (!p.hidden.size && !p.readonly.size)) return input;
    const out = { ...(input || {}) };
    for (const k of [...p.hidden, ...p.readonly]) { if (prev && k in prev) out[k] = prev[k]; else delete out[k]; }
    return out;
  }
  // Filter a whole app (as returned by fullApp) for one user, and tell the browser what it may do.
  function filterApp(app, me) {
    const mine = { forms: {} };
    for (const f of app.forms || []) {
      const p = policy(me, app, app.id, f.id);
      if (!p.full) app.records[f.id] = (app.records[f.id] || []).filter((r) => canSee(p, me, r)).map((r) => ({ ...r, data: strip(p, r.data), canEdit: canEdit(p, me, r), canDelete: canDelete(p, me, r) }));
      mine.forms[f.id] = { view: p.view, create: p.create, edit: p.edit, delete: p.delete, hidden: [...p.hidden], readonly: [...p.readonly] };
      if (p.role) mine.role = p.role;
    }
    if (!canBuild(me)) delete app.permissions;          // users don't need everyone's rules
    app.myPermissions = mine;
    return app;
  }
  // A record as this user may see it (hidden fields removed).
  const outRec = (me, def, appId, formId, rec) => { const p = policy(me, def, appId, formId); return p.full || !rec ? rec : { ...rec, data: strip(p, rec.data) }; };
  // For the record-history endpoint: which fields may this user see, and may they see this record at all?
  ctx.visibleFieldNames = (me, def, formId, appId) => { const f = (def.forms || []).find((x) => x.id === formId); const p = policy(me, def, appId, formId); return p.full || !f ? null : new Set(f.fields.map((x) => x.name).filter((n) => !p.hidden.has(n))); };
  ctx.canSeeRecordRow = (me, def, appId, row) => canSee(policy(me, def, appId, row.form_id), me, row);

  async function handle(req, res, parts, url, me) {
    if (parts[0] !== 'api' || parts[1] !== 'apps' || parts[3] !== 'members') return false;
    if (!me) throw new HttpError(401, 'Not signed in');
    need(canBuild(me), 'Only admins and developers can manage permissions');
    const appId = parts[2], row = db.prepare('SELECT * FROM apps WHERE id = ?').get(appId);
    if (!row) throw new HttpError(404, 'App not found');
    if (parts.length === 4 && req.method === 'GET') {
      const rows = db.prepare("SELECT u.id, u.name, u.email, u.role, a.role_id FROM app_access a JOIN users u ON u.id = a.user_id WHERE a.app_id = ? AND u.role = 'user' ORDER BY u.name").all(appId);
      return send(res, 200, rows.map((r) => ({ id: r.id, name: r.name, email: r.email, roleId: r.role_id || null }))), true;
    }
    if (parts.length === 5 && req.method === 'PUT') {
      const b = await readBody(req), def = JSON.parse(row.definition);
      const roleId = b.roleId || null;
      if (roleId && !(def.permissions?.roles || []).some((r) => r.id === roleId)) throw new HttpError(400, 'No such role in this app');
      const r = db.prepare('UPDATE app_access SET role_id = ? WHERE user_id = ? AND app_id = ?').run(roleId, parts[4], appId);
      if (!r.changes) throw new HttpError(404, 'That user has no access to this app');
      ctx.auditLog?.('permissions.role_assigned', { appId, target: parts[4], roleId: roleId || 'standard' });
      return send(res, 200, { ok: true }), true;
    }
    throw new HttpError(404, 'No such endpoint');
  }
  return { handle, policy, canSee, canEdit, canDelete, strip, guardInput, filterApp, outRec, token };
};
