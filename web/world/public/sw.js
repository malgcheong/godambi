// 알림만 맡는 서비스 워커. 휴대폰 브라우저는 페이지에서 바로 알림을 띄우지 못하고 서비스 워커를 거쳐야 한다.
// 캐시는 하지 않는다(화면은 늘 데몬이 내주는 최신 판을 쓴다).

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

// 알림을 누르면 열려 있는 화면으로 가고, 없으면 새로 연다.
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((list) => {
      const open = list.find((client) => 'focus' in client);
      return open ? open.focus() : self.clients.openWindow('./');
    }),
  );
});
