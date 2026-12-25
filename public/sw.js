// Lets reminders show as pop-up alerts (also on Android) and brings the page forward when one is clicked.
// It does not run reminders on its own: they only ring while the page is open in the browser.
//
// It also keeps a copy of the page itself (not anyone's data). A free server that has been quiet
// takes up to a minute to wake up; while it does, the saved page opens at once and its loading
// animation plays until the server answers. When the server is awake, the fresh page is always used.
const CACHE = 'planner-shell-1';
const SHELL = ['/', '/app.css', '/app.js', '/icon.svg'];
const WAIT = 3000; // how long to wait for the server before opening the saved page

// Only answers from this site's own server count, not a hosting "please wait" page.
const ours = (r) => r.ok && r.headers.get('x-planner') === '1';

self.addEventListener('install', (e) => {
  self.skipWaiting();
  e.waitUntil(caches.open(CACHE).then((c) => Promise.all(SHELL.map((u) =>
    fetch(u, { cache: 'no-cache' }).then((r) => (ours(r) ? c.put(u, r) : null)).catch(() => null)
  ))));
});

self.addEventListener('activate', (e) => e.waitUntil(
  caches.keys()
    .then((keys) => Promise.all(keys.filter((k) => k.startsWith('planner-shell-') && k !== CACHE).map((k) => caches.delete(k))))
    .then(() => self.clients.claim())
));

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin || url.search) return;
  const key = req.mode === 'navigate' ? (url.pathname === '/' ? '/' : null) : (SHELL.includes(url.pathname) ? url.pathname : null);
  if (!key) return; // everything else, including all /api/ requests, goes straight to the server
  e.respondWith(shell(e, req, key));
});

function shell(e, req, key) {
  const got = fetch(req);
  // a good answer from the server replaces the saved copy
  const good = got.then((r) => {
    if (!ours(r)) throw new Error('not from this server');
    return caches.open(CACHE).then((c) => c.put(key, r.clone())).then(() => r, () => r);
  });
  e.waitUntil(good.catch(() => {}));
  return caches.match(key, { cacheName: CACHE }).then((saved) => {
    if (!saved) return got; // nothing saved yet: behave as if there were no worker
    // the server's answer if it comes quickly, otherwise the saved copy
    return Promise.race([good.catch(() => saved), new Promise((done) => setTimeout(() => done(saved), WAIT))]);
  });
}

// A reminder sent by the server at its time (Web Push). It arrives even when the site's tab is
// paused or unloaded by the browser. The same tag as the page's own alert, so it never shows twice.
self.addEventListener('push', (e) => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch (x) { d = {}; }
  let when = '';
  try { if (d.at) when = new Date(d.at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }); } catch (x) { when = ''; }
  const title = (d.by ? 'Team reminder from ' + String(d.by).slice(0, 60) : 'Reminder') + (when ? ' · ' + when : '');
  e.waitUntil(self.registration.showNotification(title, {
    body: String(d.text || 'You have a reminder in Planner.').slice(0, 500),
    tag: String(d.tag || 'reminder').slice(0, 200),
    requireInteraction: true,
    icon: '/icon-192.png',
    badge: '/icon-192.png'
  }).then(() => d.tag && fetch('/api/push/shown', { // it rang: the page will not ring it again later
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ tag: d.tag, at: d.at, base: d.base })
  })).catch(() => {}));
});

// When a tab of the site closes, and no other tab of it is open in this browser after a few
// seconds, tell the server to stop sending reminder alerts here until the site is opened again.
self.addEventListener('message', (e) => {
  if (e.data && e.data.type === 'away' && typeof e.data.endpoint === 'string') e.waitUntil(away(e.data.endpoint));
});
async function away(endpoint) {
  await new Promise((done) => setTimeout(done, 4000));
  if ((await self.clients.matchAll({ type: 'window' })).length) return;
  await fetch('/api/push/away', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ endpoint }) }).catch(() => {});
}

self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((list) => {
    for (const c of list) if ('focus' in c) return c.focus();
    return self.clients.openWindow('/');
  }));
});
