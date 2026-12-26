import { useEffect, useRef, useState } from 'preact/hooks';
import { METHODS, readProfile, supportsMethod, validateDiscovery } from './rpc/contracts.js';
import { RpcClient } from './rpc/client.js';
import { toWebSocketUrl } from './rpc/url.js';
import { sameAccount } from './storage/connections.js';
import { loadWorkspaceState, pendingThreads } from './rpc/workspace.js';

const CHECK_INTERVAL = 15_000;

export function useInstanceChecks() {
  const probes = useRef(new Map()).current;
  const [statuses, setStatuses] = useState({});

  function report(id, status) {
    setStatuses((previous) => ({ ...previous, [id]: status }));
  }

  function forget(id) {
    const probe = probes.get(id);
    probes.delete(id);
    probe?.client.close();
  }

  function stop() {
    for (const id of probes.keys()) forget(id);
  }

  useEffect(() => stop, []);

  async function check(connection, repeat = false) {
    const { id, serverUrl, apiKey } = connection;
    let probe = probes.get(id);
    if (repeat && probe?.busy) return;
    if (!repeat || !probe || probe.client.status.status !== 'online') {
      forget(id);
      report(id, { status: 'checking' });
      const client = new RpcClient({ url: toWebSocketUrl(serverUrl), apiKey, reconnect: false, timeoutMs: 8_000 });
      probe = { client, connection };
      probes.set(id, probe);
      client.addEventListener('status', ({ detail }) => {
        if (probes.get(id) !== probe || detail.status !== 'offline') return;
        report(id, { status: 'offline', detail: detail.error || 'Disconnected' });
      });
    }
    const { client } = probe;
    probe.busy = true;
    try {
      if (!probe.discovery) {
        await client.connect();
        probe.discovery = validateDiscovery(await client.request(METHODS.discover));
        if (probes.get(id) !== probe) return;
        const { discovery } = probe;
        const profile = readProfile(discovery);
        probe.detail = `Avi ${discovery.appVersion}${profile ? ` · ${profile.name}` : ''} · RPC v${discovery.apiVersion}`;
        report(id, { status: 'online', detail: probe.detail, latency: client.metrics.latencyMs });
      }
      if (!probe.data) {
        probe.prefetch = loadWorkspaceState(client, probe.discovery, true).catch(() => null);
        probe.data = await probe.prefetch;
      } else if (supportsMethod(probe.discovery, METHODS.sidebarStatus)) {
        probe.data.sidebarStatus = await client.request(METHODS.sidebarStatus);
      } else {
        validateDiscovery(await client.request(METHODS.discover));
      }
      if (probes.get(id) !== probe || client.status.status !== 'online') return;
      const data = probe.data;
      report(id, {
        status: 'online',
        detail: probe.detail,
        latency: client.metrics.latencyMs,
        pending: data ? pendingThreads(data.sidebarStatus, data.conversations, data.bots) : [],
        models: data?.models,
      });
    } catch (error) {
      if (probes.get(id) !== probe) return;
      forget(id);
      report(id, { status: 'offline', detail: error.message });
    } finally {
      probe.busy = false;
    }
  }

  function take(connection) {
    const { id } = connection;
    const probe = probes.get(id);
    if (!sameAccount(probe?.connection, connection)) return null;
    if (!probe?.prefetch || probe.client.closed || probe.client.status.status !== 'online') return null;
    probes.delete(id);
    return probe;
  }

  return { statuses, check, take, stop };
}

export function useCheckSchedule(connections, openingId, onCheck, onStop) {
  useEffect(() => {
    if (openingId !== null || !connections.length) return;
    const update = () => {
      if (document.visibilityState === 'hidden') return onStop?.();
      for (const connection of connections) onCheck(connection, true);
    };
    update();
    const timer = setInterval(update, CHECK_INTERVAL);
    window.addEventListener('online', update);
    document.addEventListener('visibilitychange', update);
    return () => {
      clearInterval(timer);
      window.removeEventListener('online', update);
      document.removeEventListener('visibilitychange', update);
      onStop?.();
    };
  }, [connections, openingId]);
}
