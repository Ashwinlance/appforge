// Feature #39 – MCP access, tested with the official MCP client SDK (as Claude Desktop/Code or an agent would connect).
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
const { StreamableHTTPClientTransport } = require('@modelcontextprotocol/sdk/client/streamableHttp.js');
const { startServer, seed, uid } = require('./helpers');

let srv, S, key, mcp, role;
async function connect(k) {
  const c = new Client({ name: 'appforge-test', version: '1.0.0' });
  await c.connect(new StreamableHTTPClientTransport(new URL(srv.base + '/api/mcp'), { requestInit: { headers: { Authorization: 'Bearer ' + k } } }));
  return c;
}
const call = async (name, args, c = mcp) => (await c.callTool({ name, arguments: args })).structuredContent;
const callRaw = (name, args, c = mcp) => c.callTool({ name, arguments: args });
before(async () => {
  srv = await startServer(); S = await seed(srv);
  // a workflow, so we can see it runs for MCP writes; a role for the user that hides Price
  const def = (await S.admin('GET', `/api/apps/${S.appId}`)).body; delete def.records; delete def.large;
  def.workflows = [{ id: uid(), name: 'Big order', formId: S.ord.id, event: 'create', cond: { field: 'Qty', op: '>', value: '5' }, actions: [{ type: 'alert', message: 'Big order!' }] }];
  role = uid();
  def.permissions = { roles: [{ id: role, name: 'Clerk', forms: { [S.ord.id]: { view: 'all', create: true, edit: 'all', delete: 'own', hidden: ['Price'] }, [S.cust.id]: { view: 'all', create: false, edit: 'none', delete: 'none' } } }] };
  assert.equal((await S.admin('POST', `/api/apps/${S.appId}/sync`, { definition: def })).status, 200);
  await S.admin('PUT', `/api/apps/${S.appId}/members/${S.userU.id}`, { roleId: role });
  await S.admin('POST', `/api/apps/${S.appId}/forms/Orders/records`, { data: { Customer: S.asha.id, Qty: 2, Price: 100, Due: '2026-03-10' } });
  key = (await S.user('POST', '/api/me/apikey')).body.apiKey;
  mcp = await connect(key);
});
after(async () => { await mcp?.close(); await srv.stop(); });

test('#39 an MCP client connects, sees AppForge and its tools', async () => {
  assert.equal(mcp.getServerVersion().name, 'AppForge');
  assert.match(mcp.getInstructions(), /connected to AppForge as Uma/);
  const tools = (await mcp.listTools()).tools;
  assert.deepEqual(tools.map((t) => t.name), ['list_apps', 'describe_form', 'search_records', 'summarize_records', 'get_record', 'create_record', 'update_record', 'delete_record']);
  assert.equal(tools.find((t) => t.name === 'delete_record').annotations.destructiveHint, true);
  assert.equal(tools.find((t) => t.name === 'search_records').annotations.readOnlyHint, true);
});

test('#39 list_apps and describe_form – with the person’s permissions (hidden fields not described)', async () => {
  const apps = (await call('list_apps', {})).apps;
  assert.equal(apps.length, 1); assert.equal(apps[0].name, 'Shop');
  assert.deepEqual(apps[0].forms.map((f) => [f.name, f.records]), [['Customers', 1], ['Orders', 1]]);
  const d = await call('describe_form', { app: 'shop', form: 'orders' });
  assert.ok(!d.fields.some((x) => x.name === 'Price'), 'hidden field not described');
  assert.equal(d.fields.find((x) => x.name === 'Customer').links_to, 'Customers');
  assert.deepEqual(d.fields.find((x) => x.name === 'Status').choices, ['New', 'Packed', 'Shipped']);
  assert.deepEqual(d.can, { view: 'all', create: true, edit: 'all', delete: 'own' });
});

