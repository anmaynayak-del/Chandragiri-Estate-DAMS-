self.addEventListener('install', event => {
    self.skipWaiting();
});

self.addEventListener('activate', event => {
    event.waitUntil(self.clients.claim());
});

self.addEventListener('fetch', event => {
    if (event.request.method !== 'GET') return;
    try {
        const url = new URL(event.request.url);
        if (!url.protocol.startsWith('http')) return;
    } catch (_error) {
        return;
    }

    event.respondWith(fetch(event.request, { cache: 'no-store' }));
});

self.addEventListener('message', event => {
    if (event.data?.type === 'CLEAR_APP_CACHE') {
        event.waitUntil(
            caches.keys().then(names => Promise.all(names.map(name => caches.delete(name)))).then(() => self.registration.unregister())
        );
    }
});
