// AI app generator: turns a plain-language description into an AppForge app definition.
// The model returns a structured "app spec" (validated against the zod schema below); buildApp() then
// converts it into AppForge's own format (ids, field link names, lookups, reports, workflows, dashboard,
// sample records). Generated workflows only use "set field" and "show message" – never scripts – so
// nothing the model writes runs as code on the server (formulas are simple expressions, as for any app).
//
// Providers (env AI_PROVIDER):
//   ollama (default) – a local model through Ollama. OLLAMA_HOST (default http://127.0.0.1:11434),
//                      OLLAMA_MODEL (default: the first installed of PREFERRED below – qwen3-4b-instruct is
//                      Qwen3-4B-Instruct-2507 from Hugging Face, installed by deploy/ollama/install-model.*; it fits a
//                      4 GB GPU). Without any of those, the smallest installed model is used.
//                      Free, private, runs on this computer. Users can pick any installed model in the dialog.
//   anthropic        – Claude through the Anthropic API; needs ANTHROPIC_API_KEY.
const crypto = require('node:crypto');

const PROVIDER = (process.env.AI_PROVIDER || 'ollama').toLowerCase();
const OLLAMA_HOST = (process.env.OLLAMA_HOST || 'http://127.0.0.1:11434').replace(/\/+$/, '').replace(/^(?!https?:\/\/)/, 'http://');
// Recommended local models, best first (all fit a 4 GB GPU). OLLAMA_MODEL overrides the choice.
const PREFERRED = ['qwen3-4b-instruct', 'hf.co/unsloth/Qwen3-4B-Instruct-2507-GGUF:Q4_K_M', 'qwen2.5:3b'];
const OLLAMA_MODEL = process.env.OLLAMA_MODEL || PREFERRED[0];
// The model to use when the person doesn't pick one: OLLAMA_MODEL if set and installed, else the best installed one.
const pickDefault = (models) => {
  const has = (n) => models.some((m) => m.name === n || m.name === n + ':latest');
  const full = (n) => models.find((m) => m.name === n || m.name === n + ':latest')?.name;
  if (process.env.OLLAMA_MODEL && has(process.env.OLLAMA_MODEL)) return full(process.env.OLLAMA_MODEL);
  for (const n of PREFERRED) if (has(n)) return full(n);
  return models[0]?.name || OLLAMA_MODEL;
};
const CLAUDE_MODEL = 'claude-opus-5-5';
const MODEL = PROVIDER === 'anthropic' ? CLAUDE_MODEL : OLLAMA_MODEL;

const FIELD_TYPES = ['text', 'textarea', 'number', 'decimal', 'currency', 'email', 'phone', 'url', 'date', 'datetime',
  'dropdown', 'radio', 'multiselect', 'checkbox', 'lookup', 'formula', 'rating'];
const CHOICE = ['dropdown', 'radio', 'multiselect'];
const NUMERIC = ['number', 'decimal', 'currency', 'rating'];
const OPS = ['=', '!=', '>', '<', '>=', '<=', 'contains', 'empty', 'not empty'];
const TYPE_WORD = { number: 'number', decimal: 'number', currency: 'amount', rating: 'rating', checkbox: 'true/false', dropdown: 'choice', radio: 'choice' };

class GeneratorError extends Error { constructor(status, message) { super(message); this.status = status; } }

