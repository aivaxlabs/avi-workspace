---
description: Code Map — Avi Workspace web client, direct ORPC, persistence, PWA, and validation.
embeddable: true
issued-at: 2026-12-02
valid-until: 2027-01-01
---
# Code Map

A static Preact/Vite client for Avi Desktop's RPC API v1. It connects directly by WebSocket on loopback, LAN, VPN or through an operator-managed HTTPS tunnel at the origin root. ORPC Draft 2 is the binary transport for JSON application payloads; the public AIVAX Relay is no longer used. See the [README](README.md) and [ORPC specification](docs/orpc-spec.md).

| Area | Where to start |
| --- | --- |
| Bootstrap and session | [index.html](index.html) sets production CSP; [src/main.jsx](src/main.jsx) mounts Preact. [App.jsx](src/App.jsx) selects a saved instance, owns the global `/rpc` connection, runs discovery and manages session teardown. |
| Conversation UI | [WorkspacePage.jsx](src/components/WorkspacePage.jsx) owns the selected thread and its `/rpc/conversations/streams/:id` connection and recovery. [Composer.jsx](src/components/Composer.jsx) and [ChatMarkdown.jsx](src/components/ChatMarkdown.jsx) cover composing and rendering messages. |
| Protocol | [client.js](src/rpc/client.js) owns socket lifecycle and correlation; [orpc.js](src/rpc/orpc.js) implements framing, and [contracts.js](src/rpc/contracts.js) centralizes API versions, method names and adapters. [url.js](src/rpc/url.js) handles endpoint/auth subprotocol construction. |
| Local data and reuse | [connections.js](src/storage/connections.js) is the IndexedDB boundary for saved connections and sidebar snapshots. Remote message data stays in memory. Reuse pure transformations in [src/state/](src/state/) and [src/lib/](src/lib/). |
| Styling and PWA | Author [styles/](styles/) in Cascadium XCSS, not generated `src/styles.css`. [vite.config.js](vite.config.js) and [service-worker.js](src/service-worker.js) build/cache the application shell, not remote conversation data. |

## Validation and delivery

- From this root: `bun run dev`, `bun run styles`, `bun test`, `bun run build`, and `bun run preview` are defined in [package.json](package.json). The build regenerates CSS and writes `dist/`.
- Focused coverage: [RPC client](tests/rpc-client.test.js), [recovery](tests/workspace-recovery.test.jsx), [storage](tests/connections-storage.test.js), and [PWA](tests/pwa.test.js). [bunfig.toml](bunfig.toml) configures the test preload. Mocked tests do not prove connectivity to a live Desktop instance.
- Cloudflare Workers Static Assets serves `dist/` without an application Worker. See [wrangler.jsonc](wrangler.jsonc) and the [README deployment notes](README.md#deploy-to-cloudflare-workers) for the documented build and deploy on pushes to `main`.

Read [AGENTS.md](AGENTS.md) before editing implementation and [styles/AGENTS.md](styles/AGENTS.md) before editing XCSS.
