/* AppForge for Android/iOS (#40) – the first screen of the native app. The app is a native shell around your own
   AppForge server: you enter its address once, the app checks it really is AppForge (GET /health), remembers it and
   opens it. Everything after that is the normal AppForge web app (sign-in, apps, records, files, camera uploads…).
   config.js (written by scripts/configure.js) may preset the address and says whether plain http:// is allowed
   (test builds only). */
(function () {
  const C = window.AF_CONFIG || {};
  const KEY = 'appforge.server';
  const view = document.getElementById('view');
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const get = () => { try { return localStorage.getItem(KEY) || ''; } catch { return ''; } };
  const set = (v) => { try { v ? localStorage.setItem(KEY, v) : localStorage.removeItem(KEY); } catch { /* private storage off: ask every time */ } };

  // A web address: https:// (http:// only in test builds), no path, query or credentials.
  function normalize(raw) {
    let s = String(raw || '').trim();
    if (!s) throw new Error('Enter your AppForge address.');
    if (!/^[a-z]+:\/\//i.test(s)) s = 'https://' + s;
    let u; try { u = new URL(s); } catch { throw new Error('That isn’t a web address.'); }
    if (u.protocol === 'http:' && !C.allowHttp) throw new Error('Use an https:// address – the connection must be encrypted.');
    if (!['https:', 'http:'].includes(u.protocol)) throw new Error('Use an https:// address.');
    if (u.username || u.password) throw new Error('Don’t put a user name or password in the address.');
    return u.origin;
  }
  // Native HTTP (CapacitorHttp) is used when available, so the check isn't blocked by the browser's cross-site rules.
  async function check(origin) {
    const http = window.Capacitor?.Plugins?.CapacitorHttp;
    let status, data;
    try {
      if (http) { const r = await http.get({ url: origin + '/health', connectTimeout: 8000, readTimeout: 8000 }); status = r.status; data = typeof r.data === 'string' ? JSON.parse(r.data) : r.data; }
      else { const r = await fetch(origin + '/health', { signal: AbortSignal.timeout(8000) }); status = r.status; data = await r.json(); }
    } catch { throw new Error('Couldn’t reach that address. Check it, and that this device is online.'); }
    if (!data || typeof data.status !== 'string' || !data.checks) throw new Error('That address answered, but it isn’t an AppForge server.');
    if (status >= 500 || data.status === 'down') throw new Error('The AppForge server is down right now. Try again later.');
  }
  function open(origin) { view.innerHTML = `<div class="card"><h1>Opening AppForge…</h1><p class="muted"><code>${esc(origin)}</code></p></div>`; location.replace(origin + '/'); }

  function form(msg, value) {
    view.innerHTML = `<form class="card" id="f" novalidate>
      <h1>Connect to your AppForge</h1>
      <p>Enter the address your organisation uses for AppForge, for example <b>apps.example.com</b>.</p>
      <label for="url">AppForge address</label>
      <input id="url" name="url" type="url" inputmode="url" autocomplete="url" autocapitalize="off" spellcheck="false" placeholder="https://apps.example.com" value="${esc(value || '')}" required>
      <p class="err" id="err" role="alert">${esc(msg || '')}</p>
      <button class="primary" type="submit" id="go">Connect</button>
    </form>
    <p class="muted" style="margin-top:14px">Your address is remembered on this device. You can change it from this screen whenever AppForge can’t be reached.</p>`;
    const f = document.getElementById('f'), btn = document.getElementById('go'), err = document.getElementById('err');
    f.addEventListener('submit', async (e) => {
      e.preventDefault(); err.textContent = '';
      let origin; try { origin = normalize(f.url.value); } catch (x) { err.textContent = x.message; return; }
      btn.disabled = true; btn.textContent = 'Checking…';
      try { await check(origin); set(origin); open(origin); }
      catch (x) { err.textContent = x.message; btn.disabled = false; btn.textContent = 'Connect'; }
    });
  }

  // ?change=1 (from the offline page) shows the form even when an address is saved.
  const saved = get(), change = new URLSearchParams(location.search).has('change');
  if (saved && !change) {
    view.innerHTML = `<div class="card"><h1>Opening AppForge…</h1><p class="muted"><code>${esc(saved)}</code></p><button class="link" type="button" id="chg">Use a different address</button></div>`;
    const t = setTimeout(() => location.replace(saved + '/'), 700);
    document.getElementById('chg').addEventListener('click', () => { clearTimeout(t); form('', saved); });
  } else if (C.defaultUrl && !change) {
    form('', C.defaultUrl);
  } else form('', saved || C.defaultUrl || '');
  window.__afTest = { normalize, check };   // used by the app's own tests
})();