// ---------- the app spec schema (shared by every provider) ----------
let schema; // built on first use so the rest of AppForge runs without `npm install`
function loadSchema() {
  if (schema) return schema;
  let z;
  try { ({ z } = require('zod')); } catch { throw new GeneratorError(501, 'The AI generator needs its packages: run "npm install" in the AppForge folder, then restart the server.'); }
  const S = z.string();
  const Field = z.object({
    label: S.describe('Shown to users, e.g. "Unit price"'),
    name: S.describe('Link name: letters, digits and underscores only, unique in the form, e.g. "Unit_price". Formulas use these.'),
    type: z.enum(FIELD_TYPES),
    required: z.boolean(),
    options: z.array(S).describe('Choices for dropdown / radio / multiselect; empty otherwise'),
    lookupForm: S.describe('For lookup: the exact name of another form in this app; empty otherwise'),
    formula: S.describe('For formula: a JavaScript arithmetic expression over other fields\' link names in the same form, e.g. "Qty * Unit_price"; empty otherwise'),
    default: S.describe('Default value as text, or empty'),
  });
  const Spec = z.object({
    name: S.describe('Short app name'),
    summary: S.describe('One or two sentences on what the app does'),
    forms: z.array(z.object({ name: S, fields: z.array(Field) })),
    reports: z.array(z.object({
      name: S, form: S.describe('Form name'), type: z.enum(['table', 'kanban', 'chart']),
      groupBy: S.describe('For kanban / chart: link name of a dropdown field; empty for table'),
      agg: z.enum(['count', 'sum', 'avg']), aggField: S.describe('For sum / avg: link name of a numeric field; empty otherwise'),
    })),
    workflows: z.array(z.object({
      name: S, form: S, event: z.enum(['create', 'edit', 'both']),
      condField: S.describe('Link name to test, or empty to always run'), condOp: z.enum(OPS), condValue: S,
      actions: z.array(z.object({
        type: z.enum(['set', 'alert']), field: S.describe('For set: link name'), value: S.describe('For set: new value as text'),
        message: S.describe('For alert: message shown to the user'),
      })),
    })),
    dashboard: z.array(z.object({
      type: z.enum(['kpi', 'report']), label: S, form: S.describe('For kpi'), agg: z.enum(['count', 'sum', 'avg']),
      aggField: S.describe('For kpi sum / avg: numeric link name'), report: S.describe('For report widgets: report name'),
    })),
    sampleRecords: z.array(z.object({
      form: S, values: z.array(z.object({
        field: S.describe('Link name'),
        value: S.describe('As text. Dates YYYY-MM-DD, checkboxes true/false, multiselect "a; b", lookup = the referenced record\'s first field value'),
      })),
    })),
  });
  schema = { z, Spec, jsonSchema: z.toJSONSchema(Spec) };
  return schema;
}

const SYSTEM = `You design apps for AppForge, a low-code platform. Given a description, return one complete app spec.

AppForge apps have:
- Forms (like database tables) with typed fields: ${FIELD_TYPES.join(', ')}. "lookup" links to a record of another form; "formula" is calculated from other fields of the same form; "rating" is 0-5 stars.
- Reports per form: table, kanban (columns from a dropdown field), or chart (count / sum / average grouped by a dropdown field).
- Workflows that run when a record is created and/or edited: an optional condition on one field, then actions that set a field value or show a message.
- A dashboard page of KPI numbers (count / sum / average over a form) and report widgets.

Design guidance:
- Model the real-world entities as 2 to 6 forms. Put the field that names a record (e.g. "Name", "Title") first in each form.
- Use lookups for relationships (e.g. an Order looks up a Customer), and dropdowns with sensible choices for statuses and categories.
- Mark the fields a record cannot work without as required. Give status dropdowns a default.
- Add useful formulas (totals, durations as numbers) only over number, decimal or currency fields.
- Give each form a table report, plus a kanban for anything with a workflow status and a chart where a breakdown helps.
- Add 1 to 4 workflows that encode real business rules, and a dashboard of 3 to 6 widgets.
- Add 3 to 5 realistic sample records per form; lookup values must match the first field of a sample record in the referenced form.
- Use the user's language for labels and data. Keep names short.`;

// Smaller local models follow a worked example better than prose alone.
const EXAMPLE = JSON.stringify({
  name: 'Book Club', summary: 'Members and the books they read.',
  forms: [
    { name: 'Members', fields: [
      { label: 'Name', name: 'Name', type: 'text', required: true, options: [], lookupForm: '', formula: '', default: '' },
      { label: 'Level', name: 'Level', type: 'dropdown', required: true, options: ['New', 'Regular'], lookupForm: '', formula: '', default: 'New' }] },
    { name: 'Readings', fields: [
      { label: 'Book', name: 'Book', type: 'text', required: true, options: [], lookupForm: '', formula: '', default: '' },
      { label: 'Member', name: 'Member', type: 'lookup', required: true, options: [], lookupForm: 'Members', formula: '', default: '' },
      { label: 'Pages', name: 'Pages', type: 'number', required: false, options: [], lookupForm: '', formula: '', default: '' },
      { label: 'Pages per day', name: 'Pages_per_day', type: 'formula', required: false, options: [], lookupForm: '', formula: 'Pages / 7', default: '' }] }],
  reports: [{ name: 'Members by level', form: 'Members', type: 'kanban', groupBy: 'Level', agg: 'count', aggField: '' }],
  workflows: [{ name: 'Welcome', form: 'Members', event: 'create', condField: '', condOp: '=', condValue: '', actions: [{ type: 'alert', field: '', value: '', message: 'Welcome to the club!' }] }],
  dashboard: [{ type: 'kpi', label: 'Members', form: 'Members', agg: 'count', aggField: '', report: '' }],
  sampleRecords: [
    { form: 'Members', values: [{ field: 'Name', value: 'Asha' }, { field: 'Level', value: 'Regular' }] },
    { form: 'Readings', values: [{ field: 'Book', value: 'Dune' }, { field: 'Member', value: 'Asha' }, { field: 'Pages', value: '412' }] }],
});

