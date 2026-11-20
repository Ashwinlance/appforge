// Feature #38 – the AI assistant inside apps, AI agents and the "AI step" workflow action, on the local Ollama model.
//   POST /api/apps/:app/assistant { messages: [{role, content}], confirm?: {tool, args} }
//        → { reply, steps: [{tool, args, summary}], pending?: {tool, args, text} }
//   POST /api/apps/:app/agents/:id/run { task }   (builders: try an agent)
// The model answers by calling the same tools as MCP (#39) – search, summarize, get, create, update – always with the
// signed-in person's permissions. The assistant never changes data on its own: a create/update comes back as `pending`
// and runs only when the person confirms it. Agents (app definition: agents: [{id, name, instructions, tools:
// 'read'|'write'}]) run from workflows ("Run an AI agent") and may write when allowed; they never delete.
// Workflow action "AI step" { prompt, field }: the model's answer (constrained to the field's choices for dropdowns,
// to a number for number fields) is saved into the record.
module.exports = function assistant(ctx) {
  const { db, send, readBody, HttpError, need, canBuild, log } = ctx;
  const OLLAMA = () => (process.env.OLLAMA_HOST || 'http://127.0.0.1:11434').replace(/\/+$/, '').replace(/^(?!https?:\/\/)/, 'http://');
  const MAX_STEPS = 6;
  const generator = require('../generator');
  async function model(requested) { if (requested) return requested; const m = await generator.listModels(); if (m.provider === 'anthropic') throw new HttpError(503, 'The assistant runs on the local Ollama model – set AI_PROVIDER=ollama (see documentation/AI_SETUP.md).'); if (!m.running) throw new HttpError(503, 'The AI model isn’t running (Ollama). Start the Ollama app and try again.'); if (!m.models.length) throw new HttpError(503, 'No AI model is installed. See documentation/AI_SETUP.md.'); return m.default; }
  async function chat(messages, { tools, format, modelName, numCtx = 8192 }) {
    let r;
    try {
      r = await fetch(`${OLLAMA()}/api/chat`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(+process.env.AI_TIMEOUT_MS || 300000),
        body: JSON.stringify({ model: modelName, messages, stream: false, think: false, ...(tools ? { tools } : {}), ...(format ? { format } : {}), options: { temperature: 0.1, num_ctx: numCtx } }) });
    } catch (e) { throw new HttpError(503, 'Could not reach the AI model (Ollama): ' + (e.name === 'TimeoutError' ? 'it took too long' : e.message)); }
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new HttpError(502, 'The AI model failed: ' + (j.error || r.status));
    return j.message || { role: 'assistant', content: '' };
  }

  // ---------- the app, described for the model ----------
  const appFor = (appId, me) => { const row = db.prepare('SELECT * FROM apps WHERE id = ?').get(appId); if (!row) throw new HttpError(404, 'App not found'); const live = ctx.liveRow(row, me); return { ...JSON.parse(live.definition), id: row.id, name: live.name }; };
  function describe(app, me) {
    return (app.forms || []).map((f) => {
      const p = ctx.perms.policy(me, app, app.id, f.id); if (!p.full && p.view === 'none') return null;
      const fields = f.fields.filter((x) => p.full || !p.hidden.has(x.name)).map((x) => `${x.name} (${x.type}${x.options ? ': ' + x.options.join('/') : ''}${x.type === 'lookup' ? ' → ' + ((app.forms || []).find((y) => y.id === x.lookupForm)?.name || '?') : ''})`);
      return `- ${f.name}: ${fields.join(', ')}`;
    }).filter(Boolean).join('\n');
  }
  const TOOL_NAMES = { read: ['search_records', 'summarize_records', 'get_record'], write: ['create_record', 'update_record'] };
  // The MCP tools, without the "app" argument (the assistant works inside one app).
  function toolDefs(write) {
    return ctx.mcpTools.filter((t) => TOOL_NAMES.read.includes(t.name) || (write && TOOL_NAMES.write.includes(t.name))).map((t) => {
      const { app, ...props } = t.inputSchema.properties;
      return { type: 'function', function: { name: t.name, description: t.description, parameters: { type: 'object', properties: props, required: (t.inputSchema.required || []).filter((r) => r !== 'app') } } };
    });
  }
  const isWrite = (n) => TOOL_NAMES.write.includes(n);
  function runTool(me, appId, name, args) {
    if (![...TOOL_NAMES.read, ...TOOL_NAMES.write].includes(name)) throw Object.assign(new Error(`Unknown tool ${name}`), { tool: true });
    const a = { ...(args && typeof args === 'object' ? args : {}), app: appId };
    const out = ctx.mcpRun[name](me, a);
    if (isWrite(name)) ctx.auditLog?.('ai.' + name, { appId, target: `${a.form}${a.id ? ' / ' + a.id : ''}` });
    return out;
  }
  const short = (name, args, out) => {
    if (name === 'search_records') return `Looked up ${args.form}: ${out.total} record${out.total === 1 ? '' : 's'}`;
    if (name === 'summarize_records') return `Summarized ${args.form}`;
    if (name === 'get_record') return `Opened a ${args.form} record`;
    if (name === 'create_record') return `Created a ${args.form} record`;
    if (name === 'update_record') return `Updated a ${args.form} record`;
    return name;
  };
  const describeAction = (name, args) => `${name === 'create_record' ? 'New' : 'Change'} ${args.form} record${args.id ? ` ${args.id}` : ''}: ${Object.entries(args.data || {}).map(([k, v]) => `${k} = ${typeof v === 'object' ? JSON.stringify(v) : v}`).join(', ')}`;

  // The tool loop. writes: 'confirm' (assistant) | 'auto' (agent allowed to write) | false (read-only)
  async function loop({ me, app, system, history, writes, modelName }) {
    const tools = toolDefs(writes !== false), messages = [{ role: 'system', content: system }, ...history], steps = [];
    for (let i = 0; i < MAX_STEPS; i++) {
      const msg = await chat(messages, { tools, modelName });
      const calls = (msg.tool_calls || []).filter((c) => c.function?.name);
      if (!calls.length) return { reply: String(msg.content || '').trim() || 'I couldn’t find an answer to that.', steps };
      messages.push({ role: 'assistant', content: msg.content || '', tool_calls: calls });
      for (const c of calls) {
        const name = c.function.name; let args = c.function.arguments;
        if (typeof args === 'string') { try { args = JSON.parse(args); } catch { args = {}; } }
        if (isWrite(name) && writes === 'confirm') return { reply: String(msg.content || '').trim() || 'I can do this for you – please confirm:', steps, pending: { tool: name, args, text: describeAction(name, args) } };
        let result;
        try { result = runTool(me, app.id, name, args); steps.push({ tool: name, args, summary: short(name, args, result) }); }
        catch (e) { if (!e.tool && !(e instanceof HttpError)) throw e; result = { error: e.message }; steps.push({ tool: name, args, summary: `${name}: ${e.message}` }); }
        messages.push({ role: 'tool', tool_name: name, content: JSON.stringify(result).slice(0, 12000) });
      }
    }
    return { reply: 'That needed too many steps – try asking something more specific.', steps };
  }
  const today = () => new Date().toISOString().slice(0, 10);
  const assistantPrompt = (app, me) => `You are the assistant inside the AppForge app "${app.name}". Today is ${today()}. You are talking with ${me.name}.
Forms and their fields (use these exact form and field names in tool calls):
${describe(app, me)}
Rules: use the tools to look up data – never invent records or numbers. Keep answers short and plain, in the user's language. If something is not in the data, say so. To add or change a record, call create_record or update_record; the user will be asked to confirm.`;

  // ---------- agents and the AI step, as workflow actions (run after the save) ----------
  ctx.extraActions = Object.assign(ctx.extraActions || {}, {
    async ai(x) {
      const field = x.form.fields.find((f) => f.name === x.ac.field); if (!field) throw new Error(`no field "${x.ac.field}"`);
      const prompt = ctx.fillTemplate(x.ac.prompt || '', x); if (!prompt.trim()) throw new Error('the AI step has no prompt');
      const NUM = ['number', 'decimal', 'currency', 'rating'].includes(field.type), CHOICE = ['dropdown', 'radio'].includes(field.type) && field.options?.length;
      const format = { type: 'object', properties: { value: CHOICE ? { type: 'string', enum: field.options } : NUM ? { type: 'number' } : field.type === 'checkbox' ? { type: 'boolean' } : { type: 'string' } }, required: ['value'] };
      const msg = await chat([{ role: 'system', content: `Answer with JSON {"value": …} only.${CHOICE ? ` value must be one of: ${field.options.join(', ')}.` : ''} Field: ${field.label}.` }, { role: 'user', content: prompt }], { format, modelName: await model(), numCtx: 4096 });
      let value; try { value = JSON.parse(msg.content).value; } catch { throw new Error('the AI answer was not usable'); }
      if (CHOICE && !field.options.includes(value)) throw new Error(`the AI answered "${value}", which is not one of the choices`);
      const cur = db.prepare('SELECT * FROM records WHERE id = ?').get(x.rec.id); if (!cur) throw new Error('the record was deleted');
      const data = ctx.cleanData(x.form, { [field.name]: value }, JSON.parse(cur.data));
      db.prepare('UPDATE records SET data = ?, updated_at = ? WHERE id = ?').run(JSON.stringify(data), Date.now(), cur.id);
      return `AI step set ${field.label} to ${JSON.stringify(data[field.name])}`;
    },
    async agent(x) {
      const app = { ...x.def, id: x.appId }, ag = (app.agents || []).find((a) => a.id === x.ac.agent); if (!ag) throw new Error('the agent was deleted');
      // the person whose action ran the workflow; scheduled runs act as the first admin
      const actor = (x.me && db.prepare('SELECT * FROM users WHERE id = ?').get(x.me.id)) || db.prepare("SELECT * FROM users WHERE role = 'admin' ORDER BY rowid LIMIT 1").get();
      const key = ag.id + '|' + x.rec.id;
      if (busy.has(key)) return `agent “${ag.name}” skipped: it is already working on this record (its own change ran the workflow again)`;
      busy.add(key);
      let r; try { r = await runAgent(app, ag, ctx.fillTemplate(x.ac.task || '', x), actor); } finally { busy.delete(key); }
      if (x.ac.save_to && x.rec.id) {
        const f = x.form.fields.find((y) => y.name === x.ac.save_to), cur = f && db.prepare('SELECT * FROM records WHERE id = ?').get(x.rec.id);
        if (cur) { const data = ctx.cleanData(x.form, { [f.name]: r.reply.slice(0, 5000) }, JSON.parse(cur.data)); db.prepare('UPDATE records SET data = ?, updated_at = ? WHERE id = ?').run(JSON.stringify(data), Date.now(), cur.id); }
      }
      return `agent “${ag.name}”: ${r.steps.map((s) => s.summary).join('; ') || 'no tools used'} → ${r.reply.slice(0, 300)}`;
    },
  });
  const busy = new Set();
  async function runAgent(app, ag, task, me) {
    if (!me) throw new Error('there is no account to run the agent as');
    const system = `You are "${ag.name}", an automated agent working in the AppForge app "${app.name}". Today is ${today()}.\nYour instructions:\n${ag.instructions || ''}\nForms and fields:\n${describe(app, me)}\nUse the tools; never invent data. ${ag.tools === 'write' ? 'You may create and update records when your instructions call for it.' : 'You can only read data.'} Finish with a short summary of what you found or did.`;
    return loop({ me, app, system, history: [{ role: 'user', content: task || 'Do your job.' }], writes: ag.tools === 'write' ? 'auto' : false, modelName: await model() }).then((r) => ({ ...r, ranAs: me.name }));
  }

  async function handle(req, res, parts, url, me) {
    if (parts[0] !== 'api' || parts[1] !== 'apps' || !['assistant', 'agents'].includes(parts[3])) return false;
    if (!me) throw new HttpError(401, 'Not signed in');
    need(me.role !== 'portal' && ctx.canSeeApp(me, parts[2]), 'You do not have access to this app');
    const app = appFor(parts[2], me), b = await readBody(req);
    if (parts[3] === 'assistant' && parts.length === 4 && req.method === 'POST') {
      ctx.rateLimit('assistant|' + me.id, 40, 10 * 60e3, 'You asked the assistant a lot just now – wait a few minutes.');
      if (b.confirm) {   // the person confirmed a change the assistant proposed
        if (!isWrite(b.confirm.tool)) throw new HttpError(400, 'Only proposed changes can be confirmed');
        try { const out = runTool(me, app.id, b.confirm.tool, b.confirm.args); return send(res, 200, { reply: b.confirm.tool === 'create_record' ? 'Done – the record was created.' : 'Done – the record was updated.', steps: [{ tool: b.confirm.tool, args: b.confirm.args, summary: short(b.confirm.tool, b.confirm.args, out) }], result: out }), true; }
        catch (e) { if (e.tool || e instanceof HttpError) return send(res, 200, { reply: 'That didn’t work: ' + e.message, steps: [] }), true; throw e; }
      }
      const history = (Array.isArray(b.messages) ? b.messages : []).slice(-12).filter((m) => ['user', 'assistant'].includes(m.role) && typeof m.content === 'string').map((m) => ({ role: m.role, content: m.content.slice(0, 4000) }));
      if (!history.length || history[history.length - 1].role !== 'user') throw new HttpError(400, 'Ask a question');
      const t0 = Date.now(), modelName = await model(b.model && (await generator.listModels()).models.some((m) => m.name === b.model) ? b.model : null);
      const r = await loop({ me, app, system: assistantPrompt(app, me), history, writes: 'confirm', modelName });
      log.info('assistant answered', { app: app.id, steps: r.steps.length, ms: Date.now() - t0 });
      return send(res, 200, { ...r, model: modelName, ms: Date.now() - t0 }), true;
    }
    if (parts[3] === 'agents' && parts[5] === 'run' && req.method === 'POST') {
      need(canBuild(me), 'Only admins and developers can run agents by hand');
      const ag = (app.agents || []).find((a) => a.id === parts[4]); if (!ag) throw new HttpError(404, 'Agent not found');
      ctx.rateLimit('agent|' + me.id, 30, 10 * 60e3, 'Too many agent runs – wait a few minutes.');
      return send(res, 200, await runAgent(app, ag, String(b.task || ''), me)), true;
    }
    throw new HttpError(404, 'No such endpoint');
  }
  return { handle };
};
