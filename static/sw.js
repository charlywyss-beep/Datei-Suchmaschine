/* Service Worker: Datei-Suchmaschine Pro — Offline-Musik-Player (v1.9.78)
 * Strategie:
 *  - /offline und App-Shell-Icons liegen im Cache -> startet sofort ohne WLAN / ohne PC!
 *  - / (Haupt-App) bleibt Network-First -> zu Hause immer aktuell, unterwegs im Funkloch
 *    automatischer Fallback auf den Offline-Musik-Player (/offline).
 *  - Alle /api/*-Anfragen gehen unverändert direkt ans Netzwerk.
 */
const DSM_SHELL_CACHE = 'dsm-offline-shell-v47';
const DSM_SHELL_URLS = [
  '/offline',
  '/offline-manifest.json',
  '/static/apple-touch-icon.png',
  '/static/app_icon.png',
  '/static/default-cover.gif',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(DSM_SHELL_CACHE).then((cache) =>
      Promise.allSettled(
        DSM_SHELL_URLS.map((url) =>
          fetch(url, { cache: 'reload' })
            .then((res) => (res && res.ok ? cache.put(url, res) : null))
            .catch(() => null)
        )
      )
    ).then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((k) => k.startsWith('dsm-offline-shell-') && k !== DSM_SHELL_CACHE)
            .map((k) => caches.delete(k))
        )
      )
      .then(() => self.clients.claim())
  );
});

function _fetchWithTimeout(request, timeoutMs) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        reject(new Error('timeout'));
      }
    }, timeoutMs);
    fetch(request)
      .then((res) => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          resolve(res);
        }
      })
      .catch((err) => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          reject(err);
        }
      });
  });
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (!req || req.method !== 'GET') return;

  let url;
  try {
    url = new URL(req.url);
  } catch (_) {
    return;
  }
  if (url.origin !== self.location.origin) return;

  // API-Routen niemals aus dem Shell-Cache bedienen
  if (url.pathname.startsWith('/api/')) return;

  // 1) Offline-Player selbst (/offline): CACHE-FIRST -> startet in <1ms komplett ohne WLAN/5G-Wartezeit!
  //    Aktualisiert den Cache leise im Hintergrund, sobald der Heim-PC im WLAN erreichbar ist.
  if (url.pathname === '/offline') {
    event.respondWith(
      caches.match('/offline').then((cached) => {
        const bgUpdate = _fetchWithTimeout(req, 2500)
          .then((res) => {
            if (res && res.ok) {
              const copy = res.clone();
              caches.open(DSM_SHELL_CACHE).then((c) => c.put('/offline', copy)).catch(() => {});
            }
            return res;
          })
          .catch(() => null);
        if (cached) {
          event.waitUntil(bgUpdate);
          return cached;
        }
        return bgUpdate.then((res) => res || Response.error());
      })
    );
    return;
  }

  // 2) Hauptseite (/): Network-First (1.8s Timeout); wenn PC nicht erreichbar / kein WLAN -> Offline-Player zeigen!
  if (req.mode === 'navigate' && (url.pathname === '/' || url.pathname === '')) {
    event.respondWith(
      _fetchWithTimeout(req, 1800)
        .then((res) => (res && res.ok ? res : Promise.reject(new Error('not-ok'))))
        .catch(() => caches.match('/offline').then((cached) => cached || Response.error()))
    );
    return;
  }

  // 3) Shell-Assets (Manifest & Icons): Cache-First mit Netzwerk-Fallback
  if (
    url.pathname === '/offline-manifest.json' ||
    url.pathname === '/static/apple-touch-icon.png' ||
    url.pathname === '/static/app_icon.png' ||
    url.pathname === '/static/default-cover.gif'
  ) {
    event.respondWith(
      caches.match(url.pathname).then((cached) => cached || fetch(req).then((res) => {
        if (res && res.ok) {
          const copy = res.clone();
          caches.open(DSM_SHELL_CACHE).then((c) => c.put(url.pathname, copy)).catch(() => {});
        }
        return res;
      }).catch(() => cached || Response.error()))
    );
  }
});
