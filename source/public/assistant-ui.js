/* AppForge – the AI assistant in the browser (#38): the "✨ Ask AI" chat panel inside an app (changes are only made
   after the person clicks Confirm), Build → AI agents, and the workflow actions "AI step" and "Run an AI agent".
   Everything runs on the server's local AI model (Ollama). Uses the main page's globals (API, ME, V, app, call, esc,
   toast, save, render, EXT, t). */
(function () {
  if (!API) return;
  const CHATS = {};   // appId → [{role, content, steps?, pending?}]
  let OPEN = false, BUSY = false;
  const st = document.createElement('style');
  st.textContent = `#aiBtn{position:fixed;right:16px;bottom:16px;z-index:4;border-radius:999px;padding:10px 16px;box-shadow:var(--shadow);background:var(--accent);color:#fff;border:0}
#aiPanel{position:fixed;right:16px;bottom:16px;z-index:4;width:min(400px,calc(100vw - 32px));height:min(560px,calc(100vh - 32px));display:flex;flex-direction:column;background:var(--panel);border:1px solid var(--line);border-radius:var(--radius);box-shadow:0 8px 30px rgba(0,0,0,.18)}
#aiPanel header{display:flex;align-items:center;gap:8px;padding:10px 12px;border-bottom:1px solid var(--line)}
#aiMsgs{flex:1;overflow:auto;padding:12px;display:flex;flex-direction:column;gap:8px}
.aim{max-width:88%;padding:8px 10px;border-radius:10px;word-wrap:break-word;line-height:1.4}
.aim>div:first-child{white-space:pre-wrap}.aim.user{align-self:flex-end;background:var(--accent);color:#fff}.aim.assistant{align-self:flex-start;background:var(--accent-soft);color:var(--ink)}
.aisteps{font-size:12px;color:var(--muted);margin-top:4px}.aipend{margin-top:6px;padding:8px;border:1px dashed var(--accent);border-radius:8px;background:var(--panel)}
#aiPanel form{display:flex;gap:6px;padding:10px;border-top:1px solid var(--line)}#aiPanel form textarea{flex:1;min-height:38px;max-height:120px;resize:vertical}
@media (max-width:640px){#aiPanel{right:8px;left:8px;bottom:8px;width:auto;height:calc(100vh - 16px)}#aiBtn{bottom:70px}}`;
  document.head.appendChild(st);

  const show = () => !!(ME && ME.role !== 'portal' && V.appId && app());
  function paint() {
    document.getElementById('aiBtn')?.remove(); document.getElementById('aiPanel')?.remove();
    if (!show()) return;
    if (!OPEN) {
      const b = document.createElement('button'); b.id = 'aiBtn'; b.type = 'button'; b.textContent = '✨ ' + t('Ask AI');
      b.onclick = () => { OPEN = true; paint(); document.querySelector('#aiPanel textarea')?.focus(); };
      return document.body.appendChild(b);
    }
    const msgs = CHATS[V.appId] ||= [];
    const p = document.createElement('div'); p.id = 'aiPanel'; p.setAttribute('role', 'dialog'); p.setAttribute('aria-label', t('AI assistant'));
    p.innerHTML = `<header><b style="flex:1">✨ ${t('AI assistant')} <span class="muted" style="font-weight:normal">· ${esc(app().name)}</span></b>
        ${msgs.length ? `<button class="sm" type="button" onclick="aiClear()">${t('New chat')}</button>` : ''}<button class="sm" type="button" aria-label="${t('Close')}" onclick="aiClose()">✕</button></header>
      <div id="aiMsgs" aria-live="polite">${msgs.length ? '' : `<p class="muted" style="margin:0">${t('Ask about this app’s data, e.g. “How many orders are still new?” or “Add a customer called Ravi”. Answers come from the records you can see; changes need your confirmation.')}</p>`}
        ${msgs.map((m, i) => `<div class="aim ${m.role}"><div>${esc(m.content)}</div>${m.steps?.length ? `<div class="aisteps">${m.steps.map((s) => '• ' + esc(s.summary)).join('<br>')}</div>` : ''}${m.pending ? `<div class="aipend"><div>${esc(m.pending.text)}</div><div class="row" style="margin-top:6px">${m.pending.done ? `<span class="muted">${esc(m.pending.done)}</span>` : `<button class="sm primary" type="button" onclick="aiConfirm(${i})">${t('Confirm')}</button><button class="sm" type="button" onclick="aiCancel(${i})">${t('Cancel')}</button>`}</div></div>` : ''}</div>`).join('')}
        ${BUSY ? `<div class="aim assistant muted">${t('Thinking…')}</div>` : ''}</div>
      <form onsubmit="event.preventDefault();aiSend(this)"><textarea name="q" rows="1" placeholder="${t('Ask something…')}" ${BUSY ? 'disabled' : ''} onkeydown="if(event.key==='Enter'&&!event.shiftKey){event.preventDefault();this.form.requestSubmit()}"></textarea><button class="primary" ${BUSY ? 'disabled' : ''}>${t('Send')}</button></form>`;
    document.body.appendChild(p);
    const box = document.getElementById('aiMsgs'); box.scrollTop = box.scrollHeight;
  }
  window.aiClose = () => { OPEN = false; paint(); };
  window.aiClear = () => { CHATS[V.appId] = []; paint(); };
  async function ask(body, appId) {
    BUSY = true; paint();
    try { return await call('POST', `api/apps/${appId}/assistant`, body); }
    catch (e) { return { reply: t('Sorry – ') + e.message, steps: [] }; }
    finally { BUSY = false; }
  }
  window.aiSend = async (form) => {
    const q = form.q.value.trim(); if (!q || BUSY) return;
    const appId = V.appId, msgs = CHATS[appId] ||= [];
    msgs.push({ role: 'user', content: q });
    const r = await ask({ messages: msgs.map(({ role, content }) => ({ role, content })) }, appId);
    msgs.push({ role: 'assistant', content: r.reply, steps: r.steps, pending: r.pending });
    paint(); document.querySelector('#aiPanel textarea')?.focus();
  };
  window.aiConfirm = async (i) => {
    const appId = V.appId, msgs = CHATS[appId], m = msgs[i]; if (!m?.pending || m.pending.done || BUSY) return;
    const r = await ask({ confirm: { tool: m.pending.tool, args: m.pending.args } }, appId);
    m.pending.done = r.reply; msgs.push({ role: 'assistant', content: r.reply, steps: r.steps });
    if (r.result) document.dispatchEvent(new CustomEvent('af:changed', { detail: { appId } }));
    paint(); if (r.result && typeof refreshFromServer === 'function') refreshFromServer(true);
  };
  window.aiCancel = (i) => { const m = CHATS[V.appId]?.[i]; if (m?.pending) { m.pending.done = t('Cancelled – nothing was changed.'); paint(); } };
  document.addEventListener('af:go', paint);
  document.addEventListener('af:loaded', paint);

  // ---------- Build → AI agents ----------
  const TRY = {};
  function renderAgents(a) {
    const list = a.agents ||= [];
    return `<div class="top"><h1>AI agents</h1><button class="primary" onclick="agAdd()">+ New agent</button></div>
      <p class="muted" style="margin-top:-6px">An agent follows your instructions using this app’s data, on the server’s local AI model. Run one from a workflow (“Run an AI agent”) or try it here. It acts with the permissions of the person whose action ran the workflow (scheduled workflows: the first admin), never deletes, and only creates or changes records when you allow it.</p>
      ${list.length ? list.map((g, i) => `<div class="card" style="margin-bottom:12px">
        <div class="row"><input style="flex:1;font-weight:600" aria-label="Agent name" value="${esc(g.name)}" onchange="agSet(${i},'name',this.value)">
          <select style="width:auto" aria-label="What it may do" onchange="agSet(${i},'tools',this.value)"><option value="read" ${g.tools !== 'write' ? 'selected' : ''}>Can only read data</option><option value="write" ${g.tools === 'write' ? 'selected' : ''}>Can read, create and update records</option></select>
          <button class="sm" onclick="agDel(${i})">Delete</button></div>
        <textarea style="margin-top:8px;min-height:90px" aria-label="Instructions" placeholder="Instructions, e.g. Look at orders with Status New older than 3 days and summarize who should be called." onchange="agSet(${i},'instructions',this.value)">${esc(g.instructions)}</textarea>
        <div class="row" style="margin-top:8px"><input style="flex:1" aria-label="Task for ${esc(g.name)} (optional)" placeholder="Try it with a task (optional)…" id="agTask${i}" value="${esc(TRY[g.id]?.task || '')}"><button onclick="agTry(${i})" ${TRY[g.id]?.busy ? 'disabled' : ''}>${TRY[g.id]?.busy ? 'Running…' : '▶ Try it'}</button></div>
        ${TRY[g.id]?.out ? `<div class="card" style="margin-top:8px;background:var(--bg)"><div style="white-space:pre-wrap">${esc(TRY[g.id].out.reply || TRY[g.id].out.error)}</div>${(TRY[g.id].out.steps || []).length ? `<div class="aisteps">${TRY[g.id].out.steps.map((s) => '• ' + esc(s.summary)).join('<br>')}</div>` : ''}${TRY[g.id].out.ranAs ? `<div class="aisteps">Ran as ${esc(TRY[g.id].out.ranAs)}</div>` : ''}</div>` : ''}</div>`).join('')
      : '<div class="card muted">No agents yet.</div>'}`;
  }
  const uid = () => Math.random().toString(36).slice(2, 10);
  window.agAdd = () => { (app().agents ||= []).push({ id: uid(), name: 'New agent', instructions: '', tools: 'read' }); save(); render(); };
  window.agSet = (i, k, v) => { app().agents[i][k] = v; save(); };
  window.agDel = (i) => { if (!confirm('Delete this agent? Workflows that run it will report an error.')) return; app().agents.splice(i, 1); save(); render(); };
  window.agTry = async (i) => {
    const a = app(), g = a.agents[i], task = document.getElementById('agTask' + i)?.value || '';
    TRY[g.id] = { task, busy: true }; render();
    try { save(); if (typeof chain !== 'undefined') await chain; TRY[g.id].out = await call('POST', `api/apps/${a.id}/agents/${g.id}/run`, { task }); }
    catch (e) { TRY[g.id].out = { error: e.message }; }
    TRY[g.id].busy = false; if (V.sec === 'agents') render();
  };
  EXT.appPages.agents = renderAgents;
  EXT.appLinks.push({ sec: 'agents', label: 'AI agents', api: true });

  // ---------- workflow actions ----------
  window.aiActionTypes = [['ai', 'AI step: fill a field'], ['agent', 'Run an AI agent']];
  window.aiActionEd = (P, i, ac, redraw, f) => {
    const ph = f ? `<small class="muted">Placeholders: ${f.fields.map((x) => `<code>{{${esc(x.name)}}}</code>`).join(' ')}</small>` : '';
    const fieldSel = (key, label, types) => `<select onchange="${P}[${i}].${key}=this.value"><option value="">${label}</option>${(f?.fields || []).filter((x) => !types || types.includes(x.type)).map((x) => `<option value="${esc(x.name)}" ${x.name === ac[key] ? 'selected' : ''}>${esc(x.label)}</option>`).join('')}</select>`;
    if (ac.type === 'agent') {
      const ags = app()?.agents || [];
      return `<select onchange="${P}[${i}].agent=this.value"><option value="">Choose an agent…</option>${ags.map((g) => `<option value="${esc(g.id)}" ${g.id === ac.agent ? 'selected' : ''}>${esc(g.name)}</option>`).join('')}</select>
        <textarea style="margin-top:6px" placeholder="Task, e.g. A new order of {{Qty}} came in – check the customer’s earlier orders." onchange="${P}[${i}].task=this.value">${esc(ac.task)}</textarea>
        <div style="margin-top:6px">${fieldSel('save_to', 'Save the agent’s answer into… (optional)', ['text', 'textarea', 'richtext'])}</div>${ph}
        <small class="muted" style="display:block">${ags.length ? '' : 'Create agents in Build → AI agents. '}Runs after the record is saved, on the local AI model; the result appears in Recent runs.</small>`;
    }
    return `<textarea placeholder="Prompt, e.g. Classify this support message as Bug, Question or Feature: {{Message}}" onchange="${P}[${i}].prompt=this.value">${esc(ac.prompt)}</textarea>
      <div style="margin-top:6px">${fieldSel('field', 'Save the answer into…', null)}</div>${ph}
      <small class="muted" style="display:block">For a dropdown the answer is always one of its choices; for a number field, a number. Runs after the record is saved, on the local AI model.</small>`;
  };
})();
