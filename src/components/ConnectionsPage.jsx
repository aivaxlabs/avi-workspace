import { useEffect, useRef, useState } from 'preact/hooks';
import { deleteConnection, listConnections, saveConnection } from '../storage/connections.js';
import { normalizeServerUrl } from '../rpc/url.js';
import { useCheckSchedule } from '../useInstanceChecks.js';

function ConnectionForm({ original, onClose, onSaved }) {
  const ref = useRef(null);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [url, setUrl] = useState(original.serverUrl ?? '');
  const title = original.id != null ? 'Edit connection' : 'Add connection';
  const changed = original.serverUrl && url.trim() !== original.serverUrl;
  useEffect(() => {
    const target = window.matchMedia('(pointer: coarse)').matches ? 'button' : 'input';
    ref.current.querySelector(target).focus({ preventScroll: true });
  }, []);

  async function submit(event) {
    event.preventDefault();
    if (saving) return;
    setSaving(true);
    const { label, serverUrl, apiKey } = event.currentTarget.elements;
    try {
      const endpoint = normalizeServerUrl(serverUrl.value);
      const { protocol, hostname } = new URL(endpoint);
      if (protocol !== 'https:' && !['localhost', '127.0.0.1'].includes(hostname)) {
        throw new Error('Use an HTTPS tunnel URL for remote access. HTTP is only available on localhost.');
      }
      const key = apiKey.value || (!changed && original.apiKey) || '';
      const saved = await saveConnection({ ...original, serverUrl: endpoint, label: label.value, apiKey: key });
      onSaved(saved);
    } catch (failure) {
      setSaving(false);
      setError(failure.message);
      if (failure.message.includes('URL')) serverUrl.focus();
    }
  }

  function handleKey(event) {
    if (event.key === 'Escape' && !saving) return onClose();
    if (event.key !== 'Tab') return;
    const fields = [...ref.current.querySelectorAll('button:enabled, input:enabled')];
    const start = event.shiftKey ? fields[0] : fields.at(-1);
    if (document.activeElement !== start) return;
    event.preventDefault();
    (event.shiftKey ? fields.at(-1) : fields[0]).focus();
  }

  return <div class="modal-backdrop" onMouseDown={(event) => {
    if (!saving && event.target === event.currentTarget) onClose();
  }}>
    <form ref={ref} class="connection-dialog" role="dialog" aria-modal="true" aria-label={title} onSubmit={submit} onKeyDown={handleKey}>
      <header>
        <h2>{title}</h2>
        <button type="button" aria-label="Close" disabled={saving} onClick={onClose}><i class="ri-close-line" /></button>
      </header>
      <label>Name<input name="label" autocomplete="off" defaultValue={original.label} placeholder="Studio PC" /></label>
      <label>Remote Avi URL<input name="serverUrl" inputMode="url" autocomplete="url" autoCapitalize="none" spellcheck={false} required value={url} onInput={(event) => setUrl(event.currentTarget.value)} placeholder="https://avi.example.com" /></label>
      <label>API key<input name="apiKey" type="password" required={!original.apiKey || changed} autocomplete="off" autoCapitalize="none" spellcheck={false} enterKeyHint="go" placeholder={original.apiKey && !changed ? 'Leave blank to keep the saved key' : ''} /></label>
      <p>Use a trusted device. This browser saves the key locally and sends it to the URL above when connecting.</p>
      {error && <p class="error-banner" role="alert">{error}</p>}
      <footer>
        <button type="button" disabled={saving} onClick={onClose}>Cancel</button>
        <button type="submit" disabled={saving} class="primary">{saving ? 'Saving...' : 'Save connection'}</button>
      </footer>
    </form>
  </div>;
}

function Instance({ connection, health, openingId, onEnter, onCancelOpen, onCheck, onEdit, onRemove }) {
  const { id, label, serverUrl } = connection;
  const { status = 'checking', detail, latency, models } = health ?? {};
  const opening = openingId === id;
  const busy = openingId !== null;
  return <article class="connection-card">
    <header>
      <h2>{label}</h2>
      <span class={`connection-status ${status}`} role="status">
        <i aria-hidden="true" class={status === 'online' ? 'ri-signal-wifi-fill' : status === 'offline' ? 'ri-signal-wifi-off-line' : 'ri-time-line'} />
        {status}
        {Number.isFinite(latency) && <span title="Last RPC round trip">{Math.round(latency)} ms</span>}
      </span>
    </header>
    <code title={serverUrl}>{serverUrl}</code>
    <p>{detail || 'Checking connection…'}</p>
    {models && <details>
      <summary>{models.length} {models.length === 1 ? 'model' : 'models'}</summary>
      <ul>{models.map((model) => <li key={model.id}>{model.name || model.id}</li>)}</ul>
    </details>}
    <footer>
      <button class="primary" disabled={busy} onClick={() => onEnter(connection)}>{opening ? 'Opening...' : 'Open workspace'}</button>
      {opening ? <button onClick={onCancelOpen}>Cancel</button> : <>
        <button aria-label={`Check ${label}`} title="Check connection" disabled={busy || status === 'checking'} onClick={() => onCheck(connection)}><i class="ri-refresh-line" /></button>
        <button aria-label={`Edit ${label}`} title="Edit connection" disabled={busy} onClick={() => onEdit(connection)}><i class="ri-pencil-line" /></button>
        <button aria-label={`Remove ${label}`} title="Remove connection" disabled={busy} onClick={() => onRemove(connection)}><i class="ri-delete-bin-line" /></button>
      </>}
    </footer>
  </article>;
}

