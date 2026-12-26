const ASSETS = __PRECACHE_ASSETS__;
const OPTIONAL_CHUNKS = __OPTIONAL_CHUNKS__;
const ENTRY_FILES = __ENTRY_FILES__;
const SCOPE = new URL(self.registration.scope);
const CACHE_PREFIX = `avi-shell:${SCOPE.pathname}:`;
const CACHE_NAME = CACHE_PREFIX + __BUILD_ID__;
const shell = new Set(ASSETS.map((path) => new URL(path === 'index.html' ? './' : path, SCOPE).href));
const optional = new Set(OPTIONAL_CHUNKS.map((path) => new URL(path, SCOPE).href));

async function installShell() {
  const cache = await caches.open(CACHE_NAME);
  const requests = [...shell].map((url) => new Request(url, {
    cache: url.startsWith(`${SCOPE.href}assets/`) ? 'default' : 'reload',
    credentials: 'omit',
  }));
  try {
    await cache.addAll(requests);
    // 2026-12-26: A deployment can change between fetching sw.js and HTML. Never activate a mixed shell.
    const document = await cache.match(SCOPE.href);
    const html = await document.text();
    if (!ENTRY_FILES.every((path) => html.includes(path))) throw new Error('Shell version mismatch');
  } catch (error) {
    await caches.delete(CACHE_NAME);
    throw error;
  }
}

self.addEventListener('install', (event) => {
  event.waitUntil(installShell());
});

async function activateShell() {
  // 2026-12-26: Natural activation waits for the previous version's tabs to close before removing their chunks.
  const names = await caches.keys();
  const obsolete = names.filter((name) => name.startsWith(CACHE_PREFIX) && name !== CACHE_NAME);
  await Promise.all(obsolete.map((name) => caches.delete(name)));
  await self.clients.claim();
}

self.addEventListener('activate', (event) => {
  event.waitUntil(activateShell());
});

async function serveAsset(event, key, navigation) {
  const cache = await caches.open(CACHE_NAME).catch(() => null);
  let response = await cache?.match(key);
  if (!response) {
    if (navigation) {
      response = await fetch(event.request, { cache: 'no-store' });
    } else if (cache && optional.has(key)) {
      response = await fetch(key, { credentials: 'omit', redirect: 'error' });
      if (response.status === 200 && /^(?:application|text)\/javascript\b/i.test(response.headers.get('Content-Type'))) {
        event.waitUntil(cache.put(key, response.clone()).catch(() => {}));
      }
    } else {
      response = await fetch(event.request);
    }
  }

  // 2026-12-26: Safari rejects redirected navigation responses, including those from Cache Storage.
  if (navigation && response.redirected) {
    return new Response(response.body, {
      status: response.status,
      statusText: response.statusText,
      headers: response.headers,
    });
  }
  return response;
}

self.addEventListener('fetch', (event) => {
  const request = event.request;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== SCOPE.origin) return;

  const navigation = request.mode === 'navigate' && (url.pathname === SCOPE.pathname || url.pathname === `${SCOPE.pathname}index.html`);
  // 2026-12-26: Remix Icon appends a timestamp even though Vite already hashes the font URL.
  if (url.pathname.endsWith('.woff2') && /^\?t=\d+$/.test(url.search)) url.search = '';
  if (!navigation && (url.href === SCOPE.href || (!shell.has(url.href) && !optional.has(url.href)))) return;
  event.respondWith(serveAsset(event, navigation ? SCOPE.href : url.href, navigation));
});