function buildMessages(prompt, previous) {
  return previous
    ? [{ role: 'user', content: previous.prompt },
       { role: 'assistant', content: JSON.stringify(previous.spec) },
       { role: 'user', content: `Update the app spec with this change, keeping everything else unless the change affects it:\n\n${prompt}` }]
    : [{ role: 'user', content: prompt }];
}

async function generateSpec(prompt, previous, model) {
  const spec = PROVIDER === 'anthropic' ? await generateWithClaude(prompt, previous) : await generateWithOllama(prompt, previous, model || OLLAMA_MODEL);
  return previous ? restoreDropped(spec, previous, prompt) : spec;
}

// When changing an app, forms the person didn't ask to remove must survive. Small models sometimes leave one
// out of the updated spec; it is put back from the previous version with its reports, workflows and samples.
const lc = (s) => String(s || '').trim().toLowerCase();
function droppedForms(spec, previous, prompt) {
  const now = new Set((spec.forms || []).map((f) => lc(f.name)));
  const removing = /\b(remove|delete|drop|get rid of|without)\b/i.test(prompt);
  return (previous.spec.forms || []).filter((f) => !now.has(lc(f.name)) && !(removing && lc(prompt).includes(lc(f.name).replace(/s$/, ''))));
}
function restoreDropped(spec, previous, prompt) {
  const gone = droppedForms(spec, previous, prompt); if (!gone.length) return spec;
  const names = new Set(gone.map((f) => lc(f.name))), from = previous.spec, mine = (x) => names.has(lc(x.form));
  return { ...spec, forms: [...(spec.forms || []), ...gone],
    reports: [...(spec.reports || []), ...(from.reports || []).filter(mine)],
    workflows: [...(spec.workflows || []), ...(from.workflows || []).filter(mine)],
    sampleRecords: [...(spec.sampleRecords || []), ...(from.sampleRecords || []).filter(mine)] };
}

