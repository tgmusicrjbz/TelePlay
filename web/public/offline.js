// Let the browser retry the original route, even when service worker
// registration is unavailable. The ordinary link also works without JS.
window.addEventListener('online', () => location.reload(), { once: true });
