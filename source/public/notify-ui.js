/* AppForge – notifications in the browser (#49): the bell with its unread count, the Notifications page, push
   notifications on this device, links from a notification to its record, and the workflow actions
   "Notify people" and "Send SMS". Uses the main page's globals (API, ME, S, V, call, esc, toast, render, renderSide,
   go, openApp, recordModal, EXT, t). */
(function () {
  if (!API) return;
  let UNREAD = 0, LIST = null, PUSH = false;
  async function poll() {
    if (!ME || ME.role === 'portal') return;
    try { const r = await call('GET', 'api/notifications?limit=0'); if (r.unread !== UNREAD) { UNREAD = r.unread; renderSide(); } PUSH = r.push; } catch {}
  }
  setInterval(() => { if (document.visibilityState === 'visible') poll(); }, 30e3);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') poll(); });
  document.addEventListener('af:loaded', () => { poll(); deepLink(); });

  // A pushed notification opens /?app=…&form=…&record=… or /?page=…
  function deepLink() {
    const p = new URLSearchParams(location.search), app = p.get('app'), page = p.get('page');
    if (p.get('env')) return;                                   // previews (#41) handle ?app themselves
    if (page === 'inbox') { history.replaceState(null, '', '/'); return go({ appId: null, sec: 'inbox', id: null }); }
    if (app && S.apps.some((a) => a.id === app)) {
      history.replaceState(null, '', '/'); openApp(app);
      const f = p.get('form'), r = p.get('record');
      if (f && r) setTimeout(() => recordModal(f, r), 0);
    }
  }

  // ---------- page ----------
  async function load() { try { LIST = await call('GET', 'api/notifications?limit=100'); UNREAD = LIST.unread; PUSH = LIST.push; } catch (e) { LIST = { items: [], error: e.message }; } if (V.sec === 'notifications') render(); renderSide(); }
  function renderNotifications() {
    if (!LIST) { load(); return `<div class="muted">${t('Loading…')}</div>`; }
    const pushOk = 'serviceWorker' in navigator && 'PushManager' in window && window.isSecureContext;
    return `<div class="top"><h1>${t('Notifications')}</h1>${LIST.unread ? `<button onclick="ntReadAll()">${t('Mark all as read')}</button>` : ''}<button onclick="ntRefresh()">${t('Refresh')}</button></div>
      <div class="card" style="margin-bottom:14px"><b>${t('Push notifications on this device')}</b>
        <p class="muted" style="margin:4px 0 8px">${pushOk ? t('Get notified even when AppForge isn’t open.') : t('This browser or connection can’t receive push notifications (they need HTTPS or localhost).')}</p>
        ${pushOk ? `<div class="row"><button class="${PUSH ? '' : 'primary'}" onclick="ntPushOn()">${PUSH ? t('Turn on again for this device') : t('Turn on')}</button>${PUSH ? `<button onclick="ntPushTest()">${t('Send a test')}</button><button onclick="ntPushOff()">${t('Turn off on this device')}</button>` : ''}</div>` : ''}</div>
      <div class="card">${LIST.items.length ? LIST.items.map((n) => `<div class="ntrow${n.read ? '' : ' unread'}" role="button" tabindex="0" onclick="ntOpen(${n.id})" onkeydown="if(event.key==='Enter')ntOpen(${n.id})">
          <div class="row" style="flex-wrap:nowrap"><b style="flex:1">${n.read ? '' : '<span class="ntdot" aria-label="unread"></span>'}${esc(n.title)}</b><span class="muted" style="font-size:12px;white-space:nowrap">${new Date(n.at).toLocaleString()}</span></div>
          ${n.body ? `<div>${esc(n.body)}</div>` : ''}${n.app ? `<div class="muted" style="font-size:12px">${esc(n.app)}</div>` : ''}</div>`).join('')
        : `<p class="muted">${t('No notifications yet.')}</p>`}</div>`;
  }
  window.ntRefresh = () => { LIST = null; render(); };
  window.ntReadAll = async () => { await call('POST', 'api/notifications/read', { all: true }); load(); };
  window.ntOpen = async (id) => {
    const n = LIST.items.find((x) => x.id === id); if (!n) return;
    if (!n.read) { call('POST', 'api/notifications/read', { ids: [id] }).then(() => { n.read = true; UNREAD = Math.max(0, UNREAD - 1); renderSide(); }); }
    const l = n.link || {};
    if (l.page === 'inbox') return go({ appId: null, sec: 'inbox', id: null });
    if (l.appId && S.apps.some((a) => a.id === l.appId)) { openApp(l.appId); if (l.formId && l.recordId) setTimeout(() => recordModal(l.formId, l.recordId), 0); }
    else render();
  };
  const b64 = (s) => { const p = '='.repeat((4 - (s.length % 4)) % 4), raw = atob((s + p).replace(/-/g, '+').replace(/_/g, '/')); return Uint8Array.from(raw, (c) => c.charCodeAt(0)); };
  window.ntPushOn = async () => {
    try {
      if ((await Notification.requestPermission()) !== 'granted') return toast(t('Notifications are blocked for this site in the browser settings'));
      const reg = await navigator.serviceWorker.register('/sw.js', { scope: '/' }); await navigator.serviceWorker.ready;
      const { publicKey } = await call('GET', 'api/notifications/push-key');
      const sub = (await reg.pushManager.getSubscription()) || (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64(publicKey) }));
      await call('POST', 'api/notifications/push-subscriptions', sub.toJSON());
      PUSH = true; toast(t('Push notifications are on for this device')); load();
    } catch (e) { toast(e.message); }
  };
  window.ntPushOff = async () => {
    try { const reg = await navigator.serviceWorker.getRegistration('/'); const sub = reg && (await reg.pushManager.getSubscription());
      if (sub) { await call('DELETE', 'api/notifications/push-subscriptions', { endpoint: sub.endpoint }); await sub.unsubscribe(); }
      PUSH = false; toast(t('Push notifications are off for this device')); load(); } catch (e) { toast(e.message); }
  };
  window.ntPushTest = async () => { try { const r = await call('POST', 'api/notifications/test-push'); toast(r.sent ? t('Test sent') : t('No device received it – turn push on again')); } catch (e) { toast(e.message); } };

  EXT.pages.notifications = renderNotifications;
  EXT.links.unshift({ sec: 'notifications', get label() { return `🔔 ${t('Notifications')}${UNREAD ? ` <b style="color:var(--accent)">(${UNREAD})</b>` : ''}`; } });

  // ---------- workflow actions ----------
  window.notifyActionTypes = [['notify', 'Notify people (in the app + push)'], ['sms', 'Send SMS']];
  window.notifyActionEd = (P, i, ac, redraw, f) => {
    const ph = f ? `<small class="muted">Placeholders: ${f.fields.map((x) => `<code>{{${esc(x.name)}}}</code>`).join(' ')}</small>` : '';
    if (ac.type === 'sms') return `<input placeholder="To: +919876543210, $Phone_field" value="${esc(ac.to)}" onchange="${P}[${i}].to=this.value">
      <textarea style="margin-top:6px" maxlength="1000" placeholder="Message, e.g. Your order {{Number}} has shipped" onchange="${P}[${i}].message=this.value">${esc(ac.message)}</textarea>${ph}
      <small class="muted" style="display:block">Numbers in international format. Sent through Twilio when the server has it set up; otherwise only logged. Runs after the record is saved.</small>`;
    return `<input placeholder="To: @creator, role:developer, name@example.com, $Email_field" value="${esc(ac.to)}" onchange="${P}[${i}].to=this.value">
      <input style="margin-top:6px" placeholder="Title, e.g. New order from {{Customer}}" value="${esc(ac.title)}" onchange="${P}[${i}].title=this.value">
      <textarea style="margin-top:6px" placeholder="Message" onchange="${P}[${i}].message=this.value">${esc(ac.message)}</textarea>
      <label class="row" style="margin-top:6px;gap:6px"><input type="checkbox" ${ac.push === false ? '' : 'checked'} onchange="${P}[${i}].push=this.checked"> Also as a push notification</label>${ph}
      <small class="muted" style="display:block">Only people who can open this app are notified. Clicking the notification opens the record.</small>`;
  };
})();
