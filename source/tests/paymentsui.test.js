// Feature #48 – Build → Payments and the record's "💳 Payment link" button in a real headless browser (mock Stripe).
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { startServer, seed, uid } = require('./helpers');
const { launch, findBrowser } = require('./browser');

const skip = findBrowser() ? false : 'no Chrome or Edge installed (set CHROME_PATH to run the UI tests)';
let mock, srv, S, B, P, n = 0, inv;
before(async () => {
  if (skip) return;
  mock = http.createServer((req, res) => { req.resume(); req.on('end', () => { res.setHeader('Content-Type', 'application/json'); const id = 'cs_test_' + ++n; res.end(JSON.stringify({ id, url: `https://checkout.stripe.com/c/pay/${id}` })); }); });
  await new Promise((r) => mock.listen(0, '127.0.0.1', r));
  srv = await startServer({ STRIPE_SECRET_KEY: 'sk_test_ui', STRIPE_WEBHOOK_SECRET: 'whsec_ui', STRIPE_API_BASE: `http://127.0.0.1:${mock.address().port}`, ALLOW_PRIVATE_WEBHOOKS: 'true' });
  S = await seed(srv);
  const def = (await S.admin('GET', `/api/apps/${S.appId}`)).body; delete def.records; delete def.large;
  inv = { id: uid(), name: 'Invoices', fields: [{ id: uid(), type: 'text', label: 'Number', name: 'Number' }, { id: uid(), type: 'currency', label: 'Amount', name: 'Amount' },
    { id: uid(), type: 'dropdown', label: 'Payment', name: 'Payment', options: ['Unpaid', 'Awaiting payment', 'Paid'] }, { id: uid(), type: 'url', label: 'Pay link', name: 'Pay_link' }] };
  def.forms.push(inv);
  await S.admin('POST', `/api/apps/${S.appId}/sync`, { definition: def, upserts: [{ id: 'inv1', formId: inv.id, createdAt: Date.now(), data: { Number: 'INV-9', Amount: 750 } }] });
  B = await launch(); P = B.page; await P.viewport(1280, 1000, false);
  await P.goto(srv.base + '/');
  await P.eval(`localStorage.setItem('appforge.lang','en');fetch('/api/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email:'admin@t.local',password:${JSON.stringify(S.P.admin)}})})`);
  await P.goto(srv.base + '/'); await P.waitFor('typeof ME!=="undefined"&&!!ME&&S.apps.length>0');
  await P.eval(`window.confirm=()=>true;openApp(${JSON.stringify(S.appId)})`);
});
after(async () => { await B?.close(); await srv?.stop(); mock?.close(); });
const main = () => P.eval(`document.querySelector('main').innerText`);
const pick = (label, value) => P.eval(`(()=>{const s=document.querySelector('main select[aria-label="${label}"]');s.value=${JSON.stringify(value)};s.dispatchEvent(new Event('change'))})()`);

test('#48 UI: Build → Payments shows the providers and sets up a payment for a form', { skip }, async () => {
  await P.eval(`go({sec:'payments',id:null})`);
  await P.waitFor(`/Stripe test mode[\\s\\S]*Razorpay not set up \\(RAZORPAY_KEY_ID/.test(document.querySelector('main').innerText)`);
  assert.match(await main(), /\/api\/payments\/webhook\/stripe/);
  await P.eval(`pyAdd()`);
  await P.waitFor(`!!document.querySelector('main select[aria-label=Form]')`);
  await pick('Form', inv.id);
  await P.waitFor(`[...document.querySelector('main select[aria-label="Amount field"]').options].some(o=>o.textContent==='Amount')`);
  await pick('Amount field', 'Amount'); await pick('Status field', 'Payment'); await pick('Link field', 'Pay_link');
  await P.eval(`(()=>{const i=document.querySelector('main input[aria-label=Description]');i.value='Invoice {{Number}}';i.dispatchEvent(new Event('change'))})()`);
  await P.eval('save()'); await P.eval('chain');
  const def = (await S.admin('GET', `/api/apps/${S.appId}`)).body;
  assert.deepEqual(def.payments.map((p) => [p.formId, p.provider, p.amountField, p.statusField, p.linkField, p.description]), [[inv.id, 'stripe', 'Amount', 'Payment', 'Pay_link', 'Invoice {{Number}}']]);
});

test('#48 UI: a record’s 💳 Payment link button makes a link to send, and the record shows it', { skip }, async () => {
  await P.eval(`recordModal(${JSON.stringify(inv.id)},'inv1')`);
  await P.waitFor(`[...document.querySelectorAll('#modal button')].some(b=>/Payment link/.test(b.textContent))`);
  await P.eval(`[...document.querySelectorAll('#modal button')].find(b=>/Payment link/.test(b.textContent)).click()`);
  await P.waitFor(`[...document.querySelectorAll('#modal button')].some(b=>b.textContent==='Payment')`);
  await P.eval(`[...document.querySelectorAll('#modal button')].find(b=>b.textContent==='Payment').click()`);
  await P.waitFor(`document.getElementById('pyUrl')?.value.startsWith('https://checkout.stripe.com/')`);
  assert.match(await P.eval(`document.getElementById('modal').innerText`), /Send this link to the payer \(₹750\.00\)/);
  await P.waitFor(`(app().records[${JSON.stringify(inv.id)}]||[]).find(r=>r.id==='inv1')?.data.Payment==='Awaiting payment'`, 10000);
  // the recent payments list
  await P.eval(`closeModal();go({sec:'home',id:null});go({sec:'payments',id:null})`);
  await P.waitFor(`/Invoices[\\s\\S]*₹750\\.00[\\s\\S]*stripe[\\s\\S]*pending/.test(document.querySelector('main').innerText)`);
  assert.deepEqual(P.errors, []);
});
