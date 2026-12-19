// Keep account data and API responses out of persistent caches.
self.addEventListener('fetch', event => {
  if (event.request.mode !== 'navigate' || new URL(event.request.url).pathname.startsWith('/api/')) return
  event.respondWith(fetch(event.request).catch(() => new Response(
    '<title>AniTether</title><h1>AniTether is offline</h1><p>Reconnect and reload to see your list.</p>',
    { headers: { 'Content-Type': 'text/html' } }
  )))
})
self.addEventListener('notificationclick', event => {
  event.notification.close()
  event.waitUntil(self.clients.openWindow('/'))
})
