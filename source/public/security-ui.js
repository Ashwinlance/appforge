/* AppForge – sign-in security in the browser (#37): the two-factor step at sign-in, passkey sign-in, single sign-on,
   and the Security card on My account (authenticator app, recovery codes, passkeys). The server checks everything
   (lib/auth2.js). Uses the main page's globals (API, ME, V, call, esc, toast, render, load, modal, closeModal, t). */
(function () {
  if (!API) return;
  const passkeysOk = () => !!(window.PublicKeyCredential && navigator.credentials && window.isSecureContext);
  // ---------- base64url <-> bytes for WebAuthn ----------
  const toBuf = (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (s.length % 4)) % 4)), (c) => c.charCodeAt(0)).buffer;
  const toB64 = (b) => btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const creationOptions = (o) => (PublicKeyCredential.parseCreationOptionsFromJSON ? PublicKeyCredential.parseCreationOptionsFromJSON(o)
    : { ...o, challenge: toBuf(o.challenge), user: { ...o.user, id: toBuf(o.user.id) }, excludeCredentials: (o.excludeCredentials || []).map((c) => ({ ...c, id: toBuf(c.id) })) });
  const requestOptions = (o) => (PublicKeyCredential.parseRequestOptionsFromJSON ? PublicKeyCredential.parseRequestOptionsFromJSON(o)
    : { ...o, challenge: toBuf(o.challenge), allowCredentials: (o.allowCredentials || []).map((c) => ({ ...c, id: toBuf(c.id) })) });
  function credJSON(c) {
    if (c.toJSON) try { return c.toJSON(); } catch {}
    const r = c.response, out = { id: c.id, rawId: toB64(c.rawId), type: c.type, clientExtensionResults: c.getClientExtensionResults?.() || {}, authenticatorAttachment: c.authenticatorAttachment || undefined, response: { clientDataJSON: toB64(r.clientDataJSON) } };
    if (r.attestationObject) Object.assign(out.response, { attestationObject: toB64(r.attestationObject), transports: r.getTransports?.() || [] });
    if (r.authenticatorData) Object.assign(out.response, { authenticatorData: toB64(r.authenticatorData), signature: toB64(r.signature), userHandle: r.userHandle ? toB64(r.userHandle) : undefined });
    return out;
  }

  // ---------- sign-in screen ----------
  window.render2fa = (ticket, err) => {
    document.getElementById('side').innerHTML = '';
    document.getElementById('main').innerHTML = `<div class="card" style="max-width:380px;margin:8vh auto"><div class="brand" style="margin-bottom:6px"><i></i>AppForge</div>
      <h3 style="margin:8px 0">${t('Two-step sign-in')}</h3><p class="muted">${t('Enter the 6-digit code from your authenticator app, or one of your recovery codes.')}</p>
      <form onsubmit="send2fa(event,'${ticket}')"><label class="f"><span>${t('Code')}</span><input name="code" required autocomplete="one-time-code" inputmode="numeric" maxlength="11" autofocus></label>
      <button class="primary" style="width:100%">${t('Sign in')}</button><p class="req" id="authErr">${esc(err || '')}</p></form>
      <p class="muted"><a href="#" onclick="renderAuth(false);return false">${t('Back')}</a></p></div>`;
    document.querySelector('main input[name=code]')?.focus();
  };
  window.send2fa = async (e, ticket) => {
    e.preventDefault();
    try { ME = await call('POST', 'api/login/2fa', { ticket, code: new FormData(e.target).get('code') }); V = { appId: null, sec: 'home', id: null, sel: null, sort: null, q: '' }; await load(); }
    catch (err) { if (/expired/.test(err.message)) return renderAuth(false); document.getElementById('authErr').textContent = err.message; }
  };
  // Other ways to sign in (filled in under the password form)
  window.altLogins = async () => {
    const box = document.getElementById('altLogin'); if (!box) return;
    let sso = { enabled: false }; try { sso = await (await fetch('/api/sso/info')).json(); } catch {}
    const err = new URLSearchParams(location.search).get('sso_error');
    if (err) { history.replaceState(null, '', '/'); document.getElementById('authErr').textContent = err; }
    box.innerHTML = `${passkeysOk() ? `<button type="button" style="width:100%;margin-top:8px" onclick="passkeyLogin()">🔑 ${t('Sign in with a passkey')}</button>` : ''}
      ${sso.enabled ? `<a class="btnlink" href="/api/sso/start" style="display:block;text-align:center;margin-top:8px;padding:7px 12px;border:1px solid var(--line);border-radius:6px;color:var(--ink);text-decoration:none">${t('Sign in with {name}', { name: esc(sso.name) })}</a>` : ''}`;
  };
  window.passkeyLogin = async () => {
    const err = document.getElementById('authErr');
    try {
      const { id, options } = await call('POST', 'api/passkeys/login/options', {});
      const cred = await navigator.credentials.get({ publicKey: requestOptions(options) });
      ME = await call('POST', 'api/passkeys/login', { id, response: credJSON(cred) });
      V = { appId: null, sec: 'home', id: null, sel: null, sort: null, q: '' }; await load();
    } catch (e) { if (err) err.textContent = e.name === 'NotAllowedError' ? t('The passkey sign-in was cancelled.') : e.message; }
  };

  // ---------- My account → Security ----------
  let SEC = null;
  async function loadSec() { try { SEC = await call('GET', 'api/me/security'); } catch (e) { SEC = { error: e.message }; } if (V.sec === 'account') render(); }
  window.securityCard = () => {
    if (!ME || ME.role === 'portal') return '';
    if (!SEC) { loadSec(); return `<div class="card"><b>${t('Sign-in security')}</b><p class="muted">${t('Loading…')}</p></div>`; }
    if (SEC.error) return `<div class="card req">${esc(SEC.error)}</div>`;
    return `<div class="card"><b>${t('Sign-in security')}</b>
      <div style="margin-top:8px"><b style="font-weight:600">${t('Two-step sign-in')}</b> – ${SEC.twoFactor ? `<span style="color:var(--ok)">${t('on')}</span>` : `<span class="muted">${t('off')}</span>`}
        <p class="muted" style="margin:4px 0">${t('After your password, a code from an authenticator app (Google Authenticator, Microsoft Authenticator, 1Password…).')}</p>
        ${SEC.twoFactor ? `<span class="muted">${t('{n} recovery codes left', { n: SEC.recoveryLeft })}</span><div class="row" style="margin-top:6px"><button class="sm" onclick="secRecovery()">${t('New recovery codes')}</button><button class="sm danger" onclick="secOff()">${t('Turn off')}</button></div>`
          : `<button class="sm primary" onclick="secSetup()">${t('Turn on')}</button>`}</div>
      <div style="margin-top:14px"><b style="font-weight:600">${t('Passkeys')}</b>
        <p class="muted" style="margin:4px 0">${t('Sign in with your fingerprint, face or device PIN instead of a password. Passkeys can’t be phished.')}</p>
        ${SEC.passkeys.map((p) => `<div class="row" style="padding:4px 0;border-bottom:1px solid var(--line)"><span style="flex:1">🔑 ${esc(p.name)} <span class="muted" style="font-size:12px">${t('added')} ${new Date(p.created_at).toLocaleDateString()}${p.last_used ? ' · ' + t('last used') + ' ' + new Date(p.last_used).toLocaleDateString() : ''}</span></span><button class="sm danger" onclick="secPkDel('${esc(p.id)}')">${t('Remove')}</button></div>`).join('')}
        ${passkeysOk() ? `<button class="sm" style="margin-top:6px" onclick="secPkAdd()">+ ${t('Add a passkey')}</button>` : `<p class="muted">${t('This browser or connection can’t use passkeys (they need HTTPS or localhost).')}</p>`}</div>
      ${SEC.sso ? `<p class="muted" style="margin-top:12px">${t('You can also sign in with {name}.', { name: esc(SEC.sso) })}</p>` : ''}</div>`;
  };
  const codesBox = (codes) => `<p>${t('Keep these recovery codes somewhere safe. Each works once if you lose your phone. They are not shown again.')}</p>
    <pre style="font:15px/1.7 monospace;background:var(--bg);padding:10px;border-radius:6px;columns:2">${codes.map(esc).join('\n')}</pre>`;
  window.secSetup = async () => {
    try {
      const s = await call('POST', 'api/me/2fa/setup');
      modal(`<h3>${t('Turn on two-step sign-in')}</h3><ol style="padding-left:20px;line-height:1.6"><li>${t('Scan this with your authenticator app:')}<br><img src="${s.qr}" alt="QR code" style="width:200px;height:200px;background:#fff;padding:6px;border-radius:6px;margin:6px 0"><br>
        <span class="muted" style="font-size:13px">${t('Can’t scan? Enter this key:')}</span> <code>${esc(s.secret.replace(/(.{4})/g, '$1 ').trim())}</code></li>
        <li>${t('Enter the 6-digit code it shows:')}</li></ol>
        <form onsubmit="secEnable(event)"><input name="code" required inputmode="numeric" maxlength="6" autocomplete="one-time-code" style="max-width:160px;font-size:20px;letter-spacing:4px"><p class="req" id="secErr"></p>
        <div class="row"><button class="primary">${t('Turn on')}</button><button type="button" onclick="closeModal()">${t('Cancel')}</button></div></form>`);
    } catch (e) { toast(e.message); }
  };
  window.secEnable = async (e) => {
    e.preventDefault();
    try { const r = await call('POST', 'api/me/2fa/enable', { code: new FormData(e.target).get('code') }); ME.twoFactor = true; SEC = null;
      modal(`<h3>${t('Two-step sign-in is on')}</h3>${codesBox(r.recoveryCodes)}<button class="primary" onclick="closeModal();render()">${t('I saved them')}</button>`); }
    catch (err) { document.getElementById('secErr').textContent = err.message; }
  };
  const withPassword = (title, fn) => modal(`<h3>${title}</h3><form onsubmit="event.preventDefault();secPw(this)"><label class="f"><span>${t('Your password')}</span><input type="password" name="password" required autocomplete="current-password"></label><p class="req" id="secErr"></p>
    <div class="row"><button class="primary">${t('Continue')}</button><button type="button" onclick="closeModal()">${t('Cancel')}</button></div></form>`) || (window._secPw = fn);
  window.secPw = async (f) => { try { await window._secPw(new FormData(f).get('password')); } catch (e) { document.getElementById('secErr').textContent = e.message; } };
  window.secOff = () => { window._secPw = async (password) => { await call('POST', 'api/me/2fa/disable', { password }); ME.twoFactor = false; SEC = null; closeModal(); toast(t('Two-step sign-in is off')); render(); }; withPassword(t('Turn off two-step sign-in'), window._secPw); };
  window.secRecovery = () => { window._secPw = async (password) => { const r = await call('POST', 'api/me/2fa/recovery', { password }); SEC = null; modal(`<h3>${t('New recovery codes')}</h3>${codesBox(r.recoveryCodes)}<button class="primary" onclick="closeModal();render()">${t('I saved them')}</button>`); }; withPassword(t('New recovery codes'), window._secPw); };
  window.secPkAdd = async () => {
    try {
      const o = await call('POST', 'api/me/passkeys/options', {});
      const cred = await navigator.credentials.create({ publicKey: creationOptions(o) });
      const name = (prompt(t('Name this passkey (e.g. “Work laptop”)'), navigator.platform || 'Passkey') || 'Passkey').slice(0, 60);
      await call('POST', 'api/me/passkeys', { response: credJSON(cred), name });
      SEC = null; toast(t('Passkey added')); render();
    } catch (e) { toast(e.name === 'NotAllowedError' ? t('Cancelled') : e.message); }
  };
  window.secPkDel = async (id) => { if (!confirm(t('Remove this passkey?'))) return; try { await call('DELETE', `api/me/passkeys/${encodeURIComponent(id)}`); SEC = null; render(); } catch (e) { toast(e.message); } };
  window.reset2fa = async (uid, name) => { if (!confirm(`Reset two-step sign-in and passkeys for ${name}? They can then sign in with just their password and set it up again.`)) return; try { await call('DELETE', `api/users/${uid}/2fa`); toast('Reset'); USERS = null; render(); } catch (e) { toast(e.message); } };
  document.addEventListener('af:go', (e) => { if (e.detail.to.sec === 'account') SEC = null; });
})();
