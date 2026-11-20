// Feature #38 – the in-app AI assistant, AI agents and the AI step, against a scripted mock of Ollama's chat API, so
// every tool call and permission check is exact. (tests/ai.test.js has a run on the real local model.)
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { startServer, seed, uid, pw, wait } = require('./helpers');

// The mock model: each /api/chat request takes the next scripted reply (a function of the request).
const chats = []; let script = [];
const call = (name, args) => ({ role: 'assistant', content: '', tool_calls: [{ function: { name, arguments: args } }] });
const say = (content) => ({ role: 'assistant', content });
const mock = http.createServer((req, res) => {
  const c = []; req.on('data', (d) => c.push(d)); req.on('end', () => {
    res.setHeader('Content-Type', 'application/json');
    if (req.url === '/api/tags') return res.end(JSON.stringify({ models: [{ name: 'qwen3-4b-instruct:latest', size: 2.5e9, details: { parameter_size: '4B' } }] }));
    if (req.url === '/api/chat') {
      const body = JSON.parse(Buffer.concat(c)); chats.push(body);
      const next = typeof script === 'function' ? script : script.shift();   // a function answers every request
      if (!next) { res.statusCode = 500; return res.end(JSON.stringify({ error: 'no scripted reply' })); }
      return res.end(JSON.stringify({ model: body.model, message: typeof next === 'function' ? next(body) : next, done: true }));
    }
    res.statusCode = 404; res.end('{}');
  });
});
let srv, S, role, outsider;
const toolMsg = (body) => body.messages.filter((m) => m.role === 'tool').map((m) => JSON.parse(m.content));
before(async () => {
  await new Promise((r) => mock.listen(0, '127.0.0.1', r));
  srv = await startServer({ OLLAMA_HOST: `http://127.0.0.1:${mock.address().port}` }); S = await seed(srv);
  const def = (await S.admin('GET', `/api/apps/${S.appId}`)).body; delete def.records; delete def.large;
  role = uid();
  def.permissions = { roles: [{ id: role, name: 'Clerk', forms: { [S.ord.id]: { view: 'own', create: true, edit: 'own', delete: 'none', hidden: ['Price'] }, [S.cust.id]: { view: 'all', create: false, edit: 'none', delete: 'none' } } }] };
  def.forms.find((f) => f.id === S.ord.id).fields.push({ id: uid(), type: 'textarea', label: 'Note', name: 'Note' }, { id: uid(), type: 'dropdown', label: 'Priority', name: 'Priority', options: ['Low', 'High'] });
  def.agents = [{ id: 'ag1', name: 'Order checker', instructions: 'Count the orders and report.', tools: 'read' }, { id: 'ag2', name: 'Fixer', instructions: 'Mark orders packed.', tools: 'write' }];
  assert.equal((await S.admin('POST', `/api/apps/${S.appId}/sync`, { definition: def })).status, 200);
  await S.admin('PUT', `/api/apps/${S.appId}/members/${S.userU.id}`, { roleId: role });
  // two orders by the admin (Uma can't see them), one by Uma
  await S.admin('POST', `/api/apps/${S.appId}/forms/Orders/records`, { data: { Customer: S.asha.id, Qty: 2, Price: 100 } });
  await S.admin('POST', `/api/apps/${S.appId}/forms/Orders/records`, { data: { Customer: S.asha.id, Qty: 9, Price: 50 } });
  await S.user('POST', `/api/apps/${S.appId}/forms/Orders/records`, { data: { Customer: S.asha.id, Qty: 4 } });
  const P = pw(); await S.admin('POST', '/api/users', { name: 'Olive', email: 'olive@t.local', password: P, role: 'user', apps: [] });
  outsider = srv.client(); await outsider('POST', '/api/login', { email: 'olive@t.local', password: P });
});
after(async () => { mock.close(); await srv.stop(); });
const ask = (c, q, extra = {}) => c('POST', `/api/apps/${S.appId}/assistant`, { messages: [{ role: 'user', content: q }], ...extra });

test('#38 the assistant answers from data it looks up – with the person’s permissions', async () => {
  chats.length = 0;
  script = [call('summarize_records', { form: 'Orders', agg: 'count' }), (b) => say(`You have ${toolMsg(b)[0].records} orders.`)];
  const r = await ask(S.user, 'How many orders do I have?');
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.reply, 'You have 1 orders.', 'only her own order counts');
  assert.deepEqual(r.body.steps.map((s) => s.summary), ['Summarized Orders']);
  assert.equal(r.body.model, 'qwen3-4b-instruct:latest');
  // what the model was told: the app's forms without the hidden field, today's date, the tools (no delete, no app argument)
  const sys = chats[0].messages[0].content;
  assert.match(sys, /Orders: Customer \(lookup → Customers\), Qty \(number\)/); assert.ok(!/Price/.test(sys), 'hidden field not described');
  assert.match(sys, new RegExp(new Date().toISOString().slice(0, 10)));
  const tools = chats[0].tools.map((t) => t.function.name);
  assert.deepEqual(tools.sort(), ['create_record', 'get_record', 'search_records', 'summarize_records', 'update_record']);
  assert.ok(!('app' in chats[0].tools[0].function.parameters.properties));
  assert.equal(chats[0].stream, false); assert.equal(chats[0].think, false);
  // the admin sees all three
  script = [call('summarize_records', { form: 'Orders', agg: 'sum', field: 'Qty' }), (b) => say(`Total quantity ${toolMsg(b)[0].sum}.`)];
  assert.equal((await ask(S.admin, 'Total quantity?')).body.reply, 'Total quantity 15.');
});

