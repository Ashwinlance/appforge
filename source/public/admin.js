/* AppForge – System page for admins: health, settings warnings, metrics, backups (#42) and logs (#43).
   Loaded after the main script; uses its globals (call, esc, toast, render, EXT). */
(function () {
  let SYS = null, BK = null, LOGS = null, logLevel = 'warn';
  async function loadSystem() {
    try {
      [SYS, BK, LOGS] = await Promise.all([call('GET', 'api/admin/system'), call('GET', 'api/admin/backups'), call('GET', `api/admin/logs?limit=100&level=${logLevel}`)]);
    } catch (e) { toast(e.message); SYS = { error: e.message }; }
    render();
  }
  const mb = (n) => n < 1 ? `${Math.round(n * 1024)} KB` : `${n.toLocaleString(undefined, { maximumFractionDigits: 1 })} MB`;
  const ago = (iso) => new Date(iso).toLocaleString();
  function renderSystem() {
    if (!SYS) { loadSystem(); return '<div class="muted">Loading…</div>'; }
    if (SYS.error) return `<div class="card">${esc(SYS.error)}</div>`;
    const h = SYS.health, st = { ok: 'var(--ok)', degraded: '#d29922', down: 'var(--danger)' }[h.status];
    const card = (label, value, sub = '') => `<div class="card kpi"><span class="muted">${esc(label)}</span><b>${value}</b>${sub ? `<span class="muted" style="font-size:12px">${sub}</span>` : ''}</div>`;
    return `<div class="top"><h1>System</h1><button onclick="SYS=null;render()">Refresh</button></div>
    <div class="card" style="margin-bottom:14px"><b style="color:${st}">● ${h.status === 'ok' ? 'All systems normal' : h.status === 'degraded' ? 'Working, with warnings' : 'Down'}</b>
      <span class="muted"> · version ${esc(h.version)} · up ${Math.round(h.uptimeSec / 60)} min</span>
      <div class="muted" style="margin-top:6px">${Object.entries(h.checks).map(([k, v]) => `${esc(k)}: <span style="color:${v === 'ok' ? 'var(--ok)' : 'var(--danger)'}">${esc(v)}</span>`).join(' · ')}</div>
      ${SYS.warnings.length ? `<ul style="margin:10px 0 0;padding-left:18px">${SYS.warnings.map((w) => `<li>${esc(w)}</li>`).join('')}</ul>` : ''}
      <div class="muted" style="margin-top:6px;font-size:12px">Settings file: ${SYS.settingsFile ? `<code>${esc(SYS.settingsFile)}</code>` : 'none (environment variables and defaults)'}</div></div>
    <div class="grid">
      ${card('Apps', SYS.counts.apps)}${card('Records', SYS.counts.records.toLocaleString())}${card('Users', SYS.counts.users, `${SYS.counts.sessions} signed in`)}
      ${card('Requests (5 min)', SYS.requests.last5min, `p50 ${Math.round(SYS.requests.p50ms)} ms · p95 ${Math.round(SYS.requests.p95ms)} ms · ${SYS.requests.errors5xxLast5min} errors`)}
      ${card('Email queue', SYS.counts.queuedEmails, `${SYS.counts.failedEmails} failed`)}
      ${card('Storage', mb(SYS.storage.databaseMB), `database · uploads ${mb(SYS.storage.uploadsMB)}`)}
      ${card('Server', `${SYS.process.memoryMB} MB`, `${esc(SYS.process.node)} · ${esc(SYS.process.platform)}`)}
    </div>
    <h3 style="margin:20px 0 8px">Backups</h3>
    <div class="card"><div class="row" style="margin-bottom:8px"><span class="muted" style="flex:1">Automatic backup every day at ${BK.hour}:00; the newest ${BK.keep} are kept. Folder: <code>${esc(BK.dir)}</code></span>
      <button class="primary" onclick="sysBackup()">Back up now</button></div>
      <div class="tablewrap">${BK.backups.length ? `<table><thead><tr><th>Backup</th><th>Created</th><th>Contents</th><th>Size</th><th></th></tr></thead><tbody>${BK.backups.map((b) => b.broken ? `<tr><td>${esc(b.name)}</td><td colspan="3" class="req">damaged or incomplete</td><td></td></tr>` : `<tr>
        <td>${esc(b.name)}<div class="muted">${esc(b.kind)}${b.createdBy ? ' · ' + esc(b.createdBy) : ''}</div></td><td>${ago(b.createdAt)}</td>
        <td>${b.tables.apps ?? 0} apps · ${(b.tables.records ?? 0).toLocaleString()} records · ${b.tables.users ?? 0} users · ${b.uploads} files</td><td>${mb(b.size / 1048576)}</td>
        <td style="white-space:nowrap"><button class="sm" onclick="sysRestore('${esc(b.name)}')">Restore</button> <button class="sm danger" onclick="sysDelBackup('${esc(b.name)}')">Delete</button></td></tr>`).join('')}</tbody></table>` : '<span class="muted">No backups yet.</span>'}</div></div>
    <h3 style="margin:20px 0 8px">Recent log entries</h3>
    <div class="card"><div class="row" style="margin-bottom:8px"><span class="muted">Show</span><select style="width:auto" aria-label="Log level" onchange="sysLogLevel(this.value)">${['debug', 'info', 'warn', 'error'].map((l) => `<option ${l === logLevel ? 'selected' : ''}>${l}</option>`).join('')}</select><span class="muted">and above</span></div>
      <div class="tablewrap">${LOGS.length ? `<table><tbody>${LOGS.map((e) => `<tr><td style="white-space:nowrap" class="muted">${new Date(e.t).toLocaleString()}</td><td style="color:${e.level === 'error' ? 'var(--danger)' : e.level === 'warn' ? '#d29922' : 'inherit'}">${esc(e.level)}</td>
        <td>${esc(e.msg)}${Object.keys(e).filter((k) => !['t', 'level', 'msg'].includes(k)).length ? `<div class="muted" style="font-size:12px;word-break:break-all">${esc(JSON.stringify(Object.fromEntries(Object.entries(e).filter(([k]) => !['t', 'level', 'msg'].includes(k)))).slice(0, 400))}</div>` : ''}</td></tr>`).join('')}</tbody></table>` : '<span class="muted">Nothing at this level.</span>'}</div></div>`;
  }
  window.sysBackup = async () => { try { const b = await call('POST', 'api/admin/backups', {}); toast('Backup ' + b.name + ' created'); SYS = null; render(); } catch (e) { toast(e.message); } };
  window.sysRestore = async (name) => {
    if (!confirm(`Restore backup ${name}?\n\nAll apps, records and users will be replaced by the backup's copy. A safety backup of the current data is taken first, so this can be undone.`)) return;
    try { const r = await call('POST', `api/admin/backups/${encodeURIComponent(name)}/restore`, {}); toast(`Restored. Safety backup: ${r.safetyBackup}`); SYS = null; await load(); go({ appId: null, sec: 'system' }); } catch (e) { toast(e.message); }
  };
  window.sysDelBackup = async (name) => { if (!confirm(`Delete backup ${name}? This can't be undone.`)) return; try { await call('DELETE', `api/admin/backups/${encodeURIComponent(name)}`); SYS = null; render(); } catch (e) { toast(e.message); } };
  window.sysLogLevel = async (l) => { logLevel = l; try { LOGS = await call('GET', `api/admin/logs?limit=100&level=${l}`); } catch (e) { toast(e.message); } render(); };
  Object.defineProperty(window, 'SYS', { get: () => SYS, set: (v) => { SYS = v; } });
  EXT.pages.system = () => (ME?.role === 'admin' ? renderSystem() : '<div class="card">Admins only.</div>');
  EXT.links.push({ sec: 'system', label: 'System', roles: ['admin'] });

  // ---- audit log (#36) ----
  let AUD = null; const af = { action: '', q: '' };
  async function loadAudit(more) {
    const p = new URLSearchParams({ limit: '100' });
    if (af.action) p.set('action', af.action); if (af.q) p.set('q', af.q);
    if (more && AUD?.entries.length) p.set('before', AUD.entries.at(-1).id);
    try { const r = await call('GET', 'api/admin/audit?' + p); AUD = more ? { ...r, entries: [...AUD.entries, ...r.entries], end: r.entries.length < 100 } : { ...r, end: r.entries.length < 100 }; }
    catch (e) { toast(e.message); AUD = { actions: [], entries: [], end: true }; }
    render();
  }
  const DESC = { 'auth.login': 'signed in', 'auth.login_failed': 'failed sign-in', 'auth.logout': 'signed out', 'auth.setup': 'created the first admin', 'auth.password_reset': 'reset password by email', 'auth.password_changed': 'changed password',
    'apikey.created': 'created an API key', 'apikey.revoked': 'revoked an API key', 'user.created': 'added a user', 'user.updated': 'changed a user', 'user.deleted': 'deleted a user',
    'app.created': 'created an app', 'app.design_changed': 'changed app design', 'app.deleted': 'deleted an app', 'approval.decided': 'decided an approval', 'portal.signup': 'signed up on a portal',
    'backup.created': 'made a backup', 'backup.restored': 'restored a backup', 'backup.deleted': 'deleted a backup' };
  function renderAudit() {
    if (!AUD) { loadAudit(); return '<div class="muted">Loading…</div>'; }
    return `<div class="top"><h1>Audit log</h1><button onclick="audLoad()">Refresh</button></div>
    <div class="row" style="margin-bottom:12px"><select style="width:auto" aria-label="Event type" onchange="audFilter('action',this.value)"><option value="">All events</option>${AUD.actions.map((a) => `<option value="${esc(a)}" ${a === af.action ? 'selected' : ''}>${esc(DESC[a] || a)}</option>`).join('')}</select>
      <input style="max-width:240px" aria-label="Search the audit log" placeholder="Search person, email, app…" value="${esc(af.q)}" onchange="audFilter('q',this.value)"></div>
    <div class="card tablewrap">${AUD.entries.length ? `<table><thead><tr><th>When</th><th>Who</th><th>Event</th><th>Details</th><th>IP</th></tr></thead><tbody>${AUD.entries.map((e) => `<tr>
      <td style="white-space:nowrap">${new Date(e.at).toLocaleString()}</td><td>${esc(e.actor_name || '–')}</td>
      <td style="color:${/failed/.test(e.action) ? 'var(--danger)' : 'inherit'}">${esc(DESC[e.action] || e.action)}${e.target ? `<div class="muted">${esc(e.target)}</div>` : ''}</td>
      <td class="muted" style="font-size:12px;word-break:break-word">${e.details ? esc(Object.entries(e.details).filter(([, v]) => v !== undefined && v !== null).map(([k, v]) => `${k}: ${Array.isArray(v) ? v.join(' → ') : typeof v === 'object' ? JSON.stringify(v) : v}`).join(' · ')) : ''}</td>
      <td class="muted">${esc((e.ip || '').replace('::ffff:', ''))}</td></tr>`).join('')}</tbody></table>
      ${AUD.end ? '' : '<div style="text-align:center;margin-top:10px"><button onclick="audLoad(true)">Load older</button></div>'}` : '<span class="muted">No matching events.</span>'}</div>`;
  }
  window.audLoad = (more) => loadAudit(more);
  window.audFilter = (k, v) => { af[k] = v; loadAudit(); };
  EXT.pages.audit = () => (ME?.role === 'admin' ? renderAudit() : '<div class="card">Admins only.</div>');
  EXT.links.push({ sec: 'audit', label: 'Audit log', roles: ['admin'] });
})();
