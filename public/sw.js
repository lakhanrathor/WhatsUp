/*
 * Lets WhatsNew be installed as a desktop app. It caches only the offline page:
 * everything else always comes from the network, so each deploy updates the
 * installed app straight away and nothing stale is ever served.
 */
const CACHE = "whatsnew-offline-v1";
const OFFLINE = "/offline.html";

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(CACHE).then((cache) => cache.add(OFFLINE)));
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((key) => key !== CACHE).map((key) => caches.delete(key))))
      .then(() => self.clients.claim())
  );
});

// Only page loads are touched: offline (or the server asleep and unreachable) shows the retry page.
self.addEventListener("fetch", (event) => {
  if (event.request.mode !== "navigate") return;
  event.respondWith(fetch(event.request).catch(() => caches.match(OFFLINE)));
});

/* ------------------------------ notifications ------------------------------ */

/**
 * Browser push from the server (server/lib/push.js): { title, body, tag, data,
 * requireInteraction }. Skipped while WhatsNew is the focused window: the app
 * shows its own toasts and call screen then.
 */
self.addEventListener("push", (event) => {
  let note = {};
  try {
    note = event.data ? event.data.json() : {};
  } catch {
    return;
  }
  event.waitUntil(
    (async () => {
      const data = note.data || {};
      // The unread count on the installed app's icon (taskbar / dock).
      if (Number.isInteger(note.badge) && self.navigator.setAppBadge) {
        await (note.badge > 0 ? self.navigator.setAppBadge(note.badge) : self.navigator.clearAppBadge()).catch(() => {});
      }
      // A call answered/declined elsewhere: just take its ringing notification away.
      if (data.type === "call-ended" && !note.title) {
        const open = await self.registration.getNotifications({ tag: note.tag });
        open.forEach((n) => n.close());
        return;
      }
      const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      if (windows.some((w) => w.focused)) return;
      await self.registration.showNotification(note.title || "WhatsNew", {
        body: note.body || "",
        tag: note.tag,
        renotify: Boolean(note.tag),
        icon: "/icon-192.png",
        badge: "/icon-192.png",
        data,
        requireInteraction: Boolean(note.requireInteraction),
      });
    })()
  );
});

/** Clicking one opens WhatsNew (or brings it forward) at that chat or private thread. */
self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const data = event.notification.data || {};
  const params = new URLSearchParams();
  if (data.threadId) params.set("thread", data.threadId);
  if (data.chatId) params.set("chat", data.chatId);
  const url = `/${params.toString() ? `?${params}` : ""}`;
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      const app = windows[0];
      if (app) {
        await app.focus();
        app.postMessage({ type: "open-from-notification", chatId: data.chatId || null, threadId: data.threadId || null });
        return;
      }
      await self.clients.openWindow(url);
    })()
  );
});