export function ConnectionsPage({ statuses, onEnter, onCheck, onStop, onForget, onCancelOpen, openingId = null, openError }) {
  const [connections, setConnections] = useState([]);
  const [form, setForm] = useState(null);
  const [error, setError] = useState('');
  const opener = useRef(null);
  const refresh = () => listConnections().then(setConnections).catch((failure) => setError(failure.message));
  useEffect(() => { refresh(); }, []);
  useCheckSchedule(connections, openingId, onCheck, onStop);

  function openForm(record) {
    opener.current = document.activeElement;
    setError('');
    setForm(record);
  }

  function closeForm() {
    setForm(null);
    requestAnimationFrame(() => opener.current?.focus());
  }

  async function remove(connection) {
    if (!confirm(`Remove “${connection.label}” from this browser? Remote data will not change.`)) return;
    try {
      await deleteConnection(connection.id);
      onForget?.(connection.id);
      await refresh();
    } catch (failure) {
      setError(failure.message);
    }
  }

  const empty = connections.length === 0;
  const pending = connections.flatMap((connection) => {
    const health = statuses[connection.id];
    if (health?.status !== 'online') return [];
    return (health.pending ?? []).map((item) => ({ connection, item }));
  });
  return <main class="connections-page">
    <div class="connection-content" inert={form ? '' : undefined}>
      <header class="connections-header">
        <span><img src="avi.png" alt="" width="30" height="30" />Avi Workspace</span>
        <a href="https://github.com/aivaxlabs/avi-workspace" target="_blank" rel="noopener noreferrer" aria-label="Avi Workspace on GitHub"><i class="ri-github-fill" /></a>
      </header>
      <p class="update-ready" role="status">Update ready. Finish your work, close all Workspace tabs and windows, then reopen.</p>
      <section class={empty ? 'setup' : 'connections-title'}>
        <h1>{empty ? 'Connect to Avi Desktop' : 'Connections'}</h1>
        {empty && <p>Open your threads and bots here with your tunnel URL and Avi API key.</p>}
        <button class="primary" disabled={openingId !== null} onClick={() => openForm({})}><i class="ri-add-line" />Add connection</button>
      </section>
      {(error || openError) && <p role="alert" class="error-banner">{error || openError}</p>}
      {pending.length > 0 && <section class="attention-inbox" aria-labelledby="inbox-title">
        <h2 id="inbox-title" aria-live="polite">Needs attention ({pending.length})</h2>
        <div>
          {pending.map(({ connection, item }) => <button
            key={`${connection.id}:${item.id}`}
            class="pending-thread"
            disabled={openingId !== null}
            onClick={() => onEnter(connection, item.id)}
          >
            <i aria-hidden="true" class={item.action === 'Review' ? 'ri-shield-keyhole-line' : 'ri-question-answer-line'} />
            <span><strong>{item.title}</strong><small>{connection.label} · {new URL(connection.serverUrl).host}</small></span>
            {item.action}<i aria-hidden="true" class="ri-arrow-right-s-line" />
          </button>)}
        </div>
      </section>}
      <section class="connection-grid" aria-label="Configured Avi instances">
        {connections.map((connection) => <Instance key={connection.id}
          connection={connection}
          health={statuses[connection.id]}
          openingId={openingId}
          onEnter={onEnter}
          onCancelOpen={onCancelOpen}
          onCheck={onCheck}
          onEdit={openForm}
          onRemove={remove}
        />)}
      </section>
      <details class="connection-help" open={empty}>
        <summary>Set up your tunnel</summary>
        <ol>
          <li>Enable remote access in Avi Desktop and allow <code>{window.location.origin}</code> as a browser origin.</li>
          <li>Point your HTTPS tunnel at Avi’s RPC server. Forward WebSocket upgrades and subprotocols at the root.</li>
          <li>Enter the tunnel URL without <code>/rpc</code>. On the same machine, you can use <code>http://127.0.0.1:18992</code>.</li>
        </ol>
      </details>
      <details class="connection-help">
        <summary>Install Avi Workspace</summary>
        <p>On iPhone or iPad, use Share → Add to Home Screen in Safari. In Chrome, choose Install app or Add to Home screen from the menu. Chats need a live connection to Avi.</p>
      </details>
      {import.meta.env.VITE_WORKSPACE_COMMIT && <footer>{import.meta.env.VITE_WORKSPACE_COMMIT}</footer>}
    </div>
    {form && <ConnectionForm original={form} onClose={closeForm} onSaved={(saved) => {
      if (form.serverUrl !== saved.serverUrl || form.apiKey !== saved.apiKey) onForget?.(form.id);
      closeForm();
      refresh();
    }} />}
  </main>;
}