// ---------- Ollama (local) ----------
// Uses Ollama's /api/chat with `format` set to the JSON schema, so output is constrained to valid JSON of
// that shape. Local models can still return values that break the schema's rules, so the reply is
// validated with zod and, if invalid, the model gets one retry with the validation errors.
// The reply is streamed: on a laptop a full app takes minutes, and a non-streamed request would hit Node's
// 5-minute wait-for-headers limit. A stall check aborts if the model produces nothing for 2 minutes.
// `think: false` turns off hidden reasoning on models that have it (gemma4 otherwise writes ~10x more tokens).
const OLLAMA_TOTAL_MS = 15 * 60e3, OLLAMA_STALL_MS = 2 * 60e3, OLLAMA_MAX_TOKENS = 4096; // replies seen: 0.4k-2k tokens
// Prompt size estimated at ~3 characters per token (generous, so the prompt is never silently truncated),
// plus room for the longest allowed reply, rounded up to 8K / 12K / 16K / 24K.
function contextFor(messages) {
  const need = Math.ceil(messages.reduce((n, m) => n + m.content.length, 0) / 3) + OLLAMA_MAX_TOKENS + 256;
  return [8192, 12288, 16384, 24576].find((c) => c >= need) || 32768;
}
async function ollamaChat(messages, model) {
  const ctl = new AbortController(); let why = '';
  const total = setTimeout(() => { why = 'total'; ctl.abort(); }, OLLAMA_TOTAL_MS);
  let stall; const poke = () => { clearTimeout(stall); stall = setTimeout(() => { why = 'stall'; ctl.abort(); }, OLLAMA_STALL_MS); };
  try {
    poke();
    let r;
    try {
      r = await fetch(`${OLLAMA_HOST}/api/chat`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: ctl.signal,
        // num_predict caps the reply: a full app is ~0.5-2k tokens, so 4k only cuts off a model stuck repeating itself.
        // num_ctx is sized to the request: a smaller window leaves GPU memory for the model itself, which on a
        // 4 GB GPU is the difference between running fully on the GPU and spilling onto the CPU (qwen2.5:3b:
        // 81 tok/s at 8K vs 55 tok/s at 16K).
        body: JSON.stringify({ model, messages, stream: true, think: false, format: loadSchema().jsonSchema, options: { temperature: 0.3, num_ctx: contextFor(messages), num_predict: OLLAMA_MAX_TOKENS, repeat_penalty: 1.1 } }),
      });
    } catch (e) {
      if (why) throw e;
      const code = e.cause?.code;
      if (code === 'ECONNREFUSED' || code === 'ENOTFOUND' || code === 'EAI_AGAIN') throw new GeneratorError(503, `Ollama isn't running at ${OLLAMA_HOST}. Start the Ollama app (or run "ollama serve"), then try again.`);
      throw new GeneratorError(502, `Could not talk to Ollama at ${OLLAMA_HOST}: ${code || e.message}`);
    }
    if (!r.ok) {
      const err = await r.json().catch(() => ({}));
      if (r.status === 404) {
        const have = await fetch(`${OLLAMA_HOST}/api/tags`).then((x) => x.json()).then((t) => t.models.map((m) => m.name)).catch(() => []);
        throw new GeneratorError(503, `The model "${model}" isn't installed in Ollama. Run "ollama pull ${model}"${have.length ? `, or pick one you have: ${have.join(', ')}` : ''}.`);
      }
      throw new GeneratorError(502, `Ollama returned an error: ${err.error || r.status}`);
    }
    // Ollama streams one JSON object per line: {message:{content}, done, total_duration, eval_count, error?}
    let text = '', buf = '', last = {};
    const dec = new TextDecoder();
    for await (const chunk of r.body) {
      poke();
      buf += dec.decode(chunk, { stream: true });
      let nl;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl).trim(); buf = buf.slice(nl + 1);
        if (!line) continue;
        const o = JSON.parse(line);
        if (o.error) throw new GeneratorError(502, `Ollama returned an error: ${o.error}`);
        text += o.message?.content || '';
        if (o.done) last = o;
      }
    }
    return { text, cutOff: last.done_reason === 'length', stats: { seconds: Math.round((last.total_duration || 0) / 1e9), outputTokens: last.eval_count } };
  } catch (e) {
    if (why === 'total') throw new GeneratorError(504, 'The local model took more than 15 minutes. Try a smaller description, or pick a smaller model.');
    if (why === 'stall') throw new GeneratorError(504, 'The local model stopped responding for 2 minutes. Check that Ollama is still running, then try again.');
    throw e;
  } finally { clearTimeout(total); clearTimeout(stall); }
}

// One request to the model, returning a schema-valid spec (one retry if the reply is cut off or invalid).
async function ollamaSpec(messages, model) {
  const { Spec } = loadSchema();
  const msgs = [...messages];
  let tokens = 0;
  for (let attempt = 1; attempt <= 2; attempt++) {
    const { text, stats, cutOff } = await ollamaChat(msgs, model);
    tokens += stats.outputTokens || 0;
    let json, problem;
    if (cutOff) {
      console.warn(`[generator] ${model} hit the ${OLLAMA_MAX_TOKENS}-token cap on attempt ${attempt}. Last 400 chars:\n${text.slice(-400)}`);
      if (attempt === 2) throw new GeneratorError(502, `The local model (${model}) got stuck repeating itself. Try again, describe a smaller app, or use a larger model.`);
      continue; // a cut-off reply isn't worth feeding back; start the same request again
    }
    try { json = JSON.parse(text); } catch { problem = 'The reply was not valid JSON.'; }
    if (json) {
      const v = Spec.safeParse(json);
      if (v.success) return { spec: v.data, text, tokens };
      problem = v.error.issues.slice(0, 8).map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
    }
    if (attempt === 2) throw new GeneratorError(502, `The local model's answer didn't fit the app format (${problem}). Try again, or describe a smaller app.`);
    msgs.push({ role: 'assistant', content: text }, { role: 'user', content: `That reply is invalid: ${problem}. Return the complete corrected JSON.` });
  }
}

