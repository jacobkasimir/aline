// Imported into the generated service worker (vite.config.ts → workbox.importScripts).
// Handles Web Push from the server and clicks on notifications. Holds no user data and
// caches nothing: payloads are shown and dropped.

self.addEventListener('push', (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch (e) {
    data = { body: event.data ? event.data.text() : '' };
  }
  const title = typeof data.title === 'string' && data.title ? data.title : 'Aline';
  const options = {
    body: typeof data.body === 'string' ? data.body : '',
    // Same tag as the in-app notification for the same reminder, so it never appears twice.
    tag: typeof data.tag === 'string' ? data.tag : undefined,
    renotify: false,
    data: { url: typeof data.url === 'string' && data.url.startsWith('/') ? data.url : '/reminders' },
    icon: '/icons/aline-v3-192.png',
    badge: '/icons/aline-v3-badge-96.png',
  };
  // A visible notification is mandatory for every push (iOS revokes push otherwise).
  event.waitUntil(self.registration.showNotification(title, options));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const url = (event.notification.data && event.notification.data.url) || '/reminders';
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clients) => {
      for (const c of clients) {
        if ('focus' in c) {
          if ('navigate' in c) c.navigate(url).catch(() => undefined);
          return c.focus();
        }
      }
      return self.clients.openWindow(url);
    }),
  );
});

// The browser rotated the subscription: the app re-registers it on its next start
// (refreshPushSubscription). Nothing to do here without credentials.
self.addEventListener('pushsubscriptionchange', () => undefined);
