/* AppForge – payments in the browser (#48): Build → Payments (providers, payment settings per form, recent payments),
   the "💳 Payment link" button on records, and the workflow action "Create a payment link".
   Uses the main page's globals (API, ME, V, app, form, call, esc, toast, save, render, modal, closeModal, EXT, t). */
(function () {
  if (!API) return;
  let ST = null, LIST = null;
  const NUM = ['number', 'decimal', 'currency', 'formula'], STATUS = ['dropdown', 'radio', 'text'], LINK = ['url', 'text'];
  const uid = () => Math.random().toString(36).slice(2, 10);
  const badge = (s) => `<span class="pill" style="font-size:12px;padding:1px 8px;border-radius:999px;background:${s === 'paid' ? 'var(--ok)' : s === 'pending' ? 'var(--accent-soft)' : 'var(--line)'};color:${s === 'paid' ? '#fff' : 'var(--ink)'}">${esc(s)}</span>`;

  async function load(a) {
    try { [ST, LIST] = await Promise.all([ST || call('GET', 'api/payments/status'), call('GET', `api/apps/${a.id}/payments?limit=50`)]); }
    catch (e) { ST ||= {}; LIST = []; toast(e.message); }
    if (V.sec === 'payments') render();
  }
  function renderPayments(a) {
    if (!LIST) { load(a); return `<div class="muted">${t('Loading…')}</div>`; }
    const list = a.payments ||= [];
    const fieldOpts = (f, types, cur, blank) => `<option value="">${blank}</option>${(f?.fields || []).filter((x) => types.includes(x.type)).map((x) => `<option value="${esc(x.name)}" ${x.name === cur ? 'selected' : ''}>${esc(x.label)}</option>`).join('')}`;
    const prov = Object.entries(ST || {});
    return `<div class="top"><h1>Payments</h1><button class="primary" onclick="pyAdd()">+ New payment setting</button></div>
      <div class="card" style="margin-bottom:14px"><b>Payment providers</b> <span class="muted">– set up on the server by an admin; keys never reach the browser</span>
        ${prov.map(([id, p]) => `<div style="margin-top:10px"><b>${esc(p.label)}</b> ${p.configured ? `<span class="pill" style="font-size:12px;padding:1px 8px;border-radius:999px;background:${p.mode === 'live' ? 'var(--danger)' : 'var(--accent-soft)'};color:${p.mode === 'live' ? '#fff' : 'var(--ink)'}">${p.mode === 'live' ? (p.liveAllowed ? 'LIVE – real money' : 'live key, but live payments are off') : 'test mode'}</span>${p.webhook ? '' : ' <span class="muted">· webhook secret missing – payments won’t be confirmed</span>'}` : `<span class="muted">not set up (${esc(p.settings)})</span>`}
          ${p.configured ? `<div class="muted" style="font-size:12px;margin-top:2px">Webhook address to register with ${esc(p.label)}: <code>${esc(p.webhookUrl)}</code></div>` : ''}</div>`).join('')}</div>
      ${list.length ? list.map((c, i) => { const f = form(a, c.formId); return `<div class="card" style="margin-bottom:12px">
        <div class="row"><input style="flex:1;font-weight:600" aria-label="Name" value="${esc(c.name)}" onchange="pySet(${i},'name',this.value)"><button class="sm" onclick="pyDel(${i})">Delete</button></div>
        <div class="grid2" style="display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:10px;margin-top:10px">
          <label><span class="muted">Form</span><select aria-label="Form" onchange="pySet(${i},'formId',this.value,true)">${a.forms.map((x) => `<option value="${x.id}" ${x.id === c.formId ? 'selected' : ''}>${esc(x.name)}</option>`).join('')}</select></label>
          <label><span class="muted">Provider</span><select aria-label="Provider" onchange="pySet(${i},'provider',this.value)">${prov.map(([id, p]) => `<option value="${id}" ${id === c.provider ? 'selected' : ''}>${esc(p.label)}${p.configured ? '' : ' (not set up)'}</option>`).join('')}</select></label>
          <label><span class="muted">Amount from</span><select aria-label="Amount field" onchange="pySet(${i},'amountField',this.value)">${fieldOpts(f, NUM, c.amountField, 'Choose a number field…')}</select></label>
          <label><span class="muted">Currency</span><input aria-label="Currency" maxlength="3" placeholder="${esc(a.region?.currency || 'INR')}" value="${esc(c.currency)}" onchange="pySet(${i},'currency',this.value.toUpperCase())"></label>
          <label><span class="muted">Payment status into</span><select aria-label="Status field" onchange="pySet(${i},'statusField',this.value)">${fieldOpts(f, STATUS, c.statusField, '(don’t record)')}</select></label>
          <label><span class="muted">Payment link into</span><select aria-label="Link field" onchange="pySet(${i},'linkField',this.value)">${fieldOpts(f, LINK, c.linkField, '(don’t save)')}</select></label></div>
        <label style="display:block;margin-top:10px"><span class="muted">What the payer sees</span><input aria-label="Description" placeholder="e.g. Invoice {{Number}} – {{Customer}}" value="${esc(c.description)}" onchange="pySet(${i},'description',this.value)"></label>
        <small class="muted">The status field gets “Paid” (or the closest choice) only when the provider confirms the payment with a signed webhook, and “Awaiting payment” (or a pending-like choice) when a link is made. Then the form’s “edit” workflows run.</small></div>`; }).join('')
      : '<div class="card muted" style="margin-bottom:14px">No payment settings yet. Add one to show a “💳 Payment link” button on records, or create links from a workflow.</div>'}
      <div class="card"><div class="row"><b style="flex:1">Recent payments</b><button class="sm" onclick="pyRefresh()">Refresh</button></div>
        <div class="tablewrap"><table><thead><tr><th>When</th><th>Form</th><th>Amount</th><th>Provider</th><th>Status</th><th>Link</th></tr></thead><tbody>
        ${LIST.map((p) => `<tr><td>${new Date(p.createdAt).toLocaleString()}</td><td>${esc(form(a, p.formId)?.name || '')} <button class="sm" onclick="recordModal('${esc(p.formId)}','${esc(p.recordId)}')">Open</button></td><td>${esc(p.display)}</td><td>${esc(p.provider)}</td><td>${badge(p.status)}${p.detail ? `<div class="muted" style="font-size:12px">${esc(p.detail)}</div>` : ''}</td><td>${p.status === 'pending' ? `<a style="color:var(--accent)" href="${esc(p.url)}" target="_blank" rel="noopener noreferrer">open</a>` : ''}</td></tr>`).join('') || '<tr><td colspan="6" class="muted">No payments yet.</td></tr>'}</tbody></table></div></div>`;
  }
  window.pyRefresh = () => { LIST = null; ST = null; render(); };
  window.pyAdd = () => { const a = app(); (a.payments ||= []).push({ id: uid(), name: 'Payment', formId: a.forms[0]?.id || '', provider: Object.keys(ST || {}).find((k) => ST[k].configured) || 'stripe', amountField: '', currency: '', description: '', statusField: '', linkField: '' }); save(); render(); };
  window.pySet = (i, k, v, redraw) => { const c = app().payments[i]; c[k] = v; if (k === 'formId') Object.assign(c, { amountField: '', statusField: '', linkField: '' }); save(); if (redraw || k === 'formId') render(); };
  window.pyDel = (i) => { if (!confirm('Delete this payment setting? Payments already made are kept.')) return; app().payments.splice(i, 1); save(); render(); };
  EXT.appPages.payments = renderPayments;
  EXT.appLinks.push({ sec: 'payments', label: 'Payments', api: true });
  document.addEventListener('af:go', (e) => { if (V.sec !== 'payments' || e.detail.prev.appId !== V.appId) LIST = null; });   // af:go comes after rendering: forget on leaving, so each visit loads afresh

  // ---------- on a record ----------
  const prev = window.recordActions;
  window.recordActions = (a, fid, rid) => {
    const base = prev ? prev(a, fid, rid) : '';
    const cs = (a.payments || []).filter((c) => c.formId === fid && c.amountField);
    if (!rid || !cs.length || ME?.role === 'portal') return base;
    return base + ` <button class="sm" onclick="pyRecord('${fid}','${rid}')">💳 ${t('Payment link')}</button>`;
  };
  window.pyRecord = async (fid, rid) => {
    const a = app(), cs = (a.payments || []).filter((c) => c.formId === fid && c.amountField);
    let past = []; try { past = await call('GET', `api/apps/${a.id}/payments?record=${encodeURIComponent(rid)}`); } catch {}
    modal(`<div class="row"><h3 style="flex:1">💳 ${t('Payment link')}</h3><button class="sm" onclick="recordModal('${fid}','${rid}')">${t('Back')}</button></div>
      ${past.length ? `<table style="margin-bottom:10px">${past.map((p) => `<tr><td>${esc(p.display)}</td><td>${badge(p.status)}</td><td class="muted">${new Date(p.paidAt || p.createdAt).toLocaleString()}</td></tr>`).join('')}</table>` : ''}
      ${cs.map((c) => `<button class="primary" style="margin:0 6px 6px 0" onclick="pyMake('${c.id}','${rid}',this)">${esc(c.name)}</button>`).join('')}
      <div id="pyOut"></div>`);
  };
  window.pyMake = async (cid, rid, btn) => {
    const a = app(); btn.disabled = true;
    try {
      const p = await call('POST', `api/apps/${a.id}/payments/${cid}/link`, { recordId: rid });
      document.getElementById('pyOut').innerHTML = `<p>${t('Send this link to the payer')} (${esc(p.display)}):</p>
        <div class="row"><input readonly value="${esc(p.url)}" id="pyUrl" style="flex:1"><button class="sm" onclick="navigator.clipboard?.writeText(document.getElementById('pyUrl').value).then(()=>toast(t('Copied')))">${t('Copy')}</button><a class="sm" style="color:var(--accent);align-self:center" href="${esc(p.url)}" target="_blank" rel="noopener noreferrer">${t('Open')}</a></div>
        <p class="muted" style="font-size:12px">${t('The record is marked paid when the provider confirms the payment.')}</p>`;
      if (typeof refreshFromServer === 'function') refreshFromServer(true);
    } catch (e) { toast(e.message); }
    btn.disabled = false;
  };

  // ---------- workflow action ----------
  window.payActionTypes = [['payment_link', 'Create a payment link']];
  window.payActionEd = (P, i, ac, redraw, f) => {
    const cs = (app()?.payments || []).filter((c) => !f || c.formId === f.id);
    return `<select onchange="${P}[${i}].payment=this.value"><option value="">Choose a payment setting…</option>${cs.map((c) => `<option value="${esc(c.id)}" ${c.id === ac.payment ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}</select>
      <small class="muted" style="display:block">${cs.length ? '' : 'Add one for this form in Build → Payments. '}Runs after the record is saved; the link is saved into the field chosen in the payment setting (e.g. to email it with {{Payment_link}} in a later workflow or show it in the customer portal).</small>`;
  };
})();
