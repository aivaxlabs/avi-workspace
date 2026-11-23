import { useEffect, useRef, useState } from 'preact/hooks';
import { ConnectionsPage } from './components/ConnectionsPage.jsx';
import { WorkspacePage } from './components/WorkspacePage.jsx';
import { METHODS, normalizeModelsResult, readProfile, supportsMethod, validateDiscovery } from './rpc/contracts.js';
import { RpcClient } from './rpc/client.js';
import { toWebSocketUrl } from './rpc/url.js';
import { listConnections, loadWorkspaceSnapshot, saveWorkspaceSnapshot } from './storage/connections.js';

const INITIAL_LOAD_TIMEOUT_MS = 30_000;
const SNAPSHOT_SAVE_INTERVAL_MS = 30_000;

async function loadWorkspaceState(client, discovery, includeModels = false, options = undefined) {
  const [conversations, folders, botsResult, tagsResult, sidebarStatus, modelCatalog] = await Promise.all([
    client.request(METHODS.listConversations, undefined, options),
    client.request(METHODS.listFolders, undefined, options),
    supportsMethod(discovery, METHODS.listBots) ? client.request(METHODS.listBots, { includeData: false }, options) : null,
    supportsMethod(discovery, METHODS.listTags) ? client.request(METHODS.listTags, undefined, options) : null,
    supportsMethod(discovery, METHODS.sidebarStatus) ? client.request(METHODS.sidebarStatus, undefined, options) : null,
    includeModels ? client.request(METHODS.models, undefined, options).then(normalizeModelsResult) : null,
  ]);
  return {
    conversations, folders,
    bots: botsResult?.bots ?? [],
    schedulerSnooze: botsResult?.schedulerSnooze ?? { active: false, mode: null, until: null },
    tags: tagsResult?.tags ?? [],
    sidebarStatus: sidebarStatus ?? {
      runningConversationIds: [], approvalPendingConversationIds: [], inputPendingConversationIds: [],
      semaphoreWaitingConversationIds: [], completedUnseenConversationIds: [],
    },
    ...(modelCatalog ? { models: modelCatalog.models, lastModel: modelCatalog.lastModel, intelligenceLevels: modelCatalog.defaultModels?.intelligence?.levels ?? [], messageDeliveryMode: modelCatalog.messageDeliveryMode } : {}),
  };
}

