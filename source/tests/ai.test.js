// Runs one request at a time: the quick assistant test first, then the generations (each can take minutes on a
// 4 GB GPU, more when another program such as an emulator holds GPU memory).
// Feature #29 – the AI app generator with a local model through Ollama: Qwen3-4B-Instruct-2507 from Hugging Face when
// installed, otherwise qwen2.5:3b (generator.js PREFERRED order).
// Runs real generations, so it needs Ollama running with the model installed (deploy/ollama/install-model.*);
// otherwise every test is skipped with the reason. Each generation takes ~20–90 s on a 4 GB GPU.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startServer, seed } = require('./helpers');

const HOST = process.env.OLLAMA_TEST_HOST || 'http://127.0.0.1:11434';
const PREFERRED = ['qwen3-4b-instruct', 'hf.co/unsloth/Qwen3-4B-Instruct-2507-GGUF:Q4_K_M', 'qwen2.5:3b'];
let expected = null;
let srv, S, why = null;
before(async () => {
  if (process.env.SKIP_AI) { why = "SKIP_AI is set (real generations take minutes)"; return; }
  try {
    const t = await fetch(HOST + '/api/tags', { signal: AbortSignal.timeout(3000) }).then((r) => r.json());
    const names = (t.models || []).map((m) => m.name.replace(/:latest$/, ''));
    expected = PREFERRED.find((n) => names.includes(n));
    if (!expected) why = 'none of the recommended models is installed (run deploy/ollama/install-model)';
  } catch { why = 'Ollama is not running'; }
  if (why) return;
  srv = await startServer({ OLLAMA_HOST: HOST, OLLAMA_MODEL: '' }); S = await seed(srv);
});
after(async () => { await srv?.stop(); });
const gen = (body) => S.admin('POST', '/api/generate', body);

test('#29 the generator offers the installed models and picks the best recommended one by default', async (t) => {
  if (why) return t.skip(why);
  const m = (await S.admin('GET', '/api/generate/models')).body;
  assert.equal(m.running, true);
  assert.equal(m.default.replace(/:latest$/, ''), expected);
  assert.ok(m.models.some((x) => x.name === m.default));
});

let first;
// #38 – the in-app assistant on the real local model: it must look the numbers up with tools, not invent them.
test('#38 the assistant answers a data question on the real local model, using the tools', { timeout: 900000 }, async (t) => {
  if (why) return t.skip(why);
  for (const [qty, status] of [[3, 'New'], [5, 'Shipped'], [7, 'New']]) await S.admin('POST', `/api/apps/${S.appId}/forms/Orders/records`, { data: { Customer: S.asha.id, Qty: qty, Status: status } });
  const r = await S.user('POST', `/api/apps/${S.appId}/assistant`, { messages: [{ role: 'user', content: 'How many orders have the status New?' }] });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  console.log(`assistant (${r.body.model}, ${r.body.ms} ms): ${r.body.reply} | ${JSON.stringify(r.body.steps)}`);
  assert.ok(r.body.steps.length >= 1, 'it used a tool');
  assert.ok(r.body.steps.every((s) => ['search_records', 'summarize_records', 'get_record'].includes(s.tool)), 'read-only tools for a question');
  assert.match(r.body.reply, /\b2\b|\btwo\b/i);
  assert.ok(!r.body.pending);
});

test('#29 a description becomes a working app (real local generation)', { timeout: 900000 }, async (t) => {
  if (why) return t.skip(why);
  const prompt = 'A small CRM: companies (name, industry, website), contacts linked to a company with email and phone, and deals linked to a company with an amount, a stage (Lead, Proposal, Won, Lost) and a close date. Add a board of deals by stage.';
  const t0 = Date.now(); const r = await gen({ prompt }); const ms = Date.now() - t0;
  assert.equal(r.status, 200, JSON.stringify(r.body).slice(0, 300));
  first = { prompt, spec: r.body.spec };
  const app = r.body.app;
  t.diagnostic(`model ${r.body.model}: ${(ms / 1000).toFixed(1)} s, ${app.forms.length} forms, ${app.reports.length} reports, ${Object.values(app.records).flat().length} sample records`);
  assert.equal(r.body.model.replace(/:latest$/, ''), expected);
  assert.ok(app.forms.length >= 3, 'companies, contacts, deals');
  const names = app.forms.map((f) => f.name.toLowerCase()).join(' ');
  for (const w of ['compan', 'contact', 'deal']) assert.ok(names.includes(w), `a form for ${w}: ${names}`);
  const deals = app.forms.find((f) => /deal/i.test(f.name));
  assert.ok(deals.fields.some((x) => x.type === 'lookup'), 'deals link to a company');
  assert.ok(deals.fields.some((x) => ['currency', 'number', 'decimal'].includes(x.type)), 'deal amount is a number');
  assert.ok(deals.fields.some((x) => ['dropdown', 'radio'].includes(x.type) && (x.options || []).length >= 3), 'deal stage is a choice');
  // the generated app saves and works like any other app
  const id = 'gen' + Date.now().toString(36);
  const { records, ...definition } = app;
  const upserts = Object.entries(records || {}).flatMap(([formId, list]) => list.map((x) => ({ ...x, formId })));
  const s = await S.admin('POST', `/api/apps/${id}/sync`, { definition, upserts });
  assert.equal(s.status, 200, JSON.stringify(s.body).slice(0, 300));
  const saved = (await S.admin('GET', `/api/apps/${id}`)).body;
  assert.equal(saved.forms.length, app.forms.length);
});

test('#29 asking for a change keeps the app and applies the change', { timeout: 900000 }, async (t) => {
  if (why) return t.skip(why);
  if (!first) return t.skip('the first generation did not run');
  const r = await gen({ prompt: 'Add a "Priority" dropdown (Low, Medium, High) to deals.', previous: first });
  assert.equal(r.status, 200, JSON.stringify(r.body).slice(0, 300));
  const deals = r.body.app.forms.find((f) => /deal/i.test(f.name));
  assert.ok(deals, 'deals form kept');
  const p = deals.fields.find((x) => /priority/i.test(x.label));
  assert.ok(p && ['dropdown', 'radio'].includes(p.type), 'priority added');
  assert.ok(r.body.app.forms.length >= 3, 'other forms kept');
});