test('#38 the assistant never changes data on its own: changes wait for Confirm', async () => {
  script = [call('create_record', { form: 'Orders', data: { Customer: 'Asha', Qty: 6, Note: 'by AI' } })];
  const r = await ask(S.user, 'Add an order of 6 for Asha');
  assert.equal(r.body.pending.tool, 'create_record');
  assert.match(r.body.pending.text, /New Orders record: Customer = Asha, Qty = 6, Note = by AI/);
  const before = (await S.admin('GET', `/api/apps/${S.appId}/forms/Orders/records`)).body;
  assert.equal(before.total ?? before.length, 3, 'nothing created yet');
  const c = await S.user('POST', `/api/apps/${S.appId}/assistant`, { confirm: r.body.pending });
  assert.equal(c.body.reply, 'Done – the record was created.');
  const rec = { id: c.body.result.created, data: c.body.result.data };
  assert.equal(rec.data.Qty, 6); assert.equal(rec.data.Customer, S.asha.id, 'lookup by title');
  const audit = (await S.admin('GET', '/api/admin/audit?action=ai.create_record')).body.entries;
  assert.equal(audit[0].actor_name, 'Uma');
  // confirming can't be used to sneak in other tools, and it keeps permissions: Uma can't change the admin's order
  assert.equal((await S.user('POST', `/api/apps/${S.appId}/assistant`, { confirm: { tool: 'delete_record', args: { form: 'Orders', id: rec.id } } })).status, 400);
  const adminOrder = (await S.admin('GET', `/api/apps/${S.appId}/forms/Orders/records`)).body;
  const theirs = (adminOrder.records || adminOrder).find((x) => x.data.Qty === 9);
  const u = await S.user('POST', `/api/apps/${S.appId}/assistant`, { confirm: { tool: 'update_record', args: { form: 'Orders', id: theirs.id, data: { Qty: 1 } } } });
  assert.match(u.body.reply, /didn’t work/);
  // a delete the model tries is refused as an unknown tool, and the model is told so
  script = [call('delete_record', { form: 'Orders', id: rec.id }), (b) => say('I can’t delete: ' + toolMsg(b)[0].error)];
  assert.match((await ask(S.user, 'delete it')).body.reply, /Unknown tool delete_record/);
});

test('#38 assistant access: signed in, app access, rate-limited', async () => {
  assert.equal((await srv.client()('POST', `/api/apps/${S.appId}/assistant`, { messages: [{ role: 'user', content: 'hi' }] })).status, 401);
  assert.equal((await ask(outsider, 'hi')).status, 403);
  assert.equal((await S.user('POST', `/api/apps/${S.appId}/assistant`, { messages: [] })).status, 400);
  // a model that keeps calling tools is stopped
  script = Array.from({ length: 6 }, () => call('search_records', { form: 'Customers' }));
  const r = await ask(S.user, 'loop');
  assert.match(r.body.reply, /too many steps/); assert.equal(r.body.steps.length, 6);
});

test('#38 agents: read-only agents can’t write; write agents can; both log their work', async () => {
  script = [call('summarize_records', { form: 'Orders', agg: 'count' }), (b) => say(`There are ${toolMsg(b)[0].records} orders.`)];
  assert.equal((await S.user('POST', `/api/apps/${S.appId}/agents/ag1/run`, { task: 'go' })).status, 403, 'users can’t run agents by hand');
  const r = await S.dev('POST', `/api/apps/${S.appId}/agents/ag1/run`, { task: 'go' });
  assert.equal(r.body.reply, 'There are 4 orders.', JSON.stringify(r.body)); assert.equal(r.body.ranAs, 'Dev');
  assert.ok(!chats.at(-1).tools.some((t) => t.function.name === 'update_record'), 'read-only agent has no write tools');
  assert.match(chats.at(-1).messages[0].content, /Count the orders and report\./);
  // the write agent updates without confirmation
  const list = (await S.admin('GET', `/api/apps/${S.appId}/forms/Orders/records`)).body, one = (list.records || list)[0];
  script = [call('update_record', { form: 'Orders', id: one.id, data: { Status: 'Packed' } }), say('Marked it packed.')];
  const w = await S.dev('POST', `/api/apps/${S.appId}/agents/ag2/run`, { task: 'pack' });
  assert.equal(w.body.reply, 'Marked it packed.');
  assert.equal((await S.admin('GET', `/api/apps/${S.appId}/forms/Orders/records/${one.id}`)).body.data.Status, 'Packed');
  assert.equal((await S.dev('POST', `/api/apps/${S.appId}/agents/nope/run`, {})).status, 404);
});

