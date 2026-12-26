import { useEffect, useRef, useState } from 'preact/hooks';
import { ConnectionsPage } from './components/ConnectionsPage.jsx';
import { METHODS, validateDiscovery } from './rpc/contracts.js';
import { RpcClient } from './rpc/client.js';
import { toWebSocketUrl } from './rpc/url.js';
import { loadWorkspaceState } from './rpc/workspace.js';
import { listConnections, loadWorkspaceSnapshot, sameAccount, saveWorkspaceSnapshot } from './storage/connections.js';
import { useInstanceChecks } from './useInstanceChecks.js';

const INITIAL_LOAD = { timeoutMs: 30_000 };
const SNAPSHOT_INTERVAL = 30_000;

function useKeyboardViewport() {
  useEffect(() => {
    const viewport = window.visualViewport;
    if (!viewport) return;
    const style = document.documentElement.style;
    let fullHeight = { width: 0, height: 0 };
    function reset() {
      for (const property of ['--app-height', '--app-offset-top', '--keyboard-inset']) style.removeProperty(property);
    }
    function sync() {
      if (viewport.scale !== 1) return;
      if (fullHeight.width !== window.innerWidth) fullHeight = { width: window.innerWidth, height: 0 };
      fullHeight.height = Math.max(fullHeight.height, window.innerHeight);
      if (!document.activeElement?.matches('input, textarea, [contenteditable="true"]')) return reset();
      style.setProperty('--app-height', `${viewport.height}px`);
      style.setProperty('--app-offset-top', `${viewport.offsetTop}px`);
      style.setProperty('--keyboard-inset', `${Math.max(0, fullHeight.height - viewport.height)}px`);
    }
    sync();
    viewport.addEventListener('resize', sync);
    viewport.addEventListener('scroll', sync);
    window.addEventListener('resize', sync);
    document.addEventListener('focusin', sync);
    document.addEventListener('focusout', sync);
    return () => {
      viewport.removeEventListener('resize', sync);
      viewport.removeEventListener('scroll', sync);
      window.removeEventListener('resize', sync);
      document.removeEventListener('focusin', sync);
      document.removeEventListener('focusout', sync);
      reset();
    };
  }, []);
}

function persistSnapshot(current) {
  if (Date.now() - current.savedAt < SNAPSHOT_INTERVAL) return;
  current.savedAt = Date.now();
  saveWorkspaceSnapshot(current.connection, current.data).catch(() => { current.savedAt = 0; });
}

async function initialData(client, connection, probe) {
  if (probe) {
    const data = await probe.prefetch;
    if (data && client.status.status === 'online') return { ...data, discovery: probe.discovery };
  } else {
    const snapshot = await loadWorkspaceSnapshot(connection)
      .then((cached) => cached && { ...cached, discovery: validateDiscovery(cached.discovery) })
      .catch(() => null);
    if (snapshot) return { ...snapshot, models: [], intelligenceLevels: [], sidebarStatus: {}, cached: true };
  }
  while (!client.closed) {
    await client.connectUntilReady();
    try {
      const discovery = validateDiscovery(await client.request(METHODS.discover, undefined, INITIAL_LOAD));
      const data = await loadWorkspaceState(client, discovery, true, INITIAL_LOAD);
      return { ...data, discovery };
    } catch (error) {
      if (!['INCOMPLETE', 'CANCELLED'].includes(error.code)) throw error;
    }
  }
  throw new Error('Connection closed');
}

