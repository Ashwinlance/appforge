// Accessibility audit of every page (the crawler's fixture, as admin): nested interactive elements, controls without
// an accessible name, images without alt text, and whether every control can be reached with the Tab key.
//   node tests/qa/a11y.js [--out file.json]
const fs = require('node:fs');
const { startServer } = require('../helpers');
const { launch, sleep } = require('../browser');
const { fixture, mocks } = require('./crawl');

const CHECK = `(()=>{const vis=e=>e.offsetParent!==null||e.getClientRects().length>0;
 const name=e=>{if(e.getAttribute('aria-label')||e.getAttribute('aria-labelledby')||e.title)return true;
  if(['BUTTON','A','SUMMARY'].includes(e.tagName)&&(e.innerText||'').trim())return true;
  if(e.tagName==='INPUT'&&['button','submit','reset'].includes(e.type)&&e.value)return true;
  if(e.id&&document.querySelector('label[for="'+CSS.escape(e.id)+'"]'))return true;
  if(e.closest('label')&&e.closest('label').innerText.trim())return true;return false};
 const ctrls=[...document.querySelectorAll('button,a[href],a[onclick],input:not([type=hidden]),select,textarea,[role=button],[contenteditable=true]')].filter(vis);
 const nested=ctrls.filter(e=>e.parentElement&&e.parentElement.closest('button,a[href],a[onclick]')&&!e.closest('[contenteditable=true]')).map(e=>e.outerHTML.slice(0,120));
 const unnamed=ctrls.filter(e=>!name(e)).map(e=>e.outerHTML.slice(0,160));
 const noTab=ctrls.filter(e=>e.tabIndex<0&&!e.disabled).map(e=>e.outerHTML.slice(0,120));
 const imgs=[...document.querySelectorAll('img')].filter(vis).filter(i=>!i.hasAttribute('alt')).map(i=>i.outerHTML.slice(0,120));
 return {controls:ctrls.length,nested,unnamed,noTab,imgs}})()`;

module.exports = { CHECK };
if (require.main === module) (async () => {
  await new Promise((r) => mocks.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${mocks.address().port}`;
  const srv = await startServer({ OLLAMA_HOST: base, STRIPE_SECRET_KEY: 'sk_test_qa', STRIPE_WEBHOOK_SECRET: 'whsec_qa', STRIPE_API_BASE: base, ALLOW_PRIVATE_WEBHOOKS: 'true' });
  const S = await fixture(srv);
  const B = await launch(), P = B.page; await P.viewport(1366, 1000, false);
  await P.goto(srv.base + '/');
  await P.eval(`localStorage.setItem('appforge.lang','en');fetch('/api/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email:'admin@t.local',password:${JSON.stringify(S.P.admin)}})})`);
  await P.goto(srv.base + '/'); await P.waitFor('typeof ME!=="undefined"&&!!ME');
  const pages = [{ label: 'Sign-in page', js: null }];
  const side = async () => P.eval(`[...document.querySelectorAll('#side a[onclick]')].map(a=>({label:a.textContent.trim(),js:a.getAttribute('onclick')}))`);
  pages.push(...(await side()).filter((p) => /go\(/.test(p.js)));
  await P.eval(`openApp(${JSON.stringify(S.appId)})`); await sleep(300);
  pages.push({ label: 'App home', js: `openApp(${JSON.stringify(S.appId)})` }, ...(await side()).filter((p) => /go\(\{sec:/.test(p.js)).map((p) => ({ ...p, js: `openApp(${JSON.stringify(S.appId)});${p.js}` })));
  const out = [];
  // the sign-in page (signed out), then every page, plus the record dialog and the portal
  for (const pg of pages) {
    if (!pg.js) await P.eval(`document.cookie='af_session=;max-age=0'`);
    else await P.eval(`closeModal();${pg.js}`);
    await sleep(500);
    out.push({ page: pg.label, ...(await P.eval(CHECK)) });
    if (!pg.js) { await P.eval(`fetch('/api/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email:'admin@t.local',password:${JSON.stringify(S.P.admin)}})})`); await P.goto(srv.base + '/'); await P.waitFor('typeof ME!=="undefined"&&!!ME'); }
  }
  await P.eval(`openApp(${JSON.stringify(S.appId)});recordModal(app().forms.find(f=>f.name==='Everything').id)`); await sleep(500);
  out.push({ page: 'Record dialog (all field types)', ...(await P.eval(CHECK)) });
  await P.goto(`${srv.base}/portal/${S.appId}`); await sleep(800);
  out.push({ page: 'Customer portal', ...(await P.eval(CHECK)) });
  const total = (k) => out.reduce((n, p) => n + p[k].length, 0);
  const summary = { pages: out.length, controls: out.reduce((n, p) => n + p.controls, 0), nested: total('nested'), unnamed: total('unnamed'), notTabbable: total('noTab'), imagesWithoutAlt: total('imgs') };
  console.log(JSON.stringify(summary));
  for (const p of out) for (const k of ['nested', 'unnamed', 'noTab', 'imgs']) for (const h of p[k]) console.log(`${k.padEnd(8)} ${p.page}: ${h}`);
  const o = process.argv.indexOf('--out'); if (o > 0) fs.writeFileSync(process.argv[o + 1], JSON.stringify({ summary, pages: out }, null, 1));
  await B.close(); await srv.stop(); mocks.close();
})().catch((e) => { console.error(e); process.exit(1); });
