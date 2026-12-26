import { beforeEach, describe, expect, test } from 'bun:test';
import { IDBFactory } from 'fake-indexeddb';
import {
  connectionStorageContract, deleteConnection, listConnections, loadWorkspaceSnapshot,
  sanitizeConnection, saveConnection, saveWorkspaceSnapshot,
} from '../src/storage/connections.js';

let indexedDB;
beforeEach(() => { indexedDB = new IDBFactory(); });

const { databaseName, storeName, snapshotStoreName } = connectionStorageContract;
const local = { serverUrl: 'localhost', apiKey: 'test-only-key' };

function result(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function rawSnapshots() {
  const database = await result(indexedDB.open(databaseName));
  try {
    return await result(database.transaction(snapshotStoreName).objectStore(snapshotStoreName).getAll());
  } finally {
    database.close();
  }
}

describe('sidebar snapshots', () => {
  test('only writes display metadata even when listings include private content', async () => {
    const saved = await saveConnection(local, indexedDB);
    const messages = [{ text: 'private', attachments: ['private'] }];
    const conversation = { id: 'one', title: 'Chat', model: 'model:one', projectPath: '/project' };
    await saveWorkspaceSnapshot(saved, {
      discovery: {
        versions: { rpc: 1 },
        methods: ['rpc:discover', { messages }],
        profile: { name: 'Profile', messages },
      },
      conversations: [{ ...conversation, messages, composer: 'private', workStatus: { messages }, tags: ['tag', { messages }] }],
      bots: [{
        id: 'bot',
        name: 'Bot',
        instructions: 'private',
        conversation: { messages },
        routines: [{ prompt: 'private' }],
        data: 'private',
      }],
      folders: [{ path: '/project', messages }],
      tags: [{ id: 'tag', messages }],
      models: [{ messages }],
      sidebarStatus: { messages },
    }, indexedDB);

    const [record] = await rawSnapshots();
    expect(JSON.stringify(record)).not.toContain(saved.apiKey);
    expect(record.data).toEqual({
      discovery: {
        versions: { rpc: 1 },
        methods: ['rpc:discover'],
        profile: { name: 'Profile' },
      },
      conversations: [{ ...conversation, tags: ['tag'] }],
      bots: [{ id: 'bot', name: 'Bot' }],
      folders: [{ path: '/project' }],
      tags: [{ id: 'tag' }],
    });
    expect(await loadWorkspaceSnapshot(saved, indexedDB)).toEqual(record.data);
  });

  test('upgrading version 3 purges snapshots but keeps connections', async () => {
    const saved = sanitizeConnection(local);
    const request = indexedDB.open(databaseName, 3);
    request.onupgradeneeded = () => {
      request.result.createObjectStore(storeName, { keyPath: 'id' }).put(saved);
      request.result.createObjectStore(snapshotStoreName).put({
        serverUrl: saved.serverUrl,
        savedAt: Date.now(),
        data: { messages: ['private'] },
      }, saved.id);
    };
    (await result(request)).close();
    expect(await listConnections(indexedDB)).toEqual([saved]);
    expect(await rawSnapshots()).toEqual([]);
  });

  for (const change of [{ serverUrl: 'localhost:8888' }, { apiKey: 'replacement' }]) {
    test(`invalidates on ${Object.keys(change)[0]} change and rejects late writes`, async () => {
      const saved = await saveConnection(local, indexedDB);
      const old = { conversations: [{ id: 'old' }] };
      await saveWorkspaceSnapshot(saved, old, indexedDB);
      const renamed = await saveConnection({ ...saved, label: 'Home' }, indexedDB);
      expect((await loadWorkspaceSnapshot(renamed, indexedDB)).conversations).toEqual(old.conversations);

      const current = await saveConnection({ ...renamed, ...change }, indexedDB);
      expect(await rawSnapshots()).toEqual([]);
      const fresh = { conversations: [{ id: 'new' }] };
      await saveWorkspaceSnapshot(current, fresh, indexedDB);
      await saveWorkspaceSnapshot(saved, old, indexedDB);
      expect(await loadWorkspaceSnapshot(saved, indexedDB)).toBeNull();
      expect((await loadWorkspaceSnapshot(current, indexedDB)).conversations).toEqual(fresh.conversations);

      await deleteConnection(current.id, indexedDB);
      await saveWorkspaceSnapshot(current, fresh, indexedDB);
      expect(await rawSnapshots()).toEqual([]);
    });
  }
});

describe('connection-only IndexedDB storage', () => {
  test('stores and updates only connection records', async () => {
    const saved = await saveConnection({ label: 'Local', serverUrl: 'localhost:7788/', apiKey: 'secret' }, indexedDB);
    expect(saved.serverUrl).toBe('http://localhost:7788');
    expect(await listConnections(indexedDB)).toEqual([saved]);
    const updated = await saveConnection({ ...saved, label: 'Workstation' }, indexedDB);
    expect(updated.label).toBe('Workstation');
    expect(updated.createdAt).toBe(saved.createdAt);
    await deleteConnection(saved.id, indexedDB);
    expect(await listConnections(indexedDB)).toEqual([]);
  });

  test('rejects drafts, layout, theme, active state, caches, and remote data', () => {
    for (const field of ['draftText', 'sidebarWidth', 'theme', 'activeConversationId', 'messages', 'cache']) {
      expect(() => sanitizeConnection({ label: 'Bad', serverUrl: 'localhost', apiKey: 'key', [field]: true })).toThrow('unsupported fields');
    }
    expect(connectionStorageContract.allowedFields).toEqual(['id', 'label', 'serverUrl', 'apiKey', 'createdAt', 'updatedAt']);
  });
});
