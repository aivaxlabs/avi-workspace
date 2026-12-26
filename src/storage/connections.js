import { normalizeServerUrl } from '../rpc/url.js';

const DATABASE_NAME = 'avi-workspace-connections';
const DATABASE_VERSION = 4;
const STORE_NAME = 'connections';
const SNAPSHOT_STORE = 'workspace-snapshots';
const SNAPSHOT_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
const SNAPSHOT_FIELDS = ['discovery', 'conversations', 'folders', 'bots', 'tags'];
const ALLOWED_FIELDS = new Set(['id', 'label', 'serverUrl', 'apiKey', 'createdAt', 'updatedAt']);

function openDatabase(indexedDB = globalThis.indexedDB) {
  if (!indexedDB) throw new Error('IndexedDB is unavailable in this browser.');
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DATABASE_NAME, DATABASE_VERSION);
    request.onupgradeneeded = () => {
      const database = request.result;
      if (!database.objectStoreNames.contains(STORE_NAME)) database.createObjectStore(STORE_NAME, { keyPath: 'id' });
      if (database.objectStoreNames.contains(SNAPSHOT_STORE)) database.deleteObjectStore(SNAPSHOT_STORE);
      database.createObjectStore(SNAPSHOT_STORE);
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('Could not open connection storage.'));
  });
}

function requestResult(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('Connection storage request failed.'));
  });
}

function transactionDone(transaction) {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = resolve;
    transaction.onabort = () => reject(transaction.error ?? new Error('Connection storage transaction aborted.'));
    transaction.onerror = () => reject(transaction.error ?? new Error('Connection storage transaction failed.'));
  });
}

export function sanitizeConnection(input, existing = null) {
  const unknown = Object.keys(input ?? {}).filter((key) => !ALLOWED_FIELDS.has(key));
  if (unknown.length) throw new Error(`Connection storage rejected unsupported fields: ${unknown.join(', ')}.`);
  const now = new Date().toISOString();
  const apiKey = String(input?.apiKey ?? existing?.apiKey ?? '').trim();
  if (!apiKey) throw new Error('API key is required.');
  const serverUrl = normalizeServerUrl(input?.serverUrl ?? existing?.serverUrl);
  return {
    id: String(input?.id || existing?.id || crypto.randomUUID()),
    label: String(input?.label ?? existing?.label ?? '').trim() || new URL(serverUrl).host,
    serverUrl,
    apiKey,
    createdAt: existing?.createdAt ?? input?.createdAt ?? now,
    updatedAt: now,
  };
}

export async function listConnections(indexedDB) {
  const database = await openDatabase(indexedDB);
  try {
    const records = await requestResult(database.transaction(STORE_NAME).objectStore(STORE_NAME).getAll());
    return records.sort((left, right) => left.label.localeCompare(right.label));
  } finally {
    database.close();
  }
}

export async function saveConnection(input, indexedDB) {
  const database = await openDatabase(indexedDB);
  try {
    const transaction = database.transaction([STORE_NAME, SNAPSHOT_STORE], 'readwrite');
    const connections = transaction.objectStore(STORE_NAME);
    const existing = input?.id != null ? await requestResult(connections.get(String(input.id))) : null;
    const record = sanitizeConnection(input, existing);
    if (existing && existing.id !== record.id) {
      connections.delete(existing.id);
      transaction.objectStore(SNAPSHOT_STORE).delete(existing.id);
    }
    connections.put(record);
    if (!sameAccount(existing, record)) transaction.objectStore(SNAPSHOT_STORE).delete(record.id);
    await transactionDone(transaction);
    return record;
  } finally {
    database.close();
  }
}

export async function deleteConnection(id, indexedDB) {
  const database = await openDatabase(indexedDB);
  try {
    const transaction = database.transaction([STORE_NAME, SNAPSHOT_STORE], 'readwrite');
    transaction.objectStore(STORE_NAME).delete(id);
    transaction.objectStore(SNAPSHOT_STORE).delete(id);
    await transactionDone(transaction);
  } finally {
    database.close();
  }
}

export function sameAccount(saved, connection) {
  return Boolean(saved) && saved.serverUrl === connection.serverUrl && saved.apiKey === connection.apiKey;
}

function scalarFields(source, fields) {
  const result = {};
  for (const field of fields) {
    const value = source?.[field];
    if (typeof value === 'string' || typeof value === 'boolean' || Number.isFinite(value)) result[field] = value;
  }
  return result;
}

function strings(values) {
  return Array.isArray(values) ? values.filter((value) => typeof value === 'string') : [];
}

function rows(values, fields) {
  if (!Array.isArray(values)) return [];
  return values.map((value) => scalarFields(value, fields));
}

function sidebarSnapshot({ discovery, conversations, folders, bots, tags }) {
  const threads = rows(conversations, [
    'id', 'title', 'model', 'projectPath', 'projectDisplayPath', 'createdBy', 'updatedAt', 'needsAttention', 'workStatus',
  ]);
  for (const [index, thread] of threads.entries()) {
    if (Array.isArray(conversations[index]?.tags)) thread.tags = strings(conversations[index].tags);
  }

  return {
    discovery: {
      ...scalarFields(discovery, ['appVersion']),
      versions: scalarFields(discovery?.versions, ['rpc']),
      methods: strings(discovery?.methods),
      profile: scalarFields(discovery?.profile, ['id', 'name', 'color']),
    },
    conversations: threads,
    folders: rows(folders, ['id', 'name', 'path', 'displayPath', 'isHome']),
    bots: rows(bots, ['id', 'name', 'conversationId', 'iconSeed', 'enabled', 'running', 'attentionCount']),
    tags: rows(tags, ['id', 'name', 'color']),
  };
}

export async function loadWorkspaceSnapshot({ id, serverUrl, apiKey }, indexedDB) {
  const database = await openDatabase(indexedDB);
  try {
    const transaction = database.transaction([STORE_NAME, SNAPSHOT_STORE]);
    const saved = await requestResult(transaction.objectStore(STORE_NAME).get(id));
    if (!sameAccount(saved, { serverUrl, apiKey })) return null;

    const record = await requestResult(transaction.objectStore(SNAPSHOT_STORE).get(id));
    if (!record?.data || !Number.isFinite(record.savedAt) || Date.now() - record.savedAt > SNAPSHOT_MAX_AGE_MS) return null;
    return sidebarSnapshot(record.data);
  } finally {
    database.close();
  }
}

export async function saveWorkspaceSnapshot({ id, serverUrl, apiKey }, session, indexedDB) {
  const data = sidebarSnapshot(session);
  const database = await openDatabase(indexedDB);
  try {
    const transaction = database.transaction([STORE_NAME, SNAPSHOT_STORE], 'readwrite');
    const saved = await requestResult(transaction.objectStore(STORE_NAME).get(id));
    if (!sameAccount(saved, { serverUrl, apiKey })) return;

    transaction.objectStore(SNAPSHOT_STORE).put({ savedAt: Date.now(), data }, id);
    await transactionDone(transaction);
  } finally {
    database.close();
  }
}

export const connectionStorageContract = Object.freeze({
  databaseName: DATABASE_NAME,
  storeName: STORE_NAME,
  allowedFields: Object.freeze([...ALLOWED_FIELDS]),
  snapshotStoreName: SNAPSHOT_STORE,
  snapshotFields: Object.freeze([...SNAPSHOT_FIELDS]),
});
