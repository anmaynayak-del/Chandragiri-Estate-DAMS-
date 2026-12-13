// Chandragiri Estate Service Worker v7.5.0
// Push notifications and cleanup only; the browser handles normal requests.
// Firebase push notifications removed — use backend API for notifications.

self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', event => {
  // Clear ALL old caches (especially any that had app.js or Firebase)
  event.waitUntil(
    caches.keys()
      .then(names => Promise.all(names.map(name => caches.delete(name))))
      .then(() => self.clients.claim())
  );
});

// Never intercept requests or store responses. The browser HTTP cache handles
// fingerprinted static assets; pages and API responses remain no-store.

self.addEventListener('message', event => {
  if (event.data?.type === 'CLEAR_APP_CACHE') {
    event.waitUntil(
      caches.keys()
        .then(names => Promise.all(names.map(name => caches.delete(name))))
        .then(() => self.registration.unregister())
    );
  }
});

self.addEventListener('push', event => {
  let payload = {};
  try { payload = event.data ? event.data.json() : {}; } catch { payload = { title: 'Chandragiri', body: event.data.text() }; }
  event.waitUntil(
    Promise.all([self.registration.showNotification(payload.title || 'Chandragiri Estate', {
      body: payload.body || 'There are new estate updates. Open Chandragiri to view them.',
      icon: '/assets/images/icon-honey.png',
      badge: '/icon-honey.png',
      tag: 'estate-update',
      data: { url: '/dashboard/' }
    }), self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(windows => {
      for (const client of windows) client.postMessage({ type: 'ESTATE_NOTIFICATION' });
    })])
  );
});

self.addEventListener('notificationclick', event => {
  event.notification.close();
  event.waitUntil(clients.matchAll({ type: 'window', includeUncontrolled: true }).then(async windows => {
    const existing = windows.find(client => new URL(client.url).origin === self.location.origin);
    if (existing) { await existing.focus(); return existing.navigate('/dashboard/'); }
    return clients.openWindow('/dashboard/');
  }));
});
