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
    <div class="card"><div class="row" style="margin-bottom:8px"><span class="muted">Show</span><select style="width:auto" onchange="sysLogLevel(this.value)">${['debug', 'info', 'warn', 'error'].map((l) => `<option ${l === logLevel ? 'selected' : ''}>${l}</option>`).join('')}</select><span class="muted">and above</span></div>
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
})();
