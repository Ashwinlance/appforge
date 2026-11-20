/* AppForge – Build → Publishing (#41): draft / staging / production, testers, version history, previews.
   The server decides who sees which version (lib/publishing.js). Uses the main page's globals
   (app, call, esc, toast, render, chain, refreshFromServer, V, EXT). */
(function () {
  let PB = null, PB_APP = null, PB_AT = 0, PB_BUSY = false;
  async function loadPb(a) { if (PB_BUSY) return; PB_BUSY = true; PB_AT = Date.now(); try { PB = await call('GET', `api/apps/${encodeURIComponent(a.id)}/publishing`); PB_APP = a.id; } catch (e) { PB = { error: e.message }; PB_APP = a.id; } PB_BUSY = false; if (V.sec === 'publishing' && !document.getElementById('modal')) render(); }
  // The status is fetched again whenever the page is opened (the draft may have changed in the builder).
  document.addEventListener('af:go', (e) => { if (V.sec === 'publishing' && e.detail.prev.sec !== 'publishing' && app()) loadPb(app()); });   // go() renders first, then announces
  const when = (t) => new Date(t).toLocaleString();
  const list = (items) => (items.length ? `<ul style="margin:6px 0 0;padding-left:20px">${items.slice(0, 30).map((x) => `<li>${esc(x)}</li>`).join('')}${items.length > 30 ? `<li class="muted">… and ${items.length - 30} more</li>` : ''}</ul>` : '<p class="muted" style="margin:6px 0 0">No changes.</p>');
  function renderPublishing(a) {
    if (!PB || PB_APP !== a.id) { loadPb(a); return '<div class="muted">Loading…</div>'; }
    if (Date.now() - PB_AT > 2000) setTimeout(() => loadPb(a));   // show what we have, refresh in the background
    if (PB.error) return `<div class="card req">${esc(PB.error)}</div>`;
    const head = '<div class="top"><h1>Publishing</h1><button onclick="pbRefresh()">Refresh</button></div>';
    if (!PB.enabled) return `${head}<div class="card" style="max-width:720px"><p>Right now every change you make is live for everyone at once.</p>
      <p>Turn on publishing to work on a <b>draft</b>: people keep using the <b>production</b> version until you publish, and chosen testers can try a <b>staging</b> version first. Each publish is kept, so you can roll back.</p>
      <button class="primary" onclick="pbToggle(true)">Turn on publishing</button></div>`;
    const v = (n) => PB.versions.find((x) => x.version === n);
    return `${head}
      <div class="grid" style="grid-template-columns:repeat(auto-fill,minmax(230px,1fr));margin-bottom:14px">
        <div class="card"><span class="muted">Production</span><b style="display:block;font-size:22px">v${PB.production}</b><span class="muted" style="font-size:12px">${v(PB.production) ? when(v(PB.production).at) : ''}</span>
          <div style="margin-top:8px"><button class="sm" onclick="pbPreview('production')">Preview</button></div></div>
        <div class="card"><span class="muted">Staging</span><b style="display:block;font-size:22px">${PB.staging ? 'v' + PB.staging : '–'}</b><span class="muted" style="font-size:12px">${PB.staging ? 'testers see this' : 'same as production'}</span>
          <div style="margin-top:8px">${PB.staging ? `<button class="sm" onclick="pbPreview('staging')">Preview</button> <button class="sm primary" onclick="pbPromote('${v(PB.staging).id}',${PB.staging})">Promote to production</button>` : ''}</div></div>
        <div class="card"><span class="muted">Draft (what you edit)</span><b style="display:block;font-size:22px">${PB.draftChanges.length} change${PB.draftChanges.length === 1 ? '' : 's'}</b><span class="muted" style="font-size:12px">not yet in production</span></div></div>
      <div class="card" style="margin-bottom:14px"><b>Changes in the draft</b>${list(PB.draftChanges)}
        <div class="row" style="margin-top:10px"><input id="pbNotes" style="flex:1;min-width:200px" placeholder="What changed (optional, kept in the history)">
          <button onclick="pbPublish('staging')" ${PB.draftChanges.length ? '' : 'disabled'}>Publish to staging</button>
          <button class="primary" onclick="pbPublish('production')" ${PB.draftChanges.length ? '' : 'disabled'}>Publish to production</button></div>
        <p class="muted" style="font-size:12px;margin:8px 0 0">Data changes the design needs (for example values of a renamed field) are made when you publish to production.</p></div>
      ${PB.staging ? `<div class="card" style="margin-bottom:14px"><b>Staging v${PB.staging} compared with production</b>${list(PB.stagingChanges)}</div>` : ''}
      <div class="card" style="margin-bottom:14px"><b>Testers</b> <span class="muted">– these people see staging instead of production</span>
        <div style="margin-top:8px">${PB.testers.map((u) => `<label class="row" style="gap:6px;margin:4px 0"><input type="checkbox" ${u.tester ? 'checked' : ''} onchange="pbTester('${u.id}',this.checked)"> ${esc(u.name)} <span class="muted">${esc(u.email)}</span></label>`).join('') || '<span class="muted">No users have access to this app.</span>'}</div></div>
      <div class="card tablewrap" style="margin-bottom:14px"><b>History</b><table style="margin-top:6px"><thead><tr><th style="cursor:default">Version</th><th style="cursor:default">To</th><th style="cursor:default">Notes</th><th style="cursor:default">By</th><th style="cursor:default">When</th><th></th></tr></thead><tbody>
        ${PB.versions.map((x) => `<tr><td>v${x.version}${x.version === PB.production ? ' <b style="color:var(--ok)">● live</b>' : ''}</td><td>${x.env}</td><td>${esc(x.notes || '')}</td><td>${esc(x.by || '')}</td><td style="white-space:nowrap">${when(x.at)}</td>
          <td style="white-space:nowrap"><button class="sm" onclick="pbRestore('${x.id}',${x.version})">Copy into draft</button>${x.version !== PB.production ? ` <button class="sm" onclick="pbPromote('${x.id}',${x.version})">Publish to production</button>` : ''}</td></tr>`).join('')}</tbody></table></div>
      <button class="danger" onclick="pbToggle(false)">Turn off publishing</button>`;
  }
  window.pbRefresh = () => { PB_AT = 0; loadPb(app()); };
  const api = (m, p, b) => call(m, `api/apps/${encodeURIComponent(app().id)}/${p}`, b);
  const reload = async (msg) => { PB = null; if (msg) toast(msg); render(); };
  window.pbToggle = async (on) => {
    if (!on && !confirm('Turn off publishing? The draft becomes live for everyone right away, and data moves to the draft’s field names.')) return;
    await chain; try { await api('POST', 'publishing', { enabled: on }); reload(on ? 'Publishing is on – production is version 1' : 'Publishing is off'); } catch (e) { toast(e.message); }
  };
  window.pbPublish = async (env) => {
    if (env === 'production' && !confirm('Publish the draft to production? Everyone will get it now.')) return;
    await chain;                                   // make sure the latest draft edits reached the server
    try { const r = await api('POST', 'publish', { env, notes: document.getElementById('pbNotes')?.value || '' }); reload(`Published version ${r.version} to ${env}`); } catch (e) { toast(e.message); }
  };
  window.pbPromote = async (id, n) => {
    if (!confirm(`Publish version ${n} to production? Everyone will get it now.`)) return;
    try { const r = await api('POST', 'publish', { env: 'production', versionId: id, notes: `From version ${n}` }); reload(`Version ${n} is live as version ${r.version}`); } catch (e) { toast(e.message); }
  };
  window.pbRestore = async (id, n) => {
    if (!confirm(`Replace the draft with version ${n}? Unpublished changes in the draft are lost (production doesn't change).`)) return;
    await chain;
    try { await api('POST', `versions/${id}/restore`); await refreshFromServer(true); reload(`The draft is now version ${n}`); } catch (e) { toast(e.message); }
  };
  window.pbTester = async (uid, on) => { try { await api('PUT', `testers/${uid}`, { tester: on }); PB.testers.find((u) => u.id === uid).tester = on; toast(on ? 'Will see staging' : 'Will see production'); } catch (e) { toast(e.message); reload(); } };
  window.pbPreview = (env) => window.open(`/?env=${env}&app=${encodeURIComponent(app().id)}`, '_blank', 'noopener');

  EXT.appPages.publishing = renderPublishing;
  EXT.appLinks.push({ sec: 'publishing', label: 'Publishing', api: true });
})();
