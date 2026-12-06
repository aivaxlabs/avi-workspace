import { afterEach, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import { Window } from 'happy-dom';
import { IDBFactory } from 'fake-indexeddb';
import { act } from 'preact/test-utils';
import { h, render } from 'preact';
import { FakeSocket as OrpcSocket, ORPC_PROTOCOL } from './orpc-test-helpers.js';
import { waitForCondition } from './dom-test-helpers.js';
let App;
beforeAll(async () => { ({ App } = await import('../src/App.jsx')); });
import { deleteConnection, listConnections, loadWorkspaceSnapshot, saveConnection, saveWorkspaceSnapshot } from '../src/storage/connections.js';

const window = new Window({ url: 'http://localhost/' });
Object.assign(globalThis, {
  window,
  document: window.document,
  navigator: window.navigator,
  HTMLElement: window.HTMLElement,
  Node: window.Node,
  requestAnimationFrame: (callback) => setTimeout(callback, 0),
  cancelAnimationFrame: clearTimeout,
  ResizeObserver: class { observe() {} unobserve() {} disconnect() {} },
});

const BASE_METHODS = ['rpc:discover', 'conversations:list', 'folders:list', 'conversations:create', 'models:list'];
const CONVERSATIONS = [{ id: 'thread-1', title: 'Existing', model: 'model:one', projectPath: 'C:\\Code\\avi' }];
const discoveryResult = () => ({ appVersion: '9.9.9', versions: { rpc: 1 }, methods: BASE_METHODS });

class FakeSocket extends OrpcSocket {
  static responder = null;

  constructor(url, protocols) {
    super(url, protocols);
    this.handshake = null;
  }

  onControl(request) {
    if (request.type === 'avi-remote-open') {
      this.handshake = request;
      this.url = `ws://local${request.path}`;
      queueMicrotask(() => {
        this.message({ type: 'avi-remote-ready', version: 3, protocol: ORPC_PROTOCOL });
        if (request.path.includes('/streams/')) this.message({ method: 'conversation:ready', params: {} });
      });
    }
  }

  async respond(socket, request) {
    try {
      const result = await (FakeSocket.responder ? FakeSocket.responder(this, request.method, request.json.params) : {});
      this.message({ id: request.id, result });
    } catch (error) {
      this.message({ id: request.id, error: { code: -32000, message: error.message } });
    }
  }
}

globalThis.WebSocket = FakeSocket;

function contextResult(socket) {
  const id = socket.url.split('/').at(-1) || 'thread-1';
  return {
    conversation: { id, title: 'Existing', model: 'model:one', projectPath: 'C:\\Code\\avi' },
    messages: [],
    messagePage: { cursor: null, hasMore: false },
    queue: { steer: [], queued: [] },
    run: { active: false, startedAt: null },
    approvals: [], questions: [], semaphoreWaits: [], tasks: [], sideChats: [], subagents: [], rubberDucks: [],
    composer: { permissionMode: 'approve_for_me', model: 'model:one', reasoningEffort: null, workMode: null, ultraMode: false, draftText: '', attachments: [] },
    contextUsage: { tokens: 100, limit: 1000 },
  };
}

function standardResponder(socket, method) {
  switch (method) {
    case 'rpc:discover': return socket.url.includes('/streams/') ? { versions: { rpc: 1 }, scope: 'conversation', methods: ['conversations:context', 'conversations:messages', 'composer-state:save', 'chat:send'] } : { ...discoveryResult(), scope: 'global' };
    case 'conversations:list': return CONVERSATIONS;
    case 'folders:list': return [];
    case 'conversations:create': return { conversation: { id: 'thread-2', title: 'Created', model: 'model:one' } };
    case 'conversations:context': return contextResult(socket);
    case 'conversations:messages': return { messages: [], messagePage: { cursor: null, hasMore: false } };
    case 'models:list': return { models: [{ id: 'model:one', name: 'One', reasoning: [] }], messageDeliveryMode: 'queue' };
    default: return {};
  }
}

function deferred() {
  let resolve;
  const promise = new Promise((res) => { resolve = res; });
  return { promise, resolve };
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
async function waitForDom(description, selector, timeoutMs = 5000) {
  const started = Date.now();
  while (!document.querySelector(selector)) {
    if (Date.now() - started > timeoutMs) throw new Error(`Timed out waiting for ${description} (${selector}).`);
    await act(async () => { await flush(); });
  }
}
const modelsRequested = () => FakeSocket.instances.reduce((count, socket) => count + socket.sent.filter((request) => request.method.replace('.', ':') === 'models:list').length, 0);
const buttonByText = (text) => [...document.querySelectorAll('button')].find((button) => button.textContent.trim() === text);

let root;
beforeEach(() => {
  globalThis.indexedDB = new IDBFactory();
  FakeSocket.instances.length = 0;
  FakeSocket.responder = standardResponder;
  document.body.replaceChildren();
  root = document.createElement('div');
  document.body.append(root);
});

afterEach(() => {
  act(() => render(null, root));
  document.body.replaceChildren();
  root = null;
});

async function renderApp() {
  act(() => render(h(App), root));
  for (let i = 0; i < 12; i += 1) await act(async () => { await flush(); });
}

async function openWorkspace() {
  act(() => buttonByText('Open workspace').click());
  await waitForDom('workspace selector', 'select[aria-label="Active Avi instance"]');
}

describe('App connections and workspace lifecycle', () => {
  test('tracks the visual viewport without relaying out pinch zoom and removes listeners on unmount', async () => {
    const original = Object.getOwnPropertyDescriptor(window, 'visualViewport');
    const viewport = new window.EventTarget();
    Object.assign(viewport, { height: window.innerHeight, offsetTop: 0, scale: 1 });
    Object.defineProperty(window, 'visualViewport', { configurable: true, value: viewport });
    const style = document.documentElement.style;
    try {
      await renderApp();
      expect(style.getPropertyValue('--app-height')).toBe('');
      const input = document.createElement('textarea');
      document.body.append(input);
      act(() => input.focus());
      expect(style.getPropertyValue('--app-height')).toBe(`${window.innerHeight}px`);
      viewport.height = window.innerHeight - 300;
      viewport.offsetTop = 24;
      act(() => viewport.dispatchEvent(new window.Event('resize')));
      expect(style.getPropertyValue('--app-height')).toBe(`${window.innerHeight - 300}px`);
      expect(style.getPropertyValue('--app-offset-top')).toBe('24px');
      expect(style.getPropertyValue('--keyboard-inset')).toBe('300px');
      viewport.offsetTop = 40;
      act(() => viewport.dispatchEvent(new window.Event('scroll')));
      expect(style.getPropertyValue('--app-offset-top')).toBe('40px');
      viewport.scale = 2;
      viewport.height = 200;
      act(() => viewport.dispatchEvent(new window.Event('resize')));
      expect(style.getPropertyValue('--app-height')).toBe(`${window.innerHeight - 300}px`);
      viewport.scale = 1;
      viewport.height = window.innerHeight;
      viewport.offsetTop = 0;
      act(() => window.dispatchEvent(new window.Event('resize')));
      expect(style.getPropertyValue('--app-height')).toBe(`${window.innerHeight}px`);
      expect(style.getPropertyValue('--app-offset-top')).toBe('0px');
      expect(style.getPropertyValue('--keyboard-inset')).toBe('0px');
      viewport.height = window.innerHeight - 48;
      act(() => input.blur());
      act(() => viewport.dispatchEvent(new window.Event('resize')));
      expect(style.getPropertyValue('--app-height')).toBe('');
      expect(style.getPropertyValue('--app-offset-top')).toBe('');
      expect(style.getPropertyValue('--keyboard-inset')).toBe('');
      input.remove();
      act(() => render(null, root));
      act(() => {
        viewport.dispatchEvent(new window.Event('resize'));
        viewport.dispatchEvent(new window.Event('scroll'));
        window.dispatchEvent(new window.Event('resize'));
      });
      expect(style.getPropertyValue('--app-height')).toBe('');
      expect(style.getPropertyValue('--app-offset-top')).toBe('');
      expect(style.getPropertyValue('--keyboard-inset')).toBe('');
    } finally {
      if (original) Object.defineProperty(window, 'visualViewport', original);
      else delete window.visualViewport;
    }
  });

  test('measures the keyboard inset against the full height when innerHeight shrinks with the keyboard', async () => {
    const original = Object.getOwnPropertyDescriptor(window, 'visualViewport');
    const originalInnerHeight = Object.getOwnPropertyDescriptor(window, 'innerHeight');
    const fullHeight = window.innerHeight;
    const viewport = new window.EventTarget();
    Object.assign(viewport, { height: fullHeight, offsetTop: 0, scale: 1 });
    Object.defineProperty(window, 'visualViewport', { configurable: true, value: viewport });
    const style = document.documentElement.style;
    const input = document.createElement('textarea');
    try {
      await renderApp();
      document.body.append(input);
      act(() => input.focus());
      Object.defineProperty(window, 'innerHeight', { configurable: true, value: fullHeight - 300 });
      viewport.height = fullHeight - 300;
      act(() => viewport.dispatchEvent(new window.Event('resize')));
      expect(style.getPropertyValue('--keyboard-inset')).toBe('300px');
    } finally {
      input.remove();
      act(() => render(null, root));
      if (originalInnerHeight) Object.defineProperty(window, 'innerHeight', originalInnerHeight);
      else delete window.innerHeight;
      if (original) Object.defineProperty(window, 'visualViewport', original);
      else delete window.visualViewport;
    }
  });

  test('account approval lists relay devices before opening independent global and conversation consumers', async () => {
    const originalFetch = globalThis.fetch;
    const tickets = [];
    globalThis.fetch = async (url, options) => {
      if (url.endsWith('/auth/login')) return Response.json({ data: { accessToken: 'account-token' } });
      if (url.endsWith('/tickets')) {
        tickets.push(options);
        return Response.json({ ticket: 'a'.repeat(64), expiresAt: Date.now() + 60000, protocol: 'avi-relay-v1', websocketUrl: 'wss://avi-relay.aivax.net/v1/relays/11111111-1111-1111-1111-111111111111/laptop/connect' }, { status: 201 });
      }
      return Response.json({ avis: [{ deviceId: 'laptop', name: 'Laptop', connectedAt: 1, expiresAt: Date.now() + 60000, consumers: 0 }] });
    };
    try {
      await renderApp();
      await act(async () => { buttonByText('Login with AIVAX').click(); await flush(); });
      await act(async () => { const input = document.querySelector('[name="loginKey"]'); input.value = 'login-key'; input.dispatchEvent(new window.Event('input', { bubbles: true })); });
      await act(async () => { document.querySelector('form').dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true })); });
      await waitForCondition('the relay device list', () => document.querySelector('.aivax-devices'));
      await act(async () => { document.querySelector('form').dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true })); });
      await waitForCondition('the approved relay device', () => buttonByText('Open workspace'));
      await act(async () => { buttonByText('Open workspace').click(); await flush(); });
      await waitForDom('workspace selector', 'select[aria-label="Active Avi instance"]');
      expect(document.querySelector('select[aria-label="Active Avi instance"]')).not.toBeNull();
      const global = FakeSocket.instances.find((socket) => socket.handshake?.path === '/rpc');
      expect(global.handshake).toEqual({ type: 'avi-remote-open', version: 3, protocol: ORPC_PROTOCOL, path: '/rpc' });
      const thread = [...document.querySelectorAll('button')].find((button) => button.textContent.includes('Existing'));
      expect(thread).toBeDefined();
      await act(async () => { thread.click(); await flush(); });
      const started = Date.now();
      while (!FakeSocket.instances.some((socket) => socket.handshake?.path === '/rpc/conversations/streams/thread-1' && socket.sent.some((request) => request.method.replace('.', ':') === 'conversations:context'))) {
        if (Date.now() - started > 2000) throw new Error('Timed out waiting for conversation context.');
        await act(async () => { await flush(); });
      }
      const stream = FakeSocket.instances.find((socket) => socket.handshake?.path === '/rpc/conversations/streams/thread-1');
      expect(stream).toBeDefined();
      expect(stream).not.toBe(global);
      expect(stream.sent.map((request) => request.method.replace('.', ':'))).toContain('conversations:context');
      expect(tickets).toHaveLength(2);
      expect(tickets.every((entry) => entry.headers.Authorization === 'Bearer account-token')).toBe(true);
      expect(await listConnections()).toEqual([]);
      await act(async () => { buttonByText('Connections').click(); await flush(); });
      const closingStarted = Date.now();
      while (global.readyState !== 3 || stream.readyState !== 3) {
        if (Date.now() - closingStarted > 2000) throw new Error('Timed out waiting for relay shutdown.');
        await act(async () => { await flush(); });
      }
      expect(global.readyState).toBe(3);
      expect(stream.readyState).toBe(3);
    } finally { globalThis.fetch = originalFetch; }
  });
  test('Retry revives both closed channels without replacing the composer or losing its draft', async () => {
    await saveConnection({ label: 'Local', serverUrl: 'http://localhost:18991', apiKey: 'key-1' }, globalThis.indexedDB);
    await renderApp();
    await openWorkspace();
    const firstStream = FakeSocket.instances.find((socket) => socket.url.includes('/streams/'));
    await act(async () => { firstStream.message({ method: 'conversation:ready', params: {} }); await flush(); });
    await waitForDom('composer', 'textarea');
    const textarea = document.querySelector('textarea');
    await act(async () => { textarea.value = 'Keep this local draft'; textarea.dispatchEvent(new window.Event('input', { bubbles: true })); await flush(); });
    const initial = [...FakeSocket.instances];
    await act(async () => {
      for (const socket of initial) if (socket.readyState === 1) socket.close(4003, 'Rejected');
      await flush();
    });
    expect(document.querySelector('textarea')).toBe(textarea);
    expect(document.querySelector('[role="status"].workspace-connection-alert')).toBeNull();
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 15_050)); });
    expect(document.querySelectorAll('[role="status"].workspace-connection-alert')).toHaveLength(1);
    expect(document.querySelector('.workspace-connection-alert').textContent).toContain('connection problems');
    await act(async () => { document.querySelector('[role="status"].workspace-connection-alert button').click(); await flush(); });
    for (let i = 0; i < 500 && document.querySelector('[role="status"].workspace-connection-alert'); i++) await act(async () => { await flush(); });
    expect(FakeSocket.instances.filter((socket) => !initial.includes(socket) && socket.readyState === 1)).toHaveLength(2);
    expect(document.querySelector('[role="status"].workspace-connection-alert')).toBeNull();
    expect(document.querySelector('textarea')).toBe(textarea);
    expect(textarea.value).toBe('Keep this local draft');
    expect(document.querySelector('textarea').closest('form').querySelector('[aria-label="Send"]').disabled).toBe(false);
  }, 25_000);

  test('opening survives an initial transient socket failure without another click', async () => {
    await saveConnection({ label: 'Local', serverUrl: 'http://localhost:18991', apiKey: 'key-1' }, globalThis.indexedDB);
    await renderApp();
    await act(async () => {
      buttonByText('Open workspace').click();
      FakeSocket.instances.at(-1).close(1006, 'Temporary network loss');
      await flush();
    });
    await waitForDom('workspace after automatic retry', 'select[aria-label="Active Avi instance"]');
    expect(FakeSocket.instances.length).toBeGreaterThanOrEqual(2);
    expect(document.querySelector('.workspace-connection-alert')).toBeNull();
  });

  test('initial automatic retries can be cancelled without deleting the saved connection', async () => {
    await saveConnection({ label: 'Local', serverUrl: 'http://localhost:18991', apiKey: 'key-1' }, globalThis.indexedDB);
    await renderApp();
    await act(async () => {
      buttonByText('Open workspace').click();
      FakeSocket.instances.at(-1).close(1006, 'Temporary network loss');
      await flush();
    });
    await act(async () => { buttonByText('Cancel').click(); await flush(); });
    const count = FakeSocket.instances.length;
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 1100)); });
    expect(FakeSocket.instances).toHaveLength(count);
    expect(document.querySelector('select[aria-label="Active Avi instance"]')).toBeNull();
    expect(await listConnections()).toHaveLength(1);
  });

  test('probing prefetches the sidebar and opening reuses the probe socket', async () => {
    await saveConnection({ label: 'Local', serverUrl: 'http://localhost:18991', apiKey: 'key-1' }, globalThis.indexedDB);
    await renderApp();
    expect(document.querySelector('.connection-status.online')).not.toBeNull();
    expect(FakeSocket.instances).toHaveLength(1);
    await waitForCondition('the probe prefetch', () => FakeSocket.instances[0].sent.length === 4);
    expect(FakeSocket.instances[0].sent.map((request) => request.method.replace('.', ':')).sort()).toEqual(['conversations:list', 'folders:list', 'models:list', 'rpc:discover']);
    expect(FakeSocket.instances[0].readyState).toBe(1);
    await openWorkspace();
    const globalSockets = FakeSocket.instances.filter((socket) => !socket.url.includes('/streams/'));
    expect(globalSockets).toHaveLength(1);
    expect(globalSockets[0].sent.filter((request) => request.method.replace('.', ':') === 'rpc:discover')).toHaveLength(1);
    expect(modelsRequested()).toBe(1);
  });

  test('shows important unread bot messages and refreshes the badge after marking the thread seen', async () => {
    await saveConnection({ label: 'Local', serverUrl: 'http://localhost:18991', apiKey: 'key-1' }, globalThis.indexedDB);
    const botThread = { id: 'bot-thread', title: 'Release bot', model: 'model:one' };
    let importantUnreadCount = 2;
    const seen = [];
    FakeSocket.responder = (socket, method, params) => {
      if (method === 'rpc:discover' && !socket.url.includes('/streams/')) {
        return { ...discoveryResult(), scope: 'global', methods: [...BASE_METHODS, 'bots:list', 'sidebar:mark-seen'] };
      }
      if (method === 'conversations:list') return [...CONVERSATIONS, botThread];
      if (method === 'bots:list') return { bots: [
        { id: 'release', name: 'Release bot', conversationId: botThread.id, attentionCount: 5, importantUnreadCount },
        { id: 'review', name: 'Review bot', importantUnreadCount: 1 },
        { id: 'monitor', name: 'Monitor bot', attentionCount: 3 },
      ] };
      if (method === 'sidebar:mark-seen') {
        seen.push(params.conversationId);
        if (params.conversationId === botThread.id) importantUnreadCount = 0;
        return { completedUnseenConversationIds: [] };
      }
      return standardResponder(socket, method);
    };

    await renderApp();
    await openWorkspace();
    const [release, review, monitor] = document.querySelectorAll('.bot-open');
    expect(release.querySelector('.bot-attention')?.textContent).toBe('2');
    expect(release.getAttribute('aria-label')).toContain('2 important unread messages');
    expect(review.querySelector('.bot-attention')?.textContent).toBe('1');
    expect(review.getAttribute('aria-label')).toEndWith(', 1 important unread message');
    expect(monitor.querySelector('.bot-attention')).toBeNull();

    act(() => release.click());
    await waitForCondition('the bot badge to clear after reading', () => release.querySelector('.bot-status') !== null);
    expect(seen).toContain(botThread.id);
    expect(release.querySelector('.bot-attention')).toBeNull();
    expect(release.getAttribute('aria-label')).toBe('Release bot — Active');
    expect(review.querySelector('.bot-attention')?.textContent).toBe('1');
  });

  test('reopening shows the saved sidebar snapshot before the connection is ready', async () => {
    await saveConnection({ label: 'Local', serverUrl: 'http://localhost:18991', apiKey: 'key-1' }, globalThis.indexedDB);
    await renderApp();
    await openWorkspace();
    const [connection] = await listConnections(globalThis.indexedDB);
    for (let index = 0; index < 50 && !await loadWorkspaceSnapshot(connection, globalThis.indexedDB); index += 1) await act(async () => { await flush(); });
    expect((await loadWorkspaceSnapshot(connection, globalThis.indexedDB)).conversations).toEqual(CONVERSATIONS);
    act(() => render(null, root));

    const hold = deferred();
    FakeSocket.responder = (socket, method) => method === 'rpc:discover' && !socket.url.includes('/streams/') ? hold.promise.then(() => standardResponder(socket, method)) : standardResponder(socket, method);
    FakeSocket.instances.length = 0;
    await renderApp();
    act(() => buttonByText('Open workspace')?.click());
    await waitForDom('cached workspace selector', 'select[aria-label="Active Avi instance"]');
    expect(document.body.textContent).toContain('Existing');
    hold.resolve();
    await waitForCondition('the cached session to refresh', () => FakeSocket.instances.some((socket) => socket.sent.some((request) => request.method.replace('.', ':') === 'conversations:list')));
  });

  test('deleting a connection removes its saved snapshot', async () => {
    const saved = await saveConnection({ label: 'Local', serverUrl: 'http://localhost:18991', apiKey: 'key-1' }, globalThis.indexedDB);
    await saveWorkspaceSnapshot(saved, { conversations: CONVERSATIONS, discovery: discoveryResult() }, globalThis.indexedDB);
    expect((await loadWorkspaceSnapshot(saved, globalThis.indexedDB)).conversations).toEqual(CONVERSATIONS);
    expect(await loadWorkspaceSnapshot({ ...saved, serverUrl: 'http://localhost:1/' }, globalThis.indexedDB)).toBeNull();
    await deleteConnection(saved.id, globalThis.indexedDB);
    expect(await loadWorkspaceSnapshot(saved, globalThis.indexedDB)).toBeNull();
  });

  test('opening a workspace loads the model catalog exactly once and selects the connection', async () => {
    const saved = await saveConnection({ label: 'Local', serverUrl: 'http://localhost:18991', apiKey: 'key-1' }, globalThis.indexedDB);
    await renderApp();
    await openWorkspace();
    const select = document.querySelector('select[aria-label="Active Avi instance"]');
    expect(select).not.toBeNull();
    expect(select.value).toBe(saved.id);
    expect(select.disabled).toBe(false);
    expect(modelsRequested()).toBe(1);
  });

  test('opening shows busy feedback until the workspace is ready', async () => {
    await saveConnection({ label: 'Local', serverUrl: 'http://localhost:18991', apiKey: 'key-1' }, globalThis.indexedDB);
    const hold = deferred();
    let discovers = 0;
    FakeSocket.responder = (socket, method) => {
      if (method === 'rpc:discover' && (discovers += 1) >= 2) return hold.promise;
      return standardResponder(socket, method);
    };
    await renderApp();
    await act(async () => { buttonByText('Open workspace').click(); await flush(); });
    const openButton = buttonByText('Opening...');
    expect(openButton).not.toBeNull();
    expect(openButton.disabled).toBe(true);
    await act(async () => { hold.resolve(discoveryResult()); });
    await waitForDom('workspace selector', 'select[aria-label="Active Avi instance"]');
    expect(document.querySelector('select[aria-label="Active Avi instance"]')).not.toBeNull();
    expect(modelsRequested()).toBe(1);
  });

  test('workspace refreshes do not reload the model catalog', async () => {
    await saveConnection({ label: 'Local', serverUrl: 'http://localhost:18991', apiKey: 'key-1' }, globalThis.indexedDB);
    await renderApp();
    await openWorkspace();
    const newChat = document.querySelector('.folder-new-chat');
    expect(newChat).not.toBeNull();
    await act(async () => { newChat.click(); await flush(); await flush(); });
    for (let i = 0; i < 100 && modelsRequested() < 2; i += 1) await act(async () => { await flush(); });
    expect(modelsRequested()).toBe(2);
    for (let i = 0; i < 10 && !FakeSocket.instances.some((socket) => socket.sent.some((request) => request.method.replace('.', ':') === 'conversations:create')); i += 1) await act(async () => { await flush(); });
    expect(FakeSocket.instances.some((socket) => socket.sent.some((request) => request.method.replace('.', ':') === 'conversations:create'))).toBe(true);
  });

  test.each(['model:two', 'model:removed'])('new chat uses the last available model (%s)', async (lastModel) => {
    await saveConnection({ label: 'Local', serverUrl: 'http://localhost:18991', apiKey: 'key-1' }, globalThis.indexedDB);
    let created;
    FakeSocket.responder = (socket, method, params) => {
      if (method === 'models:list') return {
        models: [{ id: 'model:one', name: 'One', reasoning: [] }, { id: 'model:two', name: 'Two', reasoning: [] }],
        lastModel,
        messageDeliveryMode: 'queue',
      };
      if (method === 'conversations:create') created = params;
      return standardResponder(socket, method);
    };
    await renderApp();
    await openWorkspace();
    await act(async () => { document.querySelector('.folder-new-chat').click(); await flush(); await flush(); });
    for (let i = 0; i < 10 && !created; i += 1) await act(async () => { await flush(); });
    expect(created.model).toBe(lastModel === 'model:two' ? 'model:two' : 'model:one');
    expect(modelsRequested()).toBe(2);
  });

  test('new chat reads a model preference changed after opening the workspace', async () => {
    await saveConnection({ label: 'Local', serverUrl: 'http://localhost:18991', apiKey: 'key-1' }, globalThis.indexedDB);
    let lastModel = 'model:one';
    let created;
    FakeSocket.responder = (socket, method, params) => {
      if (method === 'models:list') return {
        models: [{ id: 'model:one', name: 'One', reasoning: [] }, { id: 'model:two', name: 'Two', reasoning: [] }],
        lastModel,
        messageDeliveryMode: 'queue',
      };
      if (method === 'conversations:create') created = params;
      return standardResponder(socket, method);
    };
    await renderApp();
    await openWorkspace();
    lastModel = 'model:two';
    await act(async () => { document.querySelector('.folder-new-chat').click(); await flush(); await flush(); });
    for (let i = 0; i < 10 && !created; i += 1) await act(async () => { await flush(); });
    expect(created.model).toBe('model:two');
  });

  test('exiting during an in-flight refresh leaves the workspace closed', async () => {
    await saveConnection({ label: 'Local', serverUrl: 'http://localhost:18991', apiKey: 'key-1' }, globalThis.indexedDB);
    const hold = deferred();
    let folders = 0;
    FakeSocket.responder = (socket, method) => {
      if (method === 'folders:list' && (folders += 1) >= 2) return hold.promise;
      return standardResponder(socket, method);
    };
    await renderApp();
    await openWorkspace();
    await act(async () => { document.querySelector('.folder-new-chat').click(); await flush(); });
    await act(async () => { buttonByText('Connections').click(); await flush(); });
    hold.resolve([]);
    await act(async () => { await flush(); await flush(); });
    expect(document.querySelector('.connections-page')).not.toBeNull();
    expect(document.querySelector('select[aria-label="Active Avi instance"]')).toBeNull();
  });

  test('the latest connect wins and the obsolete attempt is closed', async () => {
    const beta = await saveConnection({ label: 'Beta', serverUrl: 'http://localhost:18992', apiKey: 'key-2' }, globalThis.indexedDB);
    await saveConnection({ label: 'Alpha', serverUrl: 'http://localhost:18991', apiKey: 'key-1' }, globalThis.indexedDB);
    const hold = deferred();
    FakeSocket.responder = (socket, method) => {
      if (method === 'conversations:list' && socket.url.includes('18991')) return hold.promise.then(() => CONVERSATIONS);
      return standardResponder(socket, method);
    };
    await renderApp();
    const alphaButton = buttonByText('Open workspace');
    const betaButton = [...document.querySelectorAll('article.connection-card')]
      .find((card) => card.textContent.includes('Beta'))
      .querySelector('footer button.primary');
    await act(async () => {
      alphaButton.click();
      betaButton.click();
      await flush(); await flush();
    });
    hold.resolve();
    await waitForDom('workspace selector', 'select[aria-label="Active Avi instance"]');
    const select = document.querySelector('select[aria-label="Active Avi instance"]');
    expect(select).not.toBeNull();
    expect(select.value).toBe(beta.id);
    for (const socket of FakeSocket.instances.filter((item) => item.url.includes('18991'))) {
      expect(socket.readyState).toBe(3);
    }
    const betaSocket = FakeSocket.instances.find((socket) => socket.url.endsWith('18992/rpc') && socket.readyState === 1);
    expect(betaSocket.sent.filter((request) => request.method === 'models:list')).toHaveLength(1);
  });
});
