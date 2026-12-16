self.addEventListener('install', (event) => {
  event.waitUntil(caches.open('notes-demo-v1').then((cache) => cache.add('index.html')));
});
self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});
