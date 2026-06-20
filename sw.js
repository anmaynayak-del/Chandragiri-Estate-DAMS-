const STATIC_CACHE_NAME = 'chandragiri-static-v1';

// Only cache genuinely static assets — JS, CSS, images, fonts.
// Business data (Firestore, API calls) is NEVER cached.
const STATIC_EXTENSIONS = ['.js', '.css', '.png', '.jpg', '.jpeg', '.gif', '.svg', '.ico', '.woff', '.woff2', '.ttf'];

self.addEventListener('install', event => {
    self.skipWaiting();
});

self.addEventListener('activate', event => {
    // Remove all old caches on activation
    event.waitUntil(
        caches.keys().then(names =>
            Promise.all(names.filter(n => n !== STATIC_CACHE_NAME).map(n => caches.delete(n)))
        ).then(() => self.clients.claim())
    );
});

self.addEventListener('fetch', event => {
    if (event.request.method !== 'GET') return;

    let url;
    try {
        url = new URL(event.request.url);
        if (!url.protocol.startsWith('http')) return;
    } catch (_error) {
        return;
    }

    // Never cache Firestore, Firebase Auth, or any API requests
    if (
        url.hostname.includes('firestore.googleapis.com') ||
        url.hostname.includes('firebase') ||
        url.hostname.includes('googleapis.com') ||
        url.hostname.includes('workers.dev') ||
        url.pathname.includes('/api/')
    ) {
        event.respondWith(fetch(event.request, { cache: 'no-store' }));
        return;
    }

    // For static assets: serve from cache, update cache in background
    const ext = url.pathname.substring(url.pathname.lastIndexOf('.')).toLowerCase();
    if (STATIC_EXTENSIONS.includes(ext)) {
        event.respondWith(
            caches.open(STATIC_CACHE_NAME).then(cache =>
                cache.match(event.request).then(cached => {
                    const networkFetch = fetch(event.request).then(response => {
                        if (response.ok) cache.put(event.request, response.clone());
                        return response;
                    });
                    return cached || networkFetch;
                })
            )
        );
        return;
    }

    // Everything else: network only, no caching
    event.respondWith(fetch(event.request, { cache: 'no-store' }));
});

self.addEventListener('message', event => {
    if (event.data?.type === 'CLEAR_APP_CACHE') {
        event.waitUntil(
            caches.keys().then(names => Promise.all(names.map(name => caches.delete(name)))).then(() => self.registration.unregister())
        );
    }
});
