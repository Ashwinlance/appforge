/* AppForge – Build → Permissions (#31): custom roles with per-form record and field rules, and who has which role.
   The server enforces everything (lib/permissions.js); this page only edits the rules.
   Uses the main page's globals (app, call, esc, toast, save, render, uid, EXT). */
(function () {
  const VIEW = [['all', 'All records'], ['own', 'Only records they created'], ['rule', 'Records matching a rule'], ['none', 'Nothing']];
  const CHANGE = [['all', 'Any visible record'], ['own', 'Only their own'], ['none', 'No']];
  const OPS = [['=', 'is'], ['!=', 'is not'], ['contains', 'contains'], ['>', '>'], ['<', '<'], ['>=', '≥'], ['<=', '≤'], ['empty', 'is empty'], ['not empty', 'is not empty']];
  let PE = null, PE_APP = null, MEMBERS = null, MEMBERS_ERR = '';
  const opts = (list, cur) => list.map(([v, l]) => `<option value="${v}" ${v === cur ? 'selected' : ''}>${esc(l)}</option>`).join('');
  const blankForm = () => ({ view: 'all', create: true, edit: 'all', delete: 'own', hidden: [], readonly: [] });

  function draft(a) {
    if (!PE || PE_APP !== a.id) { PE = JSON.parse(JSON.stringify(a.permissions || { roles: [] })); PE.roles ||= []; PE_APP = a.id; MEMBERS = null; loadMembers(a); }
    return PE;
  }
  const dirty = (a) => JSON.stringify(PE) !== JSON.stringify(a.permissions || { roles: [] });
  async function loadMembers(a) {
    try { MEMBERS = await call('GET', `api/apps/${a.id}/members`); MEMBERS_ERR = ''; } catch (e) { MEMBERS = []; MEMBERS_ERR = e.message; }
    if (V.sec === 'permissions') render();
  }

  function ruleEd(ri, fid, p, f) {
    const rules = p.rule?.rules || [];
    return `<div style="margin:6px 0 0 0;padding:8px;border-left:3px solid var(--line)">
      <div class="row" style="gap:6px"><span class="muted">Show records where</span><select style="width:auto" onchange="peSet(${ri},'${fid}','match',this.value)">${opts([['all', 'all'], ['any', 'any']], p.rule?.match || 'all')}</select><span class="muted">of these are true:</span></div>
      ${rules.map((r, i) => `<div class="row" style="gap:6px;margin-top:4px">
        <select style="width:auto" onchange="peRule(${ri},'${fid}',${i},'field',this.value)">${f.fields.map((x) => `<option value="${esc(x.name)}" ${x.name === r.field ? 'selected' : ''}>${esc(x.label)}</option>`).join('')}</select>
        <select style="width:auto" onchange="peRule(${ri},'${fid}',${i},'op',this.value)">${opts(OPS, r.op)}</select>
        ${['empty', 'not empty'].includes(r.op) ? '' : `<input style="width:180px" value="${esc(r.value ?? '')}" placeholder="value or $me.email" onchange="peRule(${ri},'${fid}',${i},'value',this.value)">`}
        <button class="sm" onclick="peRuleDel(${ri},'${fid}',${i})">✕</button></div>`).join('')}
      <button class="sm" style="margin-top:6px" onclick="peRuleAdd(${ri},'${fid}')">+ Condition</button>
      <div class="muted" style="font-size:12px;margin-top:4px">Use <code>$me.email</code>, <code>$me.name</code> or <code>$me.id</code> for the signed-in user – e.g. “Sales rep is $me.email”.</div></div>`;
  }
  const fieldChecks = (ri, fid, f, key, p) => f.fields.filter((x) => x.type !== 'formula' || key === 'hidden').map((x) =>
    `<label class="row" style="display:inline-flex;margin-right:10px;gap:4px"><input type="checkbox" ${(p[key] || []).includes(x.name) ? 'checked' : ''} onchange="peField(${ri},'${fid}','${key}','${esc(x.name)}',this.checked)">${esc(x.label)}</label>`).join('') || '<span class="muted">no fields</span>';

  function roleCard(a, role, ri) {
    return `<div class="card" style="margin-bottom:12px">
      <div class="row"><input style="max-width:280px;font-weight:600" aria-label="Role name" value="${esc(role.name)}" onchange="peName(${ri},this.value)"><span style="flex:1"></span><button class="sm danger" onclick="peDelRole(${ri})">Delete role</button></div>
      ${a.forms.map((f) => {
        const p = role.forms?.[f.id];
        if (!p) return `<div style="padding:10px 0;border-top:1px solid var(--line)" class="row"><b style="flex:1">${esc(f.name)}</b><span class="muted">No access</span><button class="sm" onclick="peGrant(${ri},'${f.id}')">Give access</button></div>`;
        return `<div style="padding:10px 0;border-top:1px solid var(--line)">
          <div class="row"><b style="flex:1">${esc(f.name)}</b><button class="sm" onclick="peRevoke(${ri},'${f.id}')">Remove access</button></div>
          <div class="row" style="gap:14px;margin-top:6px;flex-wrap:wrap">
            <label class="row" style="gap:4px"><span class="muted">Can see</span><select style="width:auto" onchange="peSet(${ri},'${f.id}','view',this.value)">${opts(VIEW, p.view)}</select></label>
            <label class="row" style="gap:4px"><input type="checkbox" ${p.create ? 'checked' : ''} onchange="peSet(${ri},'${f.id}','create',this.checked)"> Can add</label>
            <label class="row" style="gap:4px"><span class="muted">Can edit</span><select style="width:auto" onchange="peSet(${ri},'${f.id}','edit',this.value)">${opts(CHANGE, p.edit)}</select></label>
            <label class="row" style="gap:4px"><span class="muted">Can delete</span><select style="width:auto" onchange="peSet(${ri},'${f.id}','delete',this.value)">${opts(CHANGE, p.delete)}</select></label></div>
          ${p.view === 'rule' ? ruleEd(ri, f.id, p, f) : ''}
          <div style="margin-top:6px"><span class="muted">Hidden fields:</span> ${fieldChecks(ri, f.id, f, 'hidden', p)}</div>
          <div style="margin-top:4px"><span class="muted">Read-only fields:</span> ${fieldChecks(ri, f.id, f, 'readonly', p)}</div></div>`;
      }).join('')}</div>`;
  }

  function membersHTML(a) {
    const saved = a.permissions?.roles || [];
    if (!MEMBERS) return '<p class="muted">Loading…</p>';
    if (MEMBERS_ERR) return `<p class="req">${esc(MEMBERS_ERR)}</p>`;
    if (!MEMBERS.length) return '<p class="muted">No users have access to this app yet. Give access under Users (admins).</p>';
    return `<table><thead><tr><th>User</th><th>Email</th><th>Role in this app</th></tr></thead><tbody>${MEMBERS.map((u) => `<tr><td>${esc(u.name)}</td><td>${esc(u.email)}</td>
      <td><select style="width:auto" aria-label="Role for ${esc(u.name)}" onchange="peAssign('${u.id}',this.value)"><option value="">${a.permissions?.defaultRoleId ? 'App default' : 'Standard access'}</option>${saved.map((r) => `<option value="${r.id}" ${r.id === u.roleId ? 'selected' : ''}>${esc(r.name)}</option>`).join('')}</select></td></tr>`).join('')}</tbody></table>`;
  }

  function renderPermissions(a) {
    const pe = draft(a), d = dirty(a);
    return `<div class="top"><h1>Permissions</h1><button onclick="peAddRole()">+ New role</button><button class="primary" ${d ? '' : 'disabled'} onclick="peSave()">Save roles</button>${d ? '<button onclick="peReset()">Discard changes</button>' : ''}</div>
      <p class="muted" style="margin-top:-8px">Admins and developers always see everything. Users get the role chosen for them below; without one they get the app's default role, or standard access (see and edit all records, delete their own). The server enforces these rules for the app, the REST API and record history – hidden fields are never sent to the user.</p>
      <div class="card" style="margin-bottom:12px"><label class="row" style="gap:8px"><b>Default role for users</b><select style="width:auto" onchange="PE_def(this.value)"><option value="">Standard access</option>${pe.roles.map((r) => `<option value="${r.id}" ${r.id === pe.defaultRoleId ? 'selected' : ''}>${esc(r.name)}</option>`).join('')}</select></label></div>
      ${pe.roles.map((r, i) => roleCard(a, r, i)).join('') || '<div class="card muted" style="margin-bottom:12px">No custom roles yet. Everyone with access has standard access.</div>'}
      <h2 style="margin-top:20px">Who has which role</h2>${d ? '<p class="muted">Save the roles first to assign new or renamed ones.</p>' : ''}<div class="card tablewrap">${membersHTML(a)}</div>`;
  }

  const F = (ri, fid) => PE.roles[ri].forms[fid];
  Object.assign(window, {
    peAddRole() { PE.roles.push({ id: uid(), name: 'New role', forms: Object.fromEntries(app().forms.map((f) => [f.id, blankForm()])) }); render(); },
    peDelRole(ri) { if (!confirm(`Delete the role "${PE.roles[ri].name}"? Users with it go back to the default.`)) return; if (PE.defaultRoleId === PE.roles[ri].id) delete PE.defaultRoleId; PE.roles.splice(ri, 1); render(); },
    peName(ri, v) { PE.roles[ri].name = v.trim() || 'Role'; render(); },
    PE_def(v) { if (v) PE.defaultRoleId = v; else delete PE.defaultRoleId; render(); },
    peGrant(ri, fid) { (PE.roles[ri].forms ||= {})[fid] = blankForm(); render(); },
    peRevoke(ri, fid) { delete PE.roles[ri].forms[fid]; render(); },
    peSet(ri, fid, k, v) { const p = F(ri, fid); if (k === 'match') (p.rule ||= { match: 'all', rules: [] }).match = v; else p[k] = v;
      if (k === 'view' && v === 'rule' && !p.rule?.rules?.length) p.rule = { match: 'all', rules: [{ field: app().forms.find((f) => f.id === fid).fields[0]?.name, op: '=', value: '$me.email' }] };
      render(); },
    peRule(ri, fid, i, k, v) { F(ri, fid).rule.rules[i][k] = v; render(); },
    peRuleAdd(ri, fid) { const p = F(ri, fid); (p.rule ||= { match: 'all', rules: [] }).rules.push({ field: app().forms.find((f) => f.id === fid).fields[0]?.name, op: '=', value: '' }); render(); },
    peRuleDel(ri, fid, i) { F(ri, fid).rule.rules.splice(i, 1); render(); },
    peField(ri, fid, key, name, on) { const p = F(ri, fid); p[key] = (p[key] || []).filter((n) => n !== name); if (on) p[key].push(name); },
    peReset() { PE = null; render(); },
    peSave() {
      if (PE.roles.some((r) => Object.values(r.forms || {}).some((p) => p.view === 'rule' && !p.rule?.rules?.length))) return toast('A role shows "records matching a rule" but has no conditions');
      const a = app(); a.permissions = JSON.parse(JSON.stringify(PE)); save(); toast('Roles saved'); render();
    },
    async peAssign(userId, roleId) {
      try { await call('PUT', `api/apps/${app().id}/members/${userId}`, { roleId: roleId || null }); const m = MEMBERS.find((x) => x.id === userId); if (m) m.roleId = roleId || null; toast('Role updated'); }
      catch (e) { toast(e.message); loadMembers(app()); }
    },
  });

  EXT.appPages.permissions = renderPermissions;
  EXT.appLinks.push({ sec: 'permissions', label: 'Permissions', api: true });
})();
