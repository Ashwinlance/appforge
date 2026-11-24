/* AppForge – Build → Languages & region (#47): the app's number locale, currency and date format, and translations of
   the app's own texts (app name, form names, field labels, choices, report and page names) for each language.
   Uses the main page's globals (app, esc, save, render, toast, fmtMoney, fmtNumber, fmtDate, I18N, EXT). */
(function () {
  const LOCALES = [['', 'Browser default'], ['en-IN', 'English (India)'], ['en-US', 'English (US)'], ['en-GB', 'English (UK)'], ['hi-IN', 'हिन्दी (भारत)'], ['ta-IN', 'தமிழ் (இந்தியா)'],
    ['es-ES', 'Español (España)'], ['es-MX', 'Español (México)'], ['fr-FR', 'Français (France)'], ['de-DE', 'Deutsch (Deutschland)'], ['ar-AE', 'العربية (الإمارات)'], ['ja-JP', '日本語'], ['zh-CN', '中文 (中国)']];
  const CURRENCIES = ['INR', 'USD', 'EUR', 'GBP', 'AED', 'SAR', 'SGD', 'AUD', 'CAD', 'JPY', 'CNY', 'CHF', 'ZAR', 'BRL', 'MXN'];
  let TAB = 'hi', FILTER = '';
  // Every text of the app a person sees, with where it's used.
  function texts(a) {
    const out = new Map(), add = (s, where) => { if (s && typeof s === 'string' && !out.has(s)) out.set(s, where); };
    add(a.name, 'App name');
    for (const f of a.forms) {
      add(f.name, 'Form');
      for (const x of f.fields) { add(x.label, `${f.name} · field`); for (const o of x.options || []) add(o, `${f.name} · ${x.label} · choice`); for (const s of x.subFields || []) add(s.label, `${f.name} · ${x.label} · column`); }
    }
    for (const r of a.reports || []) add(r.name, 'Report');
    for (const p of a.pages || []) { add(p.name, 'Page'); for (const w of p.widgets || []) add(w.label, `${p.name} · widget`); }
    if (a.portal?.title) add(a.portal.title, 'Portal title');
    return [...out];
  }
  function render_(a) {
    const r = { locale: '', currency: 'INR', dateFormat: 'iso', ...(a.region || {}) };
    const sample = { region: r };
    const langs = Object.entries(I18N.LANGS).filter(([k]) => k !== 'en');
    const tr = (a.translations ||= {})[TAB] || {};
    const all = texts(a), list = all.filter(([s, w]) => !FILTER || (s + ' ' + w + ' ' + (tr[s] || '')).toLowerCase().includes(FILTER.toLowerCase()));
    const done = all.filter(([s]) => tr[s]).length;
    return `<div class="top"><h1>Languages &amp; region</h1></div>
      <div class="card" style="margin-bottom:14px"><b>Region</b> <span class="muted">– how this app shows money, numbers and dates</span>
        <div class="row" style="margin-top:10px;gap:14px">
          <label class="row" style="gap:6px"><span class="muted">Number format</span><select style="width:auto" onchange="lgRegion('locale',this.value)">${LOCALES.map(([k, l]) => `<option value="${k}" ${k === r.locale ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select></label>
          <label class="row" style="gap:6px"><span class="muted">Currency</span><select style="width:auto" onchange="lgRegion('currency',this.value)">${CURRENCIES.map((c) => `<option ${c === r.currency ? 'selected' : ''}>${c}</option>`).join('')}</select></label>
          <label class="row" style="gap:6px"><span class="muted">Dates</span><select style="width:auto" onchange="lgRegion('dateFormat',this.value)">${Object.entries(I18N.DATE_FORMATS).map(([k, l]) => `<option value="${k}" ${k === r.dateFormat ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select></label></div>
        <p class="muted" id="lgPreview" style="margin:10px 0 0">Example: ${esc(fmtMoney(1234567.5, sample))} · ${esc(fmtNumber(1234567.891, sample))} · ${esc(fmtDate('2026-11-20', sample))}</p></div>
      <div class="card"><b>Translations</b> <span class="muted">– what people who choose another language see. Stored values (e.g. a chosen dropdown option) don’t change.</span>
        <div class="row" style="margin:10px 0">${langs.map(([k, l]) => `<button class="${k === TAB ? 'primary' : ''}" onclick="lgTab('${k}')">${esc(l)} <span class="muted">${Object.keys(a.translations[k] || {}).filter((s) => all.some(([x]) => x === s)).length}/${all.length}</span></button>`).join('')}
          <input style="max-width:220px;margin-left:auto" aria-label="Find a text" placeholder="Find a text…" value="${esc(FILTER)}" oninput="lgFilter(this)"></div>
        <div class="muted" style="margin-bottom:6px">${done} of ${all.length} translated into ${esc(I18N.LANGS[TAB])}</div>
        <div class="tablewrap"><table><thead><tr><th style="cursor:default">Text</th><th style="cursor:default">Used for</th><th style="cursor:default">${esc(I18N.LANGS[TAB])}</th></tr></thead><tbody>
        ${list.map(([s, w]) => `<tr><td>${esc(s)}</td><td class="muted" style="font-size:12px">${esc(w)}</td><td><input value="${esc(tr[s] || '')}" aria-label="${esc(I18N.LANGS[TAB])}: ${esc(s)}" data-src="${esc(s)}" onchange="lgSet(this)"></td></tr>`).join('') || '<tr><td colspan="3" class="muted">Nothing to translate.</td></tr>'}</tbody></table></div></div>`;
  }
  window.lgRegion = (k, v) => { const a = app(); a.region = { locale: '', currency: 'INR', dateFormat: 'iso', ...(a.region || {}), [k]: v }; save(); render(); };
  window.lgTab = (k) => { TAB = k; render(); };
  let ft = null;
  window.lgFilter = (inp) => { FILTER = inp.value; clearTimeout(ft); ft = setTimeout(() => { render(); const s = document.querySelector('main input[placeholder="Find a text…"]'); if (s) { s.focus(); s.setSelectionRange(99, 99); } }, 250); };
  window.lgSet = (inp) => {
    const a = app(), m = ((a.translations ||= {})[TAB] ||= {}), src = inp.dataset.src, v = inp.value.trim();
    if (v) m[src] = v; else delete m[src];
    save(); toast('Saved');
  };
  EXT.appPages.languages = render_;
  EXT.appLinks.push({ sec: 'languages', label: 'Languages & region' });
})();