test('#38 workflow actions: the AI step fills a field (only allowed choices); a workflow runs an agent', async () => {
  const def = (await S.admin('GET', `/api/apps/${S.appId}`)).body; delete def.records; delete def.large;
  def.workflows = [{ id: uid(), name: 'Triage', formId: S.ord.id, event: 'create', cond: null, actions: [
    { type: 'ai', prompt: 'Priority for an order of {{Qty}}?', field: 'Priority' },
    { type: 'agent', agent: 'ag1', task: 'New order of {{Qty}}', save_to: 'Note' }] }];
  assert.equal((await S.admin('POST', `/api/apps/${S.appId}/sync`, { definition: def })).status, 200);
  chats.length = 0;
  // both run at once after the save: the AI step asks with a JSON schema, the agent with tools
  const answer = (choice) => (b) => b.format ? say(`{"value":"${choice}"}`) : toolMsg(b).length ? say(`Seen ${toolMsg(b)[0].records} orders.`) : call('summarize_records', { form: 'Orders', agg: 'count' });
  script = answer('High');
  const rec = (await S.user('POST', `/api/apps/${S.appId}/forms/Orders/records`, { data: { Customer: S.asha.id, Qty: 50 } })).body;
  let got; for (let i = 0; i < 100 && !(got?.data.Priority && got?.data.Note); i++) { await wait(100); got = (await S.admin('GET', `/api/apps/${S.appId}/forms/Orders/records/${rec.id}`)).body; }
  assert.equal(got.data.Priority, 'High');
  assert.match(got.data.Note, /^Seen \d orders\.$/);
  const fmt = chats.find((c) => c.format);
  assert.deepEqual(fmt.format.properties.value.enum, ['Low', 'High']); assert.match(fmt.messages[1].content, /order of 50/);
  const agentChat = chats.find((c) => c.tools);
  assert.match(agentChat.messages[1].content, /New order of 50/);
  const runs = (await S.admin('GET', `/api/apps/${S.appId}/workflow-runs?limit=20`)).body;
  assert.ok(runs.some((r) => r.ok && /AI step set Priority to "High"/.test(r.detail)));
  assert.ok(runs.some((r) => r.ok && /agent “Order checker”: Summarized Orders/.test(r.detail)));
  // an answer outside the choices is refused, not saved
  script = answer('Urgent');
  const r2 = (await S.user('POST', `/api/apps/${S.appId}/forms/Orders/records`, { data: { Customer: S.asha.id, Qty: 1 } })).body;
  let bad; for (let i = 0; i < 100 && !bad; i++) { await wait(100); bad = (await S.admin('GET', `/api/apps/${S.appId}/workflow-runs?limit=20`)).body.find((r) => !r.ok && /AI answered "Urgent", which is not one of the choices/.test(r.detail)); }
  assert.ok(bad, 'logged as a failed run');
  assert.equal((await S.admin('GET', `/api/apps/${S.appId}/forms/Orders/records/${r2.id}`)).body.data.Priority, undefined);
  script = [];
});

test('#38 when the model isn’t running, a clear error', async () => {
  const s2 = await startServer(); const T = await seed(s2);
  try {
    const r = await T.user('POST', `/api/apps/${T.appId}/assistant`, { messages: [{ role: 'user', content: 'hi' }] });
    assert.equal(r.status, 503); assert.match(r.body.error, /isn’t running/);
  } finally { await s2.stop(); }
});

test('#38 a filter given as one object (as small models do) still filters; malformed filters are errors, not ignored', async () => {
  script = [call('summarize_records', { form: 'Orders', agg: 'count', filters: { field: 'Qty', op: '>', value: 5 } }), (b) => say(JSON.stringify(toolMsg(b)[0]))];
  assert.ok(JSON.parse((await ask(S.admin, 'big orders?')).body.reply).records >= 2);
  script = [call('summarize_records', { form: 'Orders', filters: 'Qty>5' }), (b) => say(JSON.stringify(toolMsg(b)[0]))];
  assert.match(JSON.parse((await ask(S.admin, 'x')).body.reply).error, /filters must be a list/);
  script = [call('search_records', { form: 'Orders', filters: [{ field: 'Qty', op: 'like', value: 5 }] }), (b) => say(JSON.stringify(toolMsg(b)[0]))];
  assert.match(JSON.parse((await ask(S.admin, 'x')).body.reply).error, /Unknown condition "like"/);
});
