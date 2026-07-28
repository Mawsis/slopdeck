// The deck's service worker. It carries no push or notification surface: the
// Web Push subsystem was removed in #57, because its single process-global
// registry delivered one Workspace's alerts — project name included — to every
// paired Deck on the Gateway.
//
// What remains is the registration lifecycle. There is deliberately no fetch
// handler or response cache: the deck is a live SSE view of a gateway, and the
// app shell is served no-cache precisely so a redeploy takes effect on the next
// load — a cached shell would render an old deck against a new gateway. Note
// that this is what an offline shell would require, so the deck does not have
// one, and browsers that gate the install prompt on a fetch handler will not
// offer it; Add to Home Screen still works.
//
// Excluded from tsc (ServiceWorkerGlobalScope vs node lib globals); verified by
// content tests.

// Take over from the previous worker immediately rather than waiting for every
// deck tab to close — a stale worker serving a redeployed gateway is the exact
// drift the no-cache policy exists to prevent.
self.addEventListener('install', () => {
  self.skipWaiting()
})

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim())
})
