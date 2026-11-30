// This runs on every full page load, before a user starts editing records.
// CacheStorage cleanup preserves local/session storage and push registrations.
export const browserFreshnessScript = `
  (function () {
    if ('caches' in window) {
      window.caches.keys().then(function (names) {
        return Promise.all(names.map(function (name) { return window.caches.delete(name); }));
      }).catch(function () {});
    }
    window.addEventListener('pageshow', function (event) {
      if (event.persisted) window.location.reload();
    });
    if ('serviceWorker' in navigator && (window.location.protocol === 'https:' || window.location.hostname === 'localhost')) {
      navigator.serviceWorker.register('/sw.js', { updateViaCache: 'none' }).catch(function () {});
    }
  })();
`;
