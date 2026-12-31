/**
 * Shows notifications while the app is closed, and a plain page when there is no
 * connection. Chats and pages are never stored on the device.
 */
const OFFLINE = "offline-v1";

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(OFFLINE).then((cache) => cache.add("/offline.html")));
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((names) => Promise.all(names.filter((name) => name !== OFFLINE).map((name) => caches.delete(name))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (event) => {
  if (event.request.mode !== "navigate") return;
  event.respondWith(fetch(event.request).catch(() => caches.match("/offline.html")));
});

// Safari takes the permission away from an app that stays quiet about a push.
const MUST_SHOW = !/Chrome|Firefox/.test(self.navigator.userAgent);

self.addEventListener("push", (event) => {
  const { title, body, url, tag } = event.data?.json() ?? {};
  if (!title) return;
  event.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((windows) => {
      // The open app already shows its own alert.
      const watching = windows.some((client) => client.visibilityState === "visible");
      if (watching && tag !== "test" && !MUST_SHOW) return undefined;
      return self.registration.showNotification(title, {
        body,
        tag,
        renotify: true,
        icon: "/icons/app-192.png",
        badge: "/icons/badge-96.png",
        data: { url },
      });
    }),
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  // Only ever a page of this app.
  const target = new URL(event.notification.data?.url ?? "/inbox", self.location.origin);
  if (target.origin !== self.location.origin) return;
  event.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then(async (windows) => {
      const open = windows.find((client) => client.visibilityState === "visible") ?? windows[0];
      if (!open) return self.clients.openWindow(target.href);
      await open.focus().catch(() => {});
      open.postMessage({ type: "open", path: target.pathname + target.search });
      return undefined;
    }),
  );
});
