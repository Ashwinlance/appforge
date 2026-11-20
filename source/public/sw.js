/* AppForge service worker (#49): shows notifications pushed by the server, and opens the right page when one is clicked.
   It doesn't cache anything – AppForge always loads fresh from the server. */
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
self.addEventListener('push', (e) => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch { d = { title: 'AppForge', body: e.data ? e.data.text() : '' }; }
  e.waitUntil(self.registration.showNotification(String(d.title || 'AppForge'), { body: String(d.body || ''), data: { url: d.url || '/' }, tag: d.tag || undefined }));
});
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const url = new URL(e.notification.data?.url || '/', self.location.origin);
  if (url.origin !== self.location.origin) return;   // only ever open AppForge itself
  e.waitUntil((async () => {
    const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const w of wins) if (new URL(w.url).origin === url.origin && 'focus' in w) { await w.navigate(url.href).catch(() => {}); return w.focus(); }
    return self.clients.openWindow(url.href);
  })());
});