export function App() {
  const [statuses, setStatuses] = useState({});
  const [session, setSession] = useState(null);
  const [connections, setConnections] = useState([]);
  const [switchingConnectionId, setSwitchingConnectionId] = useState(null);
  const [refreshError, setRefreshError] = useState('');
  const sessionRef = useRef(null);
  const attempt = useRef(0);
  const pendingClient = useRef(null);
  const probes = useRef(new Map());
  const workspaceMemory = useRef(new Map());

  useEffect(() => {
    const viewport = window.visualViewport;
    if (!viewport) return;
    const style = document.documentElement.style;
    let fullHeight = { width: 0, height: 0 };
    const syncViewport = () => {
      if (viewport.scale !== 1) return;
      if (fullHeight.width !== window.innerWidth) fullHeight = { width: window.innerWidth, height: 0 };
      fullHeight.height = Math.max(fullHeight.height, window.innerHeight);
      if (!document.activeElement?.matches('input, textarea, [contenteditable="true"]')) {
        for (const property of ['--app-height', '--app-offset-top', '--keyboard-inset']) style.removeProperty(property);
        return;
      }
      style.setProperty('--app-height', `${viewport.height}px`);
      style.setProperty('--app-offset-top', `${viewport.offsetTop}px`);
      style.setProperty('--keyboard-inset', `${Math.max(0, fullHeight.height - viewport.height)}px`);
    };
    syncViewport();
    viewport.addEventListener('resize', syncViewport);
    viewport.addEventListener('scroll', syncViewport);
    window.addEventListener('resize', syncViewport);
    document.addEventListener('focusin', syncViewport);
    document.addEventListener('focusout', syncViewport);
    return () => {
      viewport.removeEventListener('resize', syncViewport);
      viewport.removeEventListener('scroll', syncViewport);
      window.removeEventListener('resize', syncViewport);
      document.removeEventListener('focusin', syncViewport);
      document.removeEventListener('focusout', syncViewport);
      for (const property of ['--app-height', '--app-offset-top', '--keyboard-inset']) style.removeProperty(property);
    };
  }, []);

  function persistSnapshot(current) {
    if (Date.now() - current.snapshotSavedAt < SNAPSHOT_SAVE_INTERVAL_MS) return;
    current.snapshotSavedAt = Date.now();
    saveWorkspaceSnapshot(current.connection, current).catch(() => {});
  }

  async function check(connection) {
    probes.current.get(connection.id)?.client.close();
    const client = new RpcClient({ url: toWebSocketUrl(connection.serverUrl), apiKey: connection.apiKey, reconnect: false, timeoutMs: 8_000 });
    const probe = { client, discovery: null, prefetch: null };
    probes.current.set(connection.id, probe);
    setStatuses((current) => ({ ...current, [connection.id]: { status: 'checking', detail: 'Checking RPC API...' } }));
    try {
      await client.connect();
      const discovery = validateDiscovery(await client.request(METHODS.discover));
      if (probes.current.get(connection.id) !== probe) return;
      probe.discovery = discovery;
      probe.prefetch = loadWorkspaceState(client, discovery, true).catch(() => null);
      const profile = readProfile(discovery);
      setStatuses((current) => ({ ...current, [connection.id]: { status: 'online', detail: `Avi ${discovery.appVersion}${profile ? ` · Profile ${profile.name}` : ''} · RPC v${discovery.apiVersion}` } }));
    } catch (error) {
      if (probes.current.get(connection.id) === probe) {
        probes.current.delete(connection.id);
        setStatuses((current) => ({ ...current, [connection.id]: { status: 'offline', detail: error.message } }));
      }
      client.close();
    }
  }

  function takeProbe(connectionId) {
    const probe = probes.current.get(connectionId);
    probes.current.delete(connectionId);
    for (const other of probes.current.values()) other.client.close();
    probes.current.clear();
    if (probe?.prefetch && !probe.client.closed && probe.client.status.status === 'online') return probe;
    probe?.client.close();
    return null;
  }

  async function openSession(token, connection, client, data, availableConnections, cached) {
    const saved = await listConnections();
    if (token !== attempt.current) return null;
    const previous = sessionRef.current;
    const next = {
      connection, client, ...data,
      pendingConversations: new Map(), refreshing: null, refreshFailures: 0, snapshotSavedAt: 0,
      needsDiscovery: cached,
      connectionStatus: cached ? { status: 'checking', error: null, problem: false } : { status: 'online' },
    };
    sessionRef.current = next;
    client.addEventListener('status', (event) => {
      if (sessionRef.current !== next) return;
      next.connectionStatus = event.detail;
      if (event.detail.status !== 'online') next.needsDiscovery = true;
      setSession({ ...next });
      if (event.detail.status === 'online') refresh().catch(() => {});
    });
    const remotes = availableConnections.filter((item) => item.relay);
    if (connection.relay && !remotes.some((item) => item.id === connection.id)) remotes.push(connection);
    setConnections([...saved, ...remotes]);
    setSession({ ...next });
    if (previous?.client !== client) previous?.client.close();
    if (previous?.connection.relay) workspaceMemory.current.delete(previous.connection.id);
    return next;
  }

  async function refresh(createdConversation = null) {
    const current = sessionRef.current;
    if (!current) return;
    if (createdConversation) current.pendingConversations.set(createdConversation.id, createdConversation);
    if (current.refreshing) {
      await current.refreshing;
      if (createdConversation && sessionRef.current === current) return refresh();
      return;
    }
    const pending = (async () => {
      if (current.client.closed || current.client.status.status !== 'online') return;
      const needsDiscovery = current.needsDiscovery;
      const discovery = needsDiscovery ? validateDiscovery(await current.client.request(METHODS.discover)) : current.discovery;
      const data = await loadWorkspaceState(current.client, discovery, needsDiscovery);
      if (sessionRef.current !== current || current.client.closed) return;
      const listed = new Set(data.conversations.map((item) => item.id));
      for (const id of listed) current.pendingConversations.delete(id);
      Object.assign(current, data, { discovery, needsDiscovery: false, conversations: [...current.pendingConversations.values(), ...data.conversations] });
      setSession({ ...current });
      persistSnapshot(current);
      current.refreshFailures = 0;
      setRefreshError('');
    })();
    current.refreshing = pending;
    try { await pending; }
    catch (error) {
      if (sessionRef.current === current && ++current.refreshFailures >= 3) setRefreshError('We are having connection problems. Your work is still here.');
      throw error;
    }
    finally { if (current.refreshing === pending) current.refreshing = null; }
  }

  async function enter(connection, availableConnections = connections) {
    if (sessionRef.current?.connection.id === connection.id && !pendingClient.current) return;
    const token = ++attempt.current;
    pendingClient.current?.close();
    const probe = connection.relay ? null : takeProbe(connection.id);
    const client = probe?.client ?? new RpcClient({ url: connection.relay ? undefined : toWebSocketUrl(connection.serverUrl), relay: connection.relay, apiKey: connection.apiKey, timeoutMs: 8_000 });
    client.reconnect = true;
    pendingClient.current = client;
    setSwitchingConnectionId(connection.id);
    setRefreshError('');
    client.addEventListener('status', (event) => {
      if (pendingClient.current === client) setStatuses((current) => ({ ...current, [connection.id]: { ...event.detail, detail: event.detail.problem ? 'We are having connection problems. Retrying...' : 'Connecting...' } }));
    });
    try {
      let discovery = probe?.discovery;
      let data = await probe?.prefetch;
      if (!data) {
        const cached = probe ? null : await loadWorkspaceSnapshot(connection)
          .then((snapshot) => snapshot && { ...snapshot, discovery: validateDiscovery(snapshot.discovery) })
          .catch(() => null);
        if (token !== attempt.current) { client.close(); return; }
        if (cached) {
          if (!await openSession(token, connection, client, cached, availableConnections, true)) { client.close(); return; }
          client.connectUntilReady().catch(() => {});
          return;
        }
        await client.connectUntilReady();
      }
      while (!data && token === attempt.current) {
        try {
          discovery = validateDiscovery(await client.request(METHODS.discover, undefined, { timeoutMs: INITIAL_LOAD_TIMEOUT_MS }));
          data = await loadWorkspaceState(client, discovery, true, { timeoutMs: INITIAL_LOAD_TIMEOUT_MS });
          break;
        } catch (error) {
          if (client.closed || !['INCOMPLETE', 'CANCELLED'].includes(error.code)) throw error;
          await client.connectUntilReady();
        }
      }
      const opened = await openSession(token, connection, client, { discovery, ...data }, availableConnections, false);
      if (!opened) { client.close(); return; }
      persistSnapshot(opened);
    } catch (error) {
      client.close();
      if (token !== attempt.current) return;
      setStatuses((current) => ({ ...current, [connection.id]: { status: 'offline', detail: error.message } }));
      if (sessionRef.current) setRefreshError(`Could not open ${connection.label}: ${error.message}`);
    } finally {
      if (token === attempt.current) { pendingClient.current = null; setSwitchingConnectionId(null); }
    }
  }

  async function reconnect() {
    const current = sessionRef.current;
    if (!current) return;
    await current.client.connectUntilReady({ timeoutMs: 15_000 });
    if (sessionRef.current === current) {
      current.needsDiscovery = true;
      await refresh();
    }
  }

  useEffect(() => {
    const resume = () => {
      if (document.visibilityState === 'hidden') return;
      const current = sessionRef.current;
      if (current && !current.client.closed) current.client.resume().then(() => refresh()).catch(() => {});
    };
    window.addEventListener('online', resume);
    window.addEventListener('pageshow', resume);
    document.addEventListener('visibilitychange', resume);
    return () => {
      window.removeEventListener('online', resume);
      window.removeEventListener('pageshow', resume);
      document.removeEventListener('visibilitychange', resume);
    };
  }, []);

  useEffect(() => {
    if (!session) return;
    const timer = setInterval(() => refresh().catch(() => {}), 5_000);
    return () => clearInterval(timer);
  }, [session?.connection.id]);
  useEffect(() => () => {
    attempt.current += 1;
    pendingClient.current?.close();
    const current = sessionRef.current;
    sessionRef.current = null;
    current?.client.close();
    for (const probe of probes.current.values()) probe.client.close();
    probes.current.clear();
  }, []);

  function exit() {
    attempt.current += 1;
    pendingClient.current?.close();
    pendingClient.current = null;
    const current = sessionRef.current;
    sessionRef.current = null;
    current?.client.close();
    if (current?.connection.relay) workspaceMemory.current.delete(current.connection.id);
    setSession(null);
    setConnections([]);
    setSwitchingConnectionId(null);
    setRefreshError('');
  }

  return session
    ? <WorkspacePage key={session.connection.id} {...session} globalClient={session.client} connections={connections} onSwitchConnection={enter} connectionStatus={session.connectionStatus} refreshError={refreshError} switchingConnectionId={switchingConnectionId} workspaceMemory={workspaceMemory.current} onRefresh={refresh} onReconnect={reconnect} onExit={exit} />
    : <ConnectionsPage statuses={statuses} openingId={switchingConnectionId} onCheck={check} onEnter={enter} onCancelOpen={exit} />;
}
