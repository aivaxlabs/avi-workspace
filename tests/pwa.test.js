import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const scope = 'https://example.test/workspace/';
const template = readFileSync(new URL('../src/service-worker.js', import.meta.url), 'utf8')
  .replace('__PRECACHE_ASSETS__', '["index.html","assets/app.js","assets/icons.woff2"]')
  .replace('__OPTIONAL_CHUNKS__', '["assets/render.js"]')
  .replace('__ENTRY_FILES__', '["assets/app.js","assets/app.css"]')
  .replace('__BUILD_ID__', '"new"');

function worker({ html = '<link href="./assets/app.css"><script src="./assets/app.js"></script>', networkResponse } = {}) {
  const handlers = {};
  const stored = new Map();
  const deleted = [];
  const requests = [];
  const lifecycle = [];
  const cache = {
    async addAll(requests) {
      for (const { url } of requests) stored.set(url, new Response(url === scope ? html : url));
    },
    match: async (key) => stored.get(key),
    put: async (key, value) => stored.set(key, value),
  };
  runInNewContext(template, {
    URL, Set, Promise, Request, Response,
    self: {
      registration: { scope },
      skipWaiting: async () => lifecycle.push('skipWaiting'),
      clients: { claim: async () => lifecycle.push('claim') },
      addEventListener: (name, handler) => { handlers[name] = handler; },
    },
    caches: {
      open: async () => cache,
      keys: async () => ['avi-shell:/workspace/:old', 'avi-shell:/workspace/:new', 'avi-shell:/another/:old', 'other-app'],
      delete: async (key) => deleted.push(key),
    },
    fetch: async (request, options) => {
      requests.push({ request, options });
      if (!networkResponse) throw new Error('Offline');
      return networkResponse;
    },
  });

  async function dispatch(type, request) {
    let result;
    const pending = [];
    handlers[type]({
      request,
      waitUntil: (promise) => pending.push(promise),
      respondWith: (promise) => { result = promise; },
    });
    const response = await result;
    await Promise.all(pending);
    return response;
  }
  const get = (path, mode = 'cors') => dispatch('fetch', { method: 'GET', mode, url: new URL(path, scope).href });
  return { dispatch, get, stored, deleted, requests, lifecycle };
}

describe('PWA shell', () => {
  test('waits for existing clients before removing only obsolete caches for this scope', async () => {
    const view = worker();
    await view.dispatch('install');
    expect([...view.stored.keys()]).toEqual([scope, `${scope}assets/app.js`, `${scope}assets/icons.woff2`]);
    expect(view.lifecycle).toEqual([]);
    expect(view.deleted).toEqual([]);
    await view.dispatch('activate');
    expect(view.deleted).toEqual(['avi-shell:/workspace/:old']);
    expect(view.lifecycle).toEqual(['claim']);
  });

  test('a deployment race rejects the new installation without deleting the active cache', async () => {
    const view = worker({ html: '<link href="./assets/other.css"><script src="./assets/app.js"></script>' });
    await expect(view.dispatch('install')).rejects.toThrow('Shell version mismatch');
    expect(view.deleted).toEqual(['avi-shell:/workspace/:new']);
    expect(view.lifecycle).toEqual([]);
  });

  test('serves matching HTML, JavaScript and timestamped icons without a network round trip', async () => {
    const view = worker();
    await view.dispatch('install');
    for (const path of ['./', 'index.html?launch']) {
      expect(await view.get(path, 'navigate')).toBe(view.stored.get(scope));
    }
    expect(await (await view.get('assets/app.js')).text()).toBe(`${scope}assets/app.js`);
    expect(await (await view.get('assets/icons.woff2?t=1234')).text()).toBe(`${scope}assets/icons.woff2`);
    expect(view.requests).toHaveLength(0);
  });

  test('stores optional renderer modules only after use and reuses them on later requests', async () => {
    const networkResponse = new Response('export default 1;', { headers: { 'Content-Type': 'text/javascript; charset=utf-8' } });
    const view = worker({ networkResponse });
    await view.dispatch('install');
    expect(await (await view.get('assets/render.js')).text()).toBe('export default 1;');
    expect(await (await view.get('assets/render.js')).text()).toBe('export default 1;');
    expect(view.requests).toHaveLength(1);
    expect(view.requests[0].options.credentials).toBe('omit');
  });

  test('does not persist a missing chunk returned as HTML or an error', async () => {
    for (const networkResponse of [new Response('HTML'), new Response('error', { status: 500, headers: { 'Content-Type': 'text/javascript' } })]) {
      const view = worker({ networkResponse });
      await view.get('assets/render.js');
      expect(view.stored.size).toBe(0);
    }
  });

  test('ignores RPC, foreign requests, unknown files, query parameters and writes', async () => {
    const view = worker();
    for (const url of ['/rpc', 'https://remote.test/attachment', 'private.json', 'assets/unknown.js', 'assets/render.js?token=123', 'assets/icons.woff2?t=1&x=2']) {
      expect(await view.get(url)).toBeUndefined();
    }
    expect(await view.dispatch('fetch', { method: 'POST', url: `${scope}assets/app.js` })).toBeUndefined();
    expect(view.requests).toHaveLength(0);
  });

  for (const source of ['cache', 'network']) {
    test(`removes redirect metadata from ${source} navigation responses without losing HTML or headers`, async () => {
      const redirected = new Response('<!doctype html><title>Avi</title>', {
        headers: { 'Content-Type': 'text/html', 'Content-Security-Policy': "default-src 'self'" },
      });
      Object.defineProperty(redirected, 'redirected', { value: true });
      const view = worker({ networkResponse: redirected });
      if (source === 'cache') view.stored.set(scope, redirected);
      const response = await view.get('./', 'navigate');
      expect(response.redirected).toBe(false);
      expect(response.status).toBe(200);
      expect(response.headers.get('Content-Type')).toBe('text/html');
      expect(response.headers.get('Content-Security-Policy')).toBe("default-src 'self'");
      expect(await response.text()).toBe('<!doctype html><title>Avi</title>');
    });
  }

  test('manifest has stable relative identity and valid PNG icon dimensions', () => {
    const manifest = JSON.parse(readFileSync(new URL('../public/manifest.webmanifest', import.meta.url), 'utf8'));
    expect(manifest.id).toBe('./');
    expect(manifest.scope).toBe('./');
    expect(manifest.display).toBe('standalone');
    for (const icon of manifest.icons) {
      const bytes = readFileSync(new URL(`../public/${icon.src}`, import.meta.url));
      expect(`${bytes.readUInt32BE(16)}x${bytes.readUInt32BE(20)}`).toBe(icon.sizes);
    }
  });
});
