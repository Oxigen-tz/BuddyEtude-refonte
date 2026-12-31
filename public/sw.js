// Service worker de BuddyEtude
//  - Application installable : l'interface s'ouvre même avec une connexion instable
//    (page d'accueil de l'appli mise en cache, fichiers /assets/ versionnés mis en cache).
//  - Notifications push : affiche les notifications envoyées par les Cloud Functions (FCM)
//    et ouvre la bonne page au clic.
// Les données (Firestore, Storage, Auth) ne passent jamais par ce cache.

const CACHE = "buddyetude-v1";
const SHELL = "/index.html";
// Pages publiques pré-remplies à la compilation : elles ont leur propre HTML (titre, texte), qui ne
// doit pas remplacer la page d'accueil de l'appli utilisée hors connexion.
const PRERENDERED = /^\/(about|legal|privacy|etablissements|reviser)(\/|$)/i;
const MAX_ASSETS = 200;

// Chaque mise en ligne crée de nouveaux fichiers /assets/ : sans limite, les anciens restaient
// sur l'appareil pour toujours. Les plus anciens partent en premier.
async function trimAssets(cache) {
  const assets = (await cache.keys()).filter((r) => new URL(r.url).pathname.startsWith("/assets/"));
  await Promise.all(assets.slice(0, Math.max(0, assets.length - MAX_ASSETS)).map((r) => cache.delete(r)));
}

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(CACHE).then((cache) => cache.add(SHELL)).catch(() => {}));
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  // Pages : réseau d'abord (toujours la dernière version), cache seulement hors connexion
  if (request.mode === "navigate") {
    event.respondWith(
      fetch(request)
        .then((response) => {
          if (response.ok && !PRERENDERED.test(url.pathname)) {
            const copy = response.clone();
            event.waitUntil(caches.open(CACHE).then((cache) => cache.put(SHELL, copy)).catch(() => {}));
          }
          return response;
        })
        .catch(() => caches.match(SHELL))
    );
    return;
  }

  // Fichiers versionnés (nom avec empreinte) : cache d'abord, ils ne changent jamais
  if (url.pathname.startsWith("/assets/")) {
    event.respondWith(
      caches.match(request).then((cached) => cached || fetch(request).then((response) => {
        if (response.ok) {
          const copy = response.clone();
          event.waitUntil(caches.open(CACHE).then((cache) => cache.put(request, copy).then(() => trimAssets(cache))).catch(() => {}));
        }
        return response;
      }))
    );
  }
});

// --- Notifications push (messages "data" envoyés par les Cloud Functions)
self.addEventListener("push", (event) => {
  let payload = {};
  try { payload = event.data ? event.data.json() : {}; } catch { payload = {}; }
  const data = payload.data || payload;
  const title = data.title || "BuddyEtude";
  const tag = data.tag || undefined;
  event.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then(async (windows) => {
      // Une notification est TOUJOURS affichée : sur iPhone, Apple retire l'autorisation au site
      // si une notification push n'est pas affichée (et Chrome affiche alors un message générique).
      // Site ouvert et au premier plan : notification discrète (sans son), retirée après 4 s,
      // l'interface affichant déjà les pastilles.
      const foreground = windows.some((w) => w.focused && w.visibilityState === "visible");
      await self.registration.showNotification(title, {
        body: data.body || "",
        icon: "/icon-192.png",
        badge: "/icon-192.png",
        tag,
        renotify: Boolean(tag) && !foreground,
        silent: foreground,
        data: { link: data.link || "/Dashboard" },
      });
      if (foreground) {
        await new Promise((resolve) => setTimeout(resolve, 4000));
        const shown = await self.registration.getNotifications(tag ? { tag } : undefined);
        shown.filter((n) => n.title === title).forEach((n) => n.close());
      }
    })
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const link = event.notification.data?.link || "/Dashboard";
  event.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((windows) => {
      for (const w of windows) {
        if (new URL(w.url).origin === self.location.origin && "focus" in w) {
          w.navigate(link).catch(() => {});
          return w.focus();
        }
      }
      return self.clients.openWindow(link);
    })
  );
});
