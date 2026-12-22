// Web Push: show "only when we're sure" notifications even when no Newsdesk tab is open.
self.addEventListener('push', (event) => {
  let n = {};
  try { n = event.data.json(); } catch { return; }
  event.waitUntil(self.registration.showNotification(n.title, {
    body: n.body,
    icon: '/icon.png',
    tag: `newsdesk-${n.id}`,
    data: n,
  }));
});

self.addEventListener('notificationclick', (event) => {
  const n = event.notification.data || {};
  event.notification.close();
  event.waitUntil(Promise.all([
    // Counts as a click on the story; the per-notification ack is the credential.
    fetch(`/api/notifications/${n.id}/opened`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ack: n.ack }) }).catch(() => {}),
    /^https?:\/\//.test(n.url || '') ? self.clients.openWindow(n.url) : null,
  ]));
});