// Structural review of a spec: things a usable app needs, plus every repair buildApp had to make.
// Small models tend to stop early (one form, one sample record), so these are fed back for another round.
function critique(spec) {
  const issues = [];
  const { app, notes } = buildApp(spec, () => {});
  for (const f of app.forms) {
    const n = app.records[f.id].length;
    if (n < 3) issues.push(`form "${f.name}" has ${n} sample record(s) – give it 3 to 5 realistic ones`);
    if (f.fields.length < 3) issues.push(`form "${f.name}" has only ${f.fields.length} field(s) – add the fields a real ${f.name} record needs`);
  }
  if (!app.reports.some((r) => r.type !== 'table')) issues.push('add at least one kanban or chart report grouped by a dropdown field (for example a Status dropdown)');
  if ((app.pages[0]?.widgets.length || 0) < 3) issues.push('give the dashboard 3 to 6 widgets');
  for (const n of notes) if (!n.startsWith('Few sample records')) issues.push(n);
  return issues;
}

// Review rounds only run while the whole generation stays near this budget, so fast models get a better
// design for a few extra seconds and slow models aren't made slower.
const OLLAMA_REVIEW_BUDGET_MS = 90e3, OLLAMA_MAX_REVIEWS = 2;
async function generateWithOllama(prompt, previous, model) {
  const started = Date.now();
  const base = [
    { role: 'system', content: `${SYSTEM}\n\nReply with JSON only, in exactly this shape (this example is a different, smaller app):\n${EXAMPLE}` },
    ...buildMessages(prompt, previous),
  ];
  let { spec, text, tokens } = await ollamaSpec(base, model);
  const keep = (sp) => (previous ? droppedForms(sp, previous, prompt).map((f) => `keep the form "${f.name}" from the current app – the change did not ask to remove it`) : []);
  let issues = [...keep(spec), ...critique(spec)], reviews = 0;
  while (issues.length && reviews < OLLAMA_MAX_REVIEWS) {
    const spent = Date.now() - started;
    if (spent + spent / (reviews + 1) > OLLAMA_REVIEW_BUDGET_MS) break; // the next round would likely go over budget
    reviews++;
    const ask = `Improve the app spec. Fix these problems: ${issues.map((x, i) => `${i + 1}) ${x}`).join(' ')}. ` +
      `Also check that everything in my request is covered: "${prompt}". Return the complete improved JSON.`;
    let next;
    try { next = await ollamaSpec([...base, { role: 'assistant', content: text }, { role: 'user', content: ask }], model); }
    catch { break; } // a failed review round keeps the answer we already have
    tokens += next.tokens;
    const nextIssues = [...keep(next.spec), ...critique(next.spec)];
    if (nextIssues.length <= issues.length) ({ spec, text } = next), issues = nextIssues; // keep whichever is better
  }
  lastStats = { provider: 'ollama', model, reviews, openIssues: issues.length, seconds: Math.round((Date.now() - started) / 1000), outputTokens: tokens };
  return spec;
}
let lastStats = null; // timing of the most recent local generation, returned to the UI

// ---------- Anthropic (Claude) ----------
async function generateWithClaude(prompt, previous) {
  let Anthropic, betaZodOutputFormat;
  try {
    Anthropic = require('@anthropic-ai/sdk').default;
    ({ betaZodOutputFormat } = require('@anthropic-ai/sdk/helpers/beta/zod'));
  } catch { throw new GeneratorError(501, 'The AI generator needs its packages: run "npm install" in the AppForge folder, then restart the server.'); }
  const { Spec } = loadSchema();
  let res;
  try {
    res = await new Anthropic().beta.messages.parse({
      model: CLAUDE_MODEL,
      max_tokens: 16000,
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default', // if Claude's safety classifiers decline, the API retries on a recommended fallback model
      output_config: { effort: 'medium', format: betaZodOutputFormat(Spec) },
      system: SYSTEM,
      messages: buildMessages(prompt, previous),
    });
  } catch (e) {
    if (e instanceof Anthropic.AuthenticationError) throw new GeneratorError(503, 'The server\'s Anthropic API key was rejected. Check ANTHROPIC_API_KEY and restart the server.');
    if (e instanceof Anthropic.PermissionDeniedError) throw new GeneratorError(503, 'The server\'s Anthropic API key isn\'t allowed to use this model.');
    if (e instanceof Anthropic.RateLimitError) throw new GeneratorError(429, 'The AI service is busy (rate limited). Try again in a minute.');
    if (e instanceof Anthropic.BadRequestError) throw new GeneratorError(502, 'The AI service rejected the request: ' + e.message);
    if (e instanceof Anthropic.APIConnectionError) throw new GeneratorError(502, 'Could not reach the AI service. Check the server\'s internet connection.');
    if (e instanceof Anthropic.APIError) throw new GeneratorError(502, `The AI service returned an error (${e.status}). Try again.`);
    // Not an API error: no credentials configured (the SDK throws before sending anything).
    throw new GeneratorError(503, 'AI generation isn\'t set up on this server. Set the ANTHROPIC_API_KEY environment variable and restart the server.');
  }
  if (res.stop_reason === 'refusal') throw new GeneratorError(422, 'The AI declined this request. Try describing the app differently.');
  if (res.stop_reason === 'max_tokens') throw new GeneratorError(422, 'The app was too large to generate in one go. Describe a smaller first version, then add to it.');
  if (!res.parsed_output) throw new GeneratorError(502, 'The AI returned an unreadable answer. Try again.');
  lastStats = { provider: 'anthropic', model: CLAUDE_MODEL };
  return res.parsed_output;
}