export function App() {
  useKeyboardViewport();
  const checks = useInstanceChecks();
  const memory = useRef(new Map()).current;
  const active = useRef(null);
  const pending = useRef(null);
  const [openingId, setOpeningId] = useState(null);
  const [session, setSession] = useState(null);
  const [error, setError] = useState('');

  function publish(current) {
    if (active.current === current) setSession({ ...current });
  }

  async function refresh(current, created) {
    if (!current || current !== active.current) return;
    if (created) current.created.set(created.id, created);
    if (current.refreshing) {
      await current.refreshing;
      if (created || current.needsDiscovery) return refresh(current);
      return;
    }
    const { client } = current;
    if (client.closed || client.status.status !== 'online') return;
    const socket = client.socket;
    const discover = current.needsDiscovery;
    current.refreshing = (async () => {
      const discovery = discover ? validateDiscovery(await client.request(METHODS.discover)) : current.data.discovery;
      const data = await loadWorkspaceState(client, discovery, discover);
      if (current !== active.current || socket !== client.socket || client.closed) return;
      for (const item of data.conversations) current.created.delete(item.id);
      current.data = {
        ...current.data,
        ...data,
        discovery,
        cached: false,
        conversations: [...current.created.values(), ...data.conversations],
      };
      current.failures = 0;
      current.needsDiscovery = false;
      publish(current);
      persistSnapshot(current);
    })();
    try {
      await current.refreshing;
    } catch (failure) {
      current.failures++;
      publish(current);
      throw failure;
    } finally {
      current.refreshing = null;
    }
  }

  function cancel() {
    const client = pending.current;
    pending.current = null;
    client?.close();
    setOpeningId(null);
  }

  function exit() {
    cancel();
    const current = active.current;
    active.current = null;
    current?.client.close();
    setSession(null);
    setError('');
  }

  async function enter(connection, attentionId = null) {
    if (active.current?.connection.id === connection.id) return cancel();
    cancel();
    const probe = checks.take(connection);
    checks.stop();
    const client = probe?.client ?? new RpcClient({
      url: toWebSocketUrl(connection.serverUrl),
      apiKey: connection.apiKey,
      timeoutMs: 8_000,
    });
    client.reconnect = true;
    pending.current = client;
    setOpeningId(connection.id);
    setError('');
    try {
      const [data, { WorkspacePage }] = await Promise.all([
        initialData(client, connection, probe),
        import('./components/WorkspacePage.jsx'),
      ]);
      const connections = await listConnections();
      if (pending.current !== client) return;
      const saved = connections.find((item) => item.id === connection.id);
      if (!sameAccount(saved, connection)) {
        throw new Error('The saved connection changed. Reopen Connections.');
      }
      const previous = active.current;
      if (!sameAccount(memory.get(saved.id)?.owner, saved)) {
        memory.set(saved.id, { owner: saved, selectedId: null, drafts: new Map() });
      }
      const current = {
        connection: saved,
        client,
        connections,
        data,
        WorkspacePage,
        attentionId,
        created: new Map(),
        failures: 0,
        savedAt: 0,
        needsDiscovery: Boolean(data.cached),
        status: data.cached ? { status: 'checking' } : client.status,
      };
      active.current = current;
      client.addEventListener('status', ({ detail }) => {
        if (active.current !== current) return;
        current.status = detail;
        if (detail.status !== 'online') current.needsDiscovery = true;
        publish(current);
        if (detail.status === 'online') refresh(current).catch(() => {});
      });
      previous?.client.close();
      publish(current);
      if (data.cached || client.status.status !== 'online') client.connectUntilReady().catch(() => {});
      else persistSnapshot(current);
    } catch (failure) {
      client.close();
      if (pending.current === client) setError(`Could not open ${connection.label}: ${failure.message}`);
    } finally {
      if (pending.current === client) {
        pending.current = null;
        setOpeningId(null);
      }
    }
  }

  useEffect(() => {
    function resume() {
      const current = active.current;
      if (!current || current.client.closed || document.visibilityState === 'hidden') return;
      current.client.resume().then(() => refresh(current)).catch(() => {});
    }
    window.addEventListener('online', resume);
    window.addEventListener('pageshow', resume);
    document.addEventListener('visibilitychange', resume);
    return () => {
      window.removeEventListener('online', resume);
      window.removeEventListener('pageshow', resume);
      document.removeEventListener('visibilitychange', resume);
      const current = active.current;
      active.current = null;
      current?.client.close();
      pending.current?.close();
      pending.current = null;
    };
  }, []);

  useEffect(() => {
    if (!session) return;
    const timer = setInterval(() => {
      if (document.visibilityState !== 'hidden') refresh(active.current).catch(() => {});
    }, 5_000);
    return () => clearInterval(timer);
  }, [session?.client]);

  if (!session) return <ConnectionsPage
    statuses={checks.statuses}
    openingId={openingId}
    openError={error}
    onCheck={checks.check}
    onStop={checks.stop}
    onForget={(id) => memory.delete(id)}
    onEnter={enter}
    onCancelOpen={cancel}
  />;

  const current = active.current;
  const { WorkspacePage } = session;
  return <WorkspacePage
    key={session.connection.id}
    {...session.data}
    attentionId={session.attentionId}
    connection={session.connection}
    connections={session.connections}
    globalClient={session.client}
    connectionStatus={session.status}
    refreshError={session.failures >= 3}
    switchError={error}
    switchingConnectionId={openingId}
    workspaceMemory={memory}
    onSwitchConnection={enter}
    onCancelSwitch={cancel}
    onRefresh={(item) => refresh(current, item)}
    onReconnect={async () => {
      await current.client.connectUntilReady({ timeoutMs: 15_000 });
      current.needsDiscovery = true;
      await refresh(current);
    }}
    onExit={exit}
  />;
}