let created;
test('#39 create_record: lookups by name, validation, workflows run, history records who did it', async () => {
  const r = await call('create_record', { app: 'Shop', form: 'Orders', data: { Customer: 'Asha', Qty: 9, Price: 999, Due: '2026-05-01' } });
  created = r.created;
  assert.equal(r.data.Customer, S.asha.id); assert.equal(r.data.Price, undefined, 'hidden field neither set nor shown');
  assert.deepEqual(r.messages, ['Big order!'], 'the workflow ran');
  const stored = (await S.admin('GET', `/api/apps/${S.appId}/forms/Orders/records/${created}`)).body;
  assert.equal(stored.data.Price, undefined, 'a hidden field cannot be set through MCP');
  assert.equal(stored.data.Status, 'New', 'defaults applied');
  const h = (await S.admin('GET', `/api/apps/${S.appId}/records/${created}/history`)).body;
  assert.equal(h[0].by, 'Uma');
  const bad = await callRaw('create_record', { app: 'Shop', form: 'Orders', data: { Qty: 'many' } });
  assert.equal(bad.isError, true); assert.match(bad.content[0].text, /Qty must be a number/);
  const noCust = await callRaw('create_record', { app: 'Shop', form: 'Orders', data: { Qty: 1, Customer: 'Nobody' } });
  assert.equal(noCust.isError, true); assert.match(noCust.content[0].text, /No Customers record "Nobody"/);
  const notAllowed = await callRaw('create_record', { app: 'Shop', form: 'Customers', data: { Name: 'X' } });
  assert.equal(notAllowed.isError, true); assert.match(notAllowed.content[0].text, /can't add Customers/);
  assert.equal((await S.admin('GET', '/api/admin/audit?action=mcp.create_record')).body.entries.length, 1);
});

test('#39 search_records and summarize_records', async () => {
  let r = await call('search_records', { app: 'Shop', form: 'Orders', filters: [{ field: 'Qty', op: '>', value: 5 }] });
  assert.equal(r.total, 1); assert.equal(r.records[0].id, created);
  assert.deepEqual(r.records[0].data.Customer, { id: S.asha.id, title: 'Asha' }, 'lookups come with their title');
  r = await call('search_records', { app: 'Shop', form: 'Orders', filters: [{ field: 'Due', op: 'before', value: '2026-04-01' }] });
  assert.equal(r.total, 1);
  r = await call('search_records', { app: 'Shop', form: 'Orders', search: 'asha', sort_field: 'Qty', sort_desc: true });
  assert.deepEqual(r.records.map((x) => x.data.Qty), [9, 2]);
  const hidden = await callRaw('search_records', { app: 'Shop', form: 'Orders', filters: [{ field: 'Price', op: '>', value: 1 }] });
  assert.equal(hidden.isError, true, 'no filtering on hidden fields');
  let s = await call('summarize_records', { app: 'Shop', form: 'Orders', agg: 'sum', field: 'Qty' });
  assert.deepEqual(s, { records: 2, sum: 11 });
  s = await call('summarize_records', { app: 'Shop', form: 'Orders', group_by: 'Customer' });
  assert.deepEqual(s.groups, [{ Customer: 'Asha', records: 2 }]);
  s = await call('summarize_records', { app: 'Shop', form: 'Orders', group_by: 'Due', date_unit: 'month', agg: 'sum', field: 'Qty' });
  assert.deepEqual(s.groups.map((g) => [g.Due, g.sum]).sort(), [['2026-03', 2], ['2026-05', 9]]);
});

test('#39 get, update and delete follow the record rules', async () => {
  const u = await call('update_record', { app: 'Shop', form: 'Orders', id: created, data: { Status: 'Packed' } });
  assert.equal(u.data.Status, 'Packed'); assert.equal(u.data.Qty, 9, 'other fields kept');
  assert.equal((await call('get_record', { app: 'Shop', form: 'Orders', id: created })).record.data.Status, 'Packed');
  const adminRec = (await call('search_records', { app: 'Shop', form: 'Orders', filters: [{ field: 'Qty', op: '=', value: 2 }] })).records[0].id;
  const del = await callRaw('delete_record', { app: 'Shop', form: 'Orders', id: adminRec });
  assert.equal(del.isError, true, 'delete own only'); assert.match(del.content[0].text, /can't delete/);
  assert.deepEqual(await call('delete_record', { app: 'Shop', form: 'Orders', id: created }), { deleted: created });
  assert.equal((await callRaw('get_record', { app: 'Shop', form: 'Orders', id: created })).isError, true);
  const unknownApp = await callRaw('list_apps', {}); assert.equal(unknownApp.isError, undefined);
  const noApp = await callRaw('describe_form', { app: 'Nope', form: 'X' });
  assert.equal(noApp.isError, true); assert.match(noApp.content[0].text, /No app "Nope"/);
});

test('#39 authentication, other sites and protocol details', async () => {
  const post = (body, headers = {}) => fetch(srv.base + '/api/mcp', { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', ...headers }, body: JSON.stringify(body) });
  const init = { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'x', version: '1' } } };
  let r = await post(init); assert.equal(r.status, 401); assert.match(r.headers.get('www-authenticate'), /Bearer/);
  r = await post(init, { Authorization: 'Bearer wrong' }); assert.equal(r.status, 401);
  r = await post(init, { Authorization: 'Bearer ' + key, Origin: 'https://evil.example' }); assert.equal(r.status, 403, 'browser pages from other sites are refused');
  r = await post(init, { Authorization: 'Bearer ' + key }); assert.equal((await r.json()).result.protocolVersion, '2025-06-18');
  r = await post({ jsonrpc: '2.0', method: 'notifications/initialized' }, { Authorization: 'Bearer ' + key }); assert.equal(r.status, 202);
  r = await post({ jsonrpc: '2.0', id: 2, method: 'nope' }, { Authorization: 'Bearer ' + key }); assert.equal((await r.json()).error.code, -32601);
  r = await post({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'format_disk', arguments: {} } }, { Authorization: 'Bearer ' + key }); assert.equal((await r.json()).error.code, -32602);
  r = await fetch(srv.base + '/api/mcp', { headers: { Authorization: 'Bearer ' + key } }); assert.equal(r.status, 405);
  // a revoked key stops working
  await S.user('DELETE', '/api/me/apikey');
  await assert.rejects(connect(key));
});
