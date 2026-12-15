/* Push notifications (fork): shows what the server pushes, and opens the
 * right page when one is tapped. Nothing is cached here. */
self.addEventListener('install', () => self.skipWaiting())
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()))

self.addEventListener('push', (e) => {
  let d = {}
  try {
    d = e.data ? e.data.json() : {}
  } catch {
    d = { title: 'FreeFrame', body: e.data ? e.data.text() : '' }
  }
  const scope = self.registration.scope
  e.waitUntil(
    self.registration.showNotification(d.title || 'FreeFrame', {
      body: d.body || '',
      tag: d.tag || undefined,
      renotify: !!d.tag,
      icon: new URL('app-icon.png', scope).href,
      badge: new URL('app-icon.png', scope).href,
      data: { url: d.url || '/' },
    }),
  )
})

self.addEventListener('notificationclick', (e) => {
  e.notification.close()
  const path = (e.notification.data && e.notification.data.url) || '/'
  const url = new URL(path.replace(/^\//, ''), self.registration.scope).href
  e.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((wins) => {
      const here = wins.find((w) => w.url.startsWith(self.registration.scope))
      if (here) {
        return here.focus().then((w) => (w && 'navigate' in w ? w.navigate(url) : undefined))
      }
      return self.clients.openWindow(url)
    }),
  )
})