// ---------- spec -> AppForge definition ----------
const newId = () => crypto.randomBytes(4).toString('hex');
const ident = (s) => String(s || 'field').replace(/[^A-Za-z0-9_]/g, '_').replace(/^(\d)/, '_$1');
const same = (a, b) => String(a || '').trim().toLowerCase() === String(b || '').trim().toLowerCase();
// Models often write "www.acme.com"; the server only accepts http(s)/mailto links, so add https:// or drop it.
const webAddress = (v) => { const s = String(v ?? '').trim(); if (!s) return ''; if (/^(https?:\/\/|mailto:)/i.test(s)) return s; return /^[\w-]+(\.[\w-]+)+(\/\S*)?$/.test(s) ? 'https://' + s : ''; };

function buildApp(spec, computeFormulas) {
  const notes = [];
  const forms = [], formByName = new Map();
  for (const fs of spec.forms || []) {
    if (!fs.name || formByName.has(fs.name.toLowerCase())) continue;
    const form = { id: newId(), name: fs.name.trim(), fields: [], _spec: fs };
    forms.push(form); formByName.set(form.name.toLowerCase(), form);
  }
  const findForm = (n) => formByName.get(String(n || '').trim().toLowerCase());
  const renames = new Map(); // form id -> Map(original name -> link name)

  for (const form of forms) {
    const used = new Set(), rn = new Map(); renames.set(form.id, rn);
    for (const f of form._spec.fields || []) {
      let name = ident(f.name || f.label), n = 1;
      while (used.has(name)) name = ident(f.name || f.label) + '_' + (++n);
      used.add(name); rn.set(f.name, name); rn.set(f.label, name);
      const x = { id: newId(), type: FIELD_TYPES.includes(f.type) ? f.type : 'text', label: f.label || name, name, required: !!f.required };
      if (CHOICE.includes(x.type)) { x.options = [...new Set((f.options || []).map((o) => o.trim()).filter(Boolean))]; if (!x.options.length) { x.type = 'text'; delete x.options; } }
      if (x.type === 'lookup') { const t = findForm(f.lookupForm); if (t) x.lookupForm = t.id; else { x.type = 'text'; notes.push(`"${x.label}" looked up a missing form, so it became a text field`); } }
      if (x.type === 'formula') { x.formula = f.formula || ''; x.required = false; }
      if (x.type === 'rating') x.max = 5;
      // Keep a default only if it is valid for the field (local models write things like "N/A" for numbers).
      const d = String(f.default ?? '').trim();
      if (d && x.type !== 'lookup' && x.type !== 'formula' && !(NUMERIC.includes(x.type) && Number.isNaN(Number(d))) && !(x.options && x.type !== 'multiselect' && !x.options.includes(d))) x.default = d;
      form.fields.push(x);
    }
    // Formulas may use the model's names or labels ("Monthly fee"); point them at the final link names.
    // Longest first, and only whole words, so "Months" never matches inside "Months_paid".
    const keys = [...rn.keys()].filter((k) => k && k !== rn.get(k)).sort((a, b) => b.length - a.length);
    for (const x of form.fields.filter((y) => y.type === 'formula')) {
      for (const k of keys) x.formula = x.formula.replace(new RegExp(`(?<![A-Za-z0-9_])${k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![A-Za-z0-9_])`, 'g'), rn.get(k));
    }
    // AppForge formulas only do arithmetic on number fields. A formula that uses anything else (dates,
    // text, other forms' fields like "Plans.Fee") would always show #ERR, so it becomes a plain decimal field.
    const numeric = new Set(form.fields.filter((y) => NUMERIC.includes(y.type) || y.type === 'formula').map((y) => y.name));
    for (const x of form.fields.filter((y) => y.type === 'formula')) {
      const ids = (x.formula.match(/(?<![.\w])[A-Za-z_]\w*/g) || []).filter((t) => t !== 'Math');
      const bad = !x.formula.trim() || /[[\]{};=`'"]/.test(x.formula) || ids.some((t) => !numeric.has(t) || t === x.name);
      if (bad) { notes.push(`Formula "${x.label}" (${x.formula || 'empty'}) can't be calculated here, so it became a number field`); x.type = 'decimal'; delete x.formula; numeric.delete(x.name); }
    }
    if (!form.fields.length) form.fields.push({ id: newId(), type: 'text', label: 'Name', name: 'Name', required: true });
  }
  const field = (form, n) => form && form.fields.find((x) => x.name === renames.get(form.id)?.get(n) || x.name === n || same(x.label, n));

  const reports = [];
  for (const r of spec.reports || []) {
    const form = findForm(r.form); if (!form) continue;
    const rep = { id: newId(), name: r.name || 'All ' + form.name, formId: form.id, type: r.type };
    if (r.type !== 'table') {
      const g = field(form, r.groupBy);
      if (g && (g.options || (r.type === 'chart' && g.type === 'lookup'))) rep.groupBy = g.name; else rep.type = 'table'; // kanban needs fixed choices
      rep.agg = r.agg; const af = field(form, r.aggField);
      if (r.agg !== 'count' && af && (NUMERIC.includes(af.type) || af.type === 'formula')) rep.aggField = af.name; else rep.agg = 'count';
    }
    reports.push(rep);
  }
  for (const form of forms) if (!reports.some((r) => r.formId === form.id && r.type === 'table')) reports.unshift({ id: newId(), name: 'All ' + form.name, formId: form.id, type: 'table' });

  const widgets = [];
  for (const d of spec.dashboard || []) {
    if (d.type === 'report') { const r = reports.find((x) => same(x.name, d.report)); if (r) widgets.push({ type: 'report', reportId: r.id }); continue; }
    const form = findForm(d.form); if (!form) continue;
    const af = field(form, d.aggField), num = af && (NUMERIC.includes(af.type) || af.type === 'formula');
    widgets.push(d.agg !== 'count' && num ? { type: 'kpi', label: d.label || form.name, formId: form.id, agg: d.agg, aggField: af.name } : { type: 'kpi', label: d.label || form.name, formId: form.id, agg: 'count' });
  }
  const pages = widgets.length ? [{ id: newId(), name: 'Dashboard', widgets }] : [];

  // Sample records: plain values first, then lookups by the referenced record's first field.
  const records = Object.fromEntries(forms.map((f) => [f.id, []])), pending = [];
  for (const s of spec.sampleRecords || []) {
    const form = findForm(s.form); if (!form) continue;
    const data = {}, rec = { id: newId(), createdAt: Date.now(), data };
    for (const { field: fn, value } of s.values || []) {
      const f = field(form, fn); if (!f || f.type === 'formula') continue;
      if (f.type === 'lookup') { pending.push([rec, f, value]); continue; }
      data[f.name] = NUMERIC.includes(f.type) ? (value === '' || Number.isNaN(Number(value)) ? '' : Number(value))
        : f.type === 'checkbox' ? /^(true|yes|1)$/i.test(value)
        : f.type === 'multiselect' ? value.split(/[;,]/).map((v) => v.trim()).filter((v) => f.options.includes(v))
        : f.type === 'url' ? webAddress(value)
        : f.type === 'email' ? (/^\S+@\S+\.\S+$/.test(String(value).trim()) ? String(value).trim() : '')
        : value;
    }
    for (const f of form.fields) if (f.default && data[f.name] == null && f.type !== 'lookup') data[f.name] = NUMERIC.includes(f.type) ? Number(f.default) : f.default;
    rec._form = form; records[form.id].push(rec);
  }
  for (const [rec, f, value] of pending) {
    const title = forms.find((x) => x.id === f.lookupForm)?.fields.find((x) => x.type !== 'lookup')?.name;
    const hit = (records[f.lookupForm] || []).find((r) => same(r.data[title], value));
    if (hit) rec.data[f.name] = hit.id;
  }
  // The server refuses a record without its mandatory values, which would stop the whole app from saving – so a
  // sample record the model left incomplete is skipped (with a note) instead.
  const incomplete = new Set();
  for (const [fid, list] of Object.entries(records)) records[fid] = list.filter((r) => {
    const miss = r._form.fields.find((f) => f.required && f.type !== 'formula' && (r.data[f.name] == null || r.data[f.name] === '' || (Array.isArray(r.data[f.name]) && !r.data[f.name].length)));
    if (miss) incomplete.add(`${r._form.name} (no ${miss.label})`);
    return !miss;
  });
  if (incomplete.size) notes.push(`Skipped sample records with a missing mandatory value: ${[...incomplete].join(', ')}`);
  for (const list of Object.values(records)) for (const r of list) { computeFormulas(r._form, r.data); delete r._form; }
  for (const f of forms) delete f._spec;

  // Workflows come last so lookup values ("Priority = High") can be turned into record ids, which is what
  // lookup fields store. A lookup value that matches no sample record can't work, so it's dropped with a note.
  const lookupId = (f, value) => {
    const title = forms.find((x) => x.id === f.lookupForm)?.fields.find((x) => x.type !== 'lookup')?.name;
    return (records[f.lookupForm] || []).find((r) => same(r.data[title], value))?.id;
  };
  const workflows = [];
  for (const w of spec.workflows || []) {
    const form = findForm(w.form); if (!form) continue;
    const name = w.name || 'Workflow';
    let cf = w.condField && field(form, w.condField), condValue = w.condValue;
    if (cf && cf.type === 'lookup' && !['empty', 'not empty'].includes(w.condOp)) {
      const id = lookupId(cf, w.condValue);
      if (id && ['=', '!='].includes(w.condOp)) condValue = id;
      else { notes.push(`Workflow "${name}" was left out: its condition compares the lookup "${cf.label}" with "${w.condValue}", which matches no record`); continue; }
    }
    const actions = (w.actions || []).map((a) => {
      if (a.type === 'alert') return a.message ? { type: 'alert', message: a.message } : null;
      const f = field(form, a.field);
      if (!f || f.type === 'formula') return null;
      if (f.type === 'lookup') {
        const id = lookupId(f, a.value);
        if (!id) { notes.push(`Workflow "${name}": dropped "set ${f.label} = ${a.value}" because no ${f.label} record has that name`); return null; }
        return { type: 'set', field: f.name, value: id };
      }
      // The value is stored as-is, so it has to be valid for the field (not an expression like "[Plans.Fee] * 0.1").
      const v = String(a.value ?? '').trim();
      const ok = NUMERIC.includes(f.type) ? v !== '' && !Number.isNaN(Number(v))
        : f.type === 'checkbox' ? /^(true|false)$/i.test(v)
        : f.options && f.type !== 'multiselect' ? f.options.includes(v)
        : true;
      if (!ok) { notes.push(`Workflow "${name}": dropped "set ${f.label} = ${v}" because that isn't a valid ${TYPE_WORD[f.type] || f.type} value`); return null; }
      return { type: 'set', field: f.name, value: f.type === 'checkbox' ? v.toLowerCase() : v };
    }).filter(Boolean);
    if (actions.length) workflows.push({ id: newId(), name, formId: form.id, event: w.event, cond: cf ? { field: cf.name, op: w.condOp, value: condValue } : null, actions });
  }

  const thin = forms.filter((f) => records[f.id].length < 2).map((f) => `${f.name} (${records[f.id].length})`);
  if (thin.length) notes.push(`Few sample records in ${thin.join(', ')} – add your own after creating the app`);
  return { app: { name: spec.name || 'New app', forms, reports, workflows, pages, approvals: [], portal: null, records }, notes };
}

// Models the user can pick in the dialog: what Ollama has installed (chat models only), smallest first.
async function listModels() {
  if (PROVIDER === 'anthropic') return { provider: PROVIDER, default: CLAUDE_MODEL, models: [{ name: CLAUDE_MODEL }] };
  try {
    const t = await fetch(`${OLLAMA_HOST}/api/tags`, { signal: AbortSignal.timeout(5000) }).then((r) => r.json());
    const models = (t.models || []).filter((m) => !/embed/i.test(m.name) && !/bert/i.test(m.details?.family || ''))
      .map((m) => ({ name: m.name, sizeGB: Math.round(m.size / 1e8) / 10, params: m.details?.parameter_size || '' }))
      .sort((a, b) => a.sizeGB - b.sizeGB);
    return { provider: PROVIDER, default: pickDefault(models), models, running: true };
  } catch { return { provider: PROVIDER, default: OLLAMA_MODEL, models: [], running: false }; }
}

module.exports = { generateSpec, buildApp, listModels, GeneratorError, MODEL, PROVIDER, stats: () => lastStats, restoreDropped };
