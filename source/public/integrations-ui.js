/* AppForge – Build → Integrations (#33): incoming webhooks, connections (OAuth 2.0, API keys, webhook URLs) and the
   connector actions in workflows (Post to Slack / Teams, Call an API). Secrets live only on the server (lib/integrations.js).
   Uses the main page's globals (app, form, call, esc, toast, modal, closeModal, render, V, EXT). */
(function () {
  const CONNS = {}; let HOOKS = null, HOOKS_APP = null;
  const api = (m, p, b) => call(m, `api/apps/${encodeURIComponent(app().id)}/${p}`, b);
  async function loadConns(appId, redraw) { try { CONNS[appId] = await call('GET', `api/apps/${encodeURIComponent(appId)}/connections`); } catch { CONNS[appId] = []; } if (redraw && window[redraw]) window[redraw](); else if (V.sec === 'integrations') render(); }
  async function loadHooks(a) { try { HOOKS = await call('GET', `api/apps/${encodeURIComponent(a.id)}/hooks`); } catch (e) { HOOKS = []; toast(e.message); } HOOKS_APP = a.id; if (V.sec === 'integrations') render(); }
  const KIND = { oauth2: 'OAuth 2.0', apikey: 'API key', bearer: 'Bearer token', basic: 'User name + password', webhook_url: 'Webhook address (Slack / Teams)' };
  // Ready-made starting points: they fill in the addresses; you add your own client ID / key.
  const PRESETS = {
    slack: { label: 'Slack – incoming webhook', kind: 'webhook_url', name: 'Slack', help: 'In Slack: Apps → Incoming Webhooks → Add to a channel, then paste the https://hooks.slack.com/… address.' },
    teams: { label: 'Microsoft Teams – incoming webhook', kind: 'webhook_url', name: 'Teams', help: 'In Teams: the channel’s ⋯ → Workflows / Connectors → Incoming webhook, then paste its address.' },
    google: { label: 'Google APIs (OAuth 2.0)', kind: 'oauth2', name: 'Google', config: { auth_url: 'https://accounts.google.com/o/oauth2/v2/auth', token_url: 'https://oauth2.googleapis.com/token', base_url: 'https://www.googleapis.com/', scopes: 'https://www.googleapis.com/auth/spreadsheets', extra_auth_params: 'access_type=offline&prompt=consent' }, help: 'Create an OAuth client in Google Cloud Console (type: Web application) with the redirect address shown below.' },
    microsoft: { label: 'Microsoft 365 / Graph (OAuth 2.0)', kind: 'oauth2', name: 'Microsoft 365', config: { auth_url: 'https://login.microsoftonline.com/common/oauth2/v2.0/authorize', token_url: 'https://login.microsoftonline.com/common/oauth2/v2.0/token', base_url: 'https://graph.microsoft.com/', scopes: 'offline_access User.Read' }, help: 'Register an app in Microsoft Entra ID with the redirect address shown below.' },
    github: { label: 'GitHub (OAuth 2.0)', kind: 'oauth2', name: 'GitHub', config: { auth_url: 'https://github.com/login/oauth/authorize', token_url: 'https://github.com/login/oauth/access_token', base_url: 'https://api.github.com/', scopes: 'repo' }, help: 'Create an OAuth App in GitHub Developer settings with the redirect address shown below.' },
    rest: { label: 'Any REST API (API key)', kind: 'apikey', name: 'My API', config: { header: 'Authorization', prefix: 'Bearer' }, help: 'Use the header name and prefix your API expects, e.g. X-API-Key with no prefix.' },
    custom: { label: 'Other OAuth 2.0 service', kind: 'oauth2', name: 'Service', help: 'Fill in the service’s authorization and token addresses.' },
  };

  // ---------- page ----------
  function renderIntegrations(a) {
    if (!CONNS[a.id]) { loadConns(a.id); }
    if (HOOKS_APP !== a.id) { HOOKS = null; loadHooks(a); }
    const conns = CONNS[a.id] || [], hooks = HOOKS || [];
    return `<div class="top"><h1>Integrations</h1></div>
      <div class="card" style="margin-bottom:14px"><div class="row"><b style="flex:1">Incoming webhooks</b><button class="primary" onclick="ihNew()">+ New incoming webhook</button></div>
        <p class="muted" style="margin:4px 0 10px">Other systems (website forms, payment services, Zapier-style tools) add records by sending JSON to a secret address.</p>
        ${HOOKS === null ? '<div class="muted">Loading…</div>' : hooks.length ? `<div class="tablewrap"><table><thead><tr><th style="cursor:default">Name</th><th style="cursor:default">Adds to</th><th style="cursor:default">Calls</th><th style="cursor:default">Last used</th><th></th></tr></thead><tbody>${hooks.map((h) => `<tr>
          <td>${esc(h.name)}${h.enabled ? '' : ' <span class="muted">(off)</span>'}</td><td>${esc(form(a, h.formId)?.name || '(deleted form)')}</td><td>${h.calls}</td><td>${h.lastUsedAt ? new Date(h.lastUsedAt).toLocaleString() : '–'}</td>
          <td style="white-space:nowrap"><button class="sm" onclick="ihLog('${h.id}')">Log</button> <button class="sm" onclick="ihToggle('${h.id}',${!h.enabled})">${h.enabled ? 'Turn off' : 'Turn on'}</button> <button class="sm danger" onclick="ihDelete('${h.id}')">Delete</button></td></tr>`).join('')}</tbody></table></div>` : '<div class="muted">None yet.</div>'}</div>
      <div class="card" style="margin-bottom:14px"><div class="row"><b style="flex:1">Connections</b><button class="primary" onclick="cnNew()">+ New connection</button></div>
        <p class="muted" style="margin:4px 0 10px">How this app signs in to other services. Secrets are encrypted on the server and never shown again. Workflows use connections in the <b>Post to Slack</b>, <b>Post to Microsoft Teams</b> and <b>Call an API</b> actions.</p>
        ${conns.length ? `<div class="tablewrap"><table><thead><tr><th style="cursor:default">Name</th><th style="cursor:default">Type</th><th style="cursor:default">Status</th><th></th></tr></thead><tbody>${conns.map((c) => `<tr>
          <td>${esc(c.name)}<div class="muted" style="font-size:12px">${esc(c.config.base_url || '')}</div></td><td>${KIND[c.kind]}</td>
          <td>${c.connected ? '<span style="color:var(--ok)">✓ ready</span>' : '<span class="muted">not connected</span>'}${c.lastError ? `<div class="req" style="font-size:12px">${esc(c.lastError)}</div>` : ''}</td>
          <td style="white-space:nowrap">${c.kind === 'oauth2' ? `<button class="sm${c.connected ? '' : ' primary'}" onclick="cnAuthorize('${c.id}')">${c.connected ? 'Re-authorize' : 'Authorize'}</button> ` : ''}<button class="sm" onclick="cnTest('${c.id}')">Test</button> <button class="sm" onclick="cnSecret('${c.id}')">Replace secret</button> <button class="sm danger" onclick="cnDelete('${c.id}')">Delete</button></td></tr>`).join('')}</tbody></table></div>` : '<div class="muted">None yet.</div>'}</div>`;
  }

  // ---------- incoming webhooks ----------
  window.ihNew = () => {
    const a = app(), f = a.forms[0]; if (!f) return toast('Create a form first');
    const draw = (fid) => {
      const fm = form(a, fid), name = document.getElementById('ih_name')?.value || '';   // keep what was typed when the form changes
      modal(`<h3>New incoming webhook</h3>
        <div class="row f"><label style="flex:1"><span class="muted">Name</span><input id="ih_name" placeholder="Website leads" value="${esc(name)}"></label>
          <label style="flex:1"><span class="muted">Adds records to</span><select id="ih_form" onchange="ihForm(this.value)">${a.forms.map((o) => `<option value="${o.id}" ${o.id === fid ? 'selected' : ''}>${esc(o.name)}</option>`).join('')}</select></label></div>
        <div class="f"><span style="font-weight:600">Where each field comes from</span> <span class="muted">– a path in the JSON (e.g. <code>contact.email</code>), <code>=text</code> for a fixed value, or empty. Leave all empty to match JSON keys to field names.</span>
          <table style="margin-top:6px">${fm.fields.filter((x) => x.type !== 'formula').map((x) => `<tr><td style="width:40%">${esc(x.label)} <code>${esc(x.name)}</code></td><td><input data-map="${esc(x.name)}" placeholder="${esc(x.name)}"></td></tr>`).join('')}</table></div>
        <div class="row"><button class="primary" onclick="ihCreate()">Create</button><button onclick="closeModal()">Cancel</button></div>`);
    };
    window.ihForm = draw; draw(f.id);
  };
  window.ihCreate = async () => {
    const m = document.getElementById('modal'), mapping = {};
    for (const i of m.querySelectorAll('[data-map]')) if (i.value.trim()) mapping[i.dataset.map] = i.value.trim();
    try {
      const h = await api('POST', 'hooks', { name: m.querySelector('#ih_name').value.trim() || 'Webhook', formId: m.querySelector('#ih_form').value, mapping });
      modal(`<h3>Webhook created</h3><p>Copy the token now – it is <b>not shown again</b>.</p>
        <div class="f"><span class="muted">Address</span><code style="display:block">${esc(h.url)}</code></div>
        <div class="f"><span class="muted">Token</span><code style="display:block">${esc(h.token)}</code></div>
        <div class="f"><span class="muted">Example</span><pre style="white-space:pre-wrap;font:12px/1.4 monospace;background:var(--bg);padding:8px;border-radius:6px">curl -X POST ${esc(h.url)} \\\n  -H "Authorization: Bearer ${esc(h.token)}" \\\n  -H "Content-Type: application/json" \\\n  -d '{"name":"Asha"}'</pre></div>
        <p class="muted" style="font-size:13px">Instead of the token, a sender may sign the body: header <code>X-AppForge-Signature: sha256=&lt;HMAC-SHA256 of the body, keyed with the token&gt;</code>.</p>
        <button class="primary" onclick="closeModal();HOOKS_APP=null;render()">Done</button>`);
      HOOKS_APP = null;
    } catch (e) { toast(e.message); }
  };
  window.ihToggle = async (id, on) => { try { await api('PATCH', `hooks/${id}`, { enabled: on }); HOOKS_APP = null; render(); } catch (e) { toast(e.message); } };
  window.ihDelete = async (id) => { if (!confirm('Delete this webhook? Systems still sending to it will get “not found”.')) return; try { await api('DELETE', `hooks/${id}`); HOOKS_APP = null; render(); } catch (e) { toast(e.message); } };
  window.ihLog = async (id) => {
    try { const l = await api('GET', `hooks/${id}/log`);
      modal(`<div class="row"><h3 style="flex:1">Recent calls</h3><button class="sm" onclick="closeModal()">Close</button></div>${l.length ? `<table>${l.map((x) => `<tr><td style="white-space:nowrap">${new Date(x.at).toLocaleString()}</td><td style="color:var(${x.ok ? '--ok' : '--danger'})">${x.ok ? '✓' : '✗'}</td><td>${esc(x.detail)}</td></tr>`).join('')}</table>` : '<p class="muted">No calls yet.</p>'}`); }
    catch (e) { toast(e.message); }
  };
  Object.defineProperty(window, 'HOOKS_APP', { get: () => HOOKS_APP, set: (v) => { HOOKS_APP = v; } });

  // ---------- connections ----------
  window.cnNew = (preset = 'slack') => {
    const P = PRESETS[preset], cfg = P.config || {}, redirect = `${location.origin}/api/connections/callback`;
    const inp = (id, label, v = '', type = 'text', ph = '') => `<label class="f"><span>${label}</span><input id="${id}" type="${type}" value="${esc(v)}" placeholder="${esc(ph)}" autocomplete="off"></label>`;
    let fields = '';
    if (P.kind === 'webhook_url') fields = inp('cn_secret', 'Webhook address', '', 'password', 'https://hooks.slack.com/services/…');
    if (P.kind === 'oauth2') fields = inp('cn_auth', 'Authorization address', cfg.auth_url) + inp('cn_token', 'Token address', cfg.token_url) + inp('cn_client', 'Client ID', '') + inp('cn_secret', 'Client secret', '', 'password')
      + inp('cn_scopes', 'Scopes (space separated)', cfg.scopes) + inp('cn_base', 'API base address – requests with this connection may only go here', cfg.base_url, 'text', 'https://api.example.com/') + `<input type="hidden" id="cn_extra" value="${esc(cfg.extra_auth_params || '')}">`
      + `<p class="muted" style="font-size:13px">Redirect address to register with the service: <code>${esc(redirect)}</code></p>`;
    if (P.kind === 'apikey') fields = inp('cn_base', 'API base address', cfg.base_url, 'text', 'https://api.example.com/') + `<div class="row f">${inp('cn_header', 'Header', cfg.header || 'Authorization')}${inp('cn_prefix', 'Prefix (optional)', cfg.prefix || '')}</div>` + inp('cn_secret', 'API key', '', 'password');
    modal(`<h3>New connection</h3>
      <label class="f"><span>Service</span><select onchange="cnNew(this.value)">${Object.entries(PRESETS).map(([k, x]) => `<option value="${k}" ${k === preset ? 'selected' : ''}>${esc(x.label)}</option>`).join('')}</select></label>
      <p class="muted" style="font-size:13px;margin-top:-6px">${esc(P.help)}</p>
      ${inp('cn_name', 'Name (used in workflows)', P.name)}${fields}
      <div class="row"><button class="primary" onclick="cnCreate('${preset}')">Save</button><button onclick="closeModal()">Cancel</button></div>`);
  };
  window.cnCreate = async (preset) => {
    const P = PRESETS[preset], v = (id) => document.getElementById(id)?.value.trim() || '';
    const config = P.kind === 'oauth2' ? { auth_url: v('cn_auth'), token_url: v('cn_token'), client_id: v('cn_client'), scopes: v('cn_scopes'), base_url: v('cn_base'), extra_auth_params: v('cn_extra') }
      : P.kind === 'apikey' ? { base_url: v('cn_base'), header: v('cn_header'), prefix: v('cn_prefix') } : {};
    try { await api('POST', 'connections', { name: v('cn_name'), kind: P.kind, config, secret: v('cn_secret') }); closeModal(); delete CONNS[app().id]; toast(P.kind === 'oauth2' ? 'Saved – now click Authorize' : 'Connection saved'); render(); }
    catch (e) { toast(e.message); }
  };
  window.cnAuthorize = (id) => { window.open(`/api/apps/${encodeURIComponent(app().id)}/connections/${id}/authorize`, '_blank', 'noopener'); toast('Finish signing in on the new tab, then come back and press Refresh'); setTimeout(() => { delete CONNS[app().id]; }, 1000); };
  window.cnTest = async (id) => { toast('Testing…'); try { const r = await api('POST', `connections/${id}/test`, {}); toast(r.ok ? `It works (HTTP ${r.status})` : `Not working: ${r.error || 'HTTP ' + r.status}`); delete CONNS[app().id]; render(); } catch (e) { toast(e.message); } };
  window.cnSecret = async (id) => { const s = prompt('New secret (key, token, password or webhook address):'); if (!s) return; try { await api('PATCH', `connections/${id}`, { secret: s }); toast('Secret replaced'); delete CONNS[app().id]; render(); } catch (e) { toast(e.message); } };
  window.cnDelete = async (id) => { if (!confirm('Delete this connection? Workflow actions using it will fail.')) return; try { await api('DELETE', `connections/${id}`); delete CONNS[app().id]; render(); } catch (e) { toast(e.message); } };

  // ---------- workflow actions ----------
  window.connActionTypes = [['slack', 'Post to Slack'], ['teams', 'Post to Microsoft Teams'], ['api', 'Call an API (connection)']];
  window.connActionEd = (P, i, ac, redraw, f) => {
    const a = app(); if (!CONNS[a.id]) { loadConns(a.id, redraw); return '<span class="muted">Loading connections…</span>'; }
    const kinds = ac.type === 'api' ? ['oauth2', 'apikey', 'bearer', 'basic'] : ['webhook_url'];
    const list = CONNS[a.id].filter((c) => kinds.includes(c.kind));
    const pick = `<select onchange="${P}[${i}].connection=this.value"><option value="">— connection —</option>${list.map((c) => `<option ${c.name === ac.connection ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}</select>
      ${list.length ? '' : '<small class="muted">No suitable connection yet – add one in Build → Integrations.</small>'}`;
    const ph = f ? `<small class="muted">Placeholders: ${f.fields.map((x) => `<code>{{${esc(x.name)}}}</code>`).join(' ')}</small>` : '';
    if (ac.type !== 'api') return `${pick}<textarea style="margin-top:6px" placeholder="Message, e.g. New order from {{Customer}}: {{Total}}" onchange="${P}[${i}].text=this.value">${esc(ac.text)}</textarea>${ph}`;
    return `${pick}<div class="row" style="margin-top:6px;flex-wrap:nowrap"><select style="width:auto" onchange="${P}[${i}].method=this.value">${['POST', 'PUT', 'PATCH', 'GET', 'DELETE'].map((m) => `<option ${m === (ac.method || 'POST') ? 'selected' : ''}>${m}</option>`).join('')}</select>
      <input placeholder="/path after the base address, may use {{Field}}" value="${esc(ac.path)}" onchange="${P}[${i}].path=this.value"></div>
      <textarea style="margin-top:6px;font-family:monospace" placeholder='JSON body, e.g. {"name":"{{Name}}","qty":"{{Qty}}"}' onchange="${P}[${i}].body=this.value">${esc(ac.body)}</textarea>
      <input style="margin-top:6px" placeholder="Save from the answer, e.g. Ref=id, Status=data.state" value="${esc(Object.entries(ac.save || {}).map(([k, v]) => k + '=' + v).join(', '))}"
        onchange="${P}[${i}].save=Object.fromEntries(this.value.split(',').map(s=>s.split('=').map(x=>x.trim())).filter(p=>p[0]&&p[1]))">${ph}
      <small class="muted" style="display:block">Runs after the record is saved; the result shows in Recent runs.</small>`;
  };

  EXT.appPages.integrations = renderIntegrations;
  EXT.appLinks.push({ sec: 'integrations', label: 'Integrations', api: true });
})();
