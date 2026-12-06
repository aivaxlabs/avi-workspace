# Avi Workspace

A browser workspace for connecting to your Avi desktop instances, managing conversations, and working with your agents remotely.

**Hosted app:** [workspace.aivax.net](https://workspace.aivax.net) · **Source:** [aivaxlabs/avi-workspace](https://github.com/aivaxlabs/avi-workspace)

## Connection details

Click the signal icon beside the instance selector to inspect connection state, the minimum, average and maximum completed-call round trip, upload/download ORPC traffic, byte counters, failed calls and reconnections. Values update every second without extra network requests. Round trip includes server processing and recovery, not just network latency; throughput is observed traffic, not a bandwidth test. TCP packet loss is not available to browser WebSocket clients and is marked unavailable. Counters are in memory for the current global and conversation clients, and the conversation counters reset when switching threads.

When the app returns to the foreground (`visibilitychange`, `pageshow`, or `online`), each open channel is probed with a 5 s ORPC `#PING`; a socket that stopped answering while the device was suspended is dropped and reconnected immediately, with the backoff reset, so the first message after returning does not wait for a request deadline. A status strip under the thread header shows connecting, opening-conversation, disconnected/reconnecting and creating-chat states. Transient connection failures retry automatically, including initial connection failures and close code 1005. Protocol or limit rejections restart from a fresh ORPC peer after a longer backoff. On relay connections, authentication rejections also keep retrying automatically; only a direct connection's authentication rejection pauses automatic retries. A single connection warning appears after three failed connections or 15 seconds disconnected; repeated workspace/context refresh failures are summarized after three failures. **Retry** reopens the global and conversation channels in place, without clearing the selected thread, loaded history, composer controls, text or attachments. A direct connection's authentication rejection pauses automatic retries but remains manually retryable after correcting access/settings. Technical details stay in the connection-details dialog. Recovery preserves state while the page remains open, not across reloads or browser crashes.

## Quick start

1. Open the hosted app in a modern browser.
2. Choose **Login with AIVAX** to discover your account's relay-connected devices, or **Add connection** to configure an Avi RPC endpoint manually.
3. Select an instance and open or create a conversation.

You need a running Avi instance with remote access configured. This website hosts the browser client only; it does not host an Avi instance or an AI inference service. For direct connections from the HTTPS app, use a secure `wss:` endpoint and allow `https://workspace.aivax.net` in the Avi server's origin configuration.

## Overview

A static Preact client for operating an Avi instance through its browser-safe RPC API — ORPC Draft 2 multipart binary frames (`avi-orpc-draft2`) carrying UTF-8 JSON payloads. This is a remote workspace view, not an Electron port: it contains no Node/Electron bridge and never attempts to read the server machine's filesystem directly.

## Status

Functional vertical slice targeting **RPC API v1** only, over the ORPC Draft 2 transport. The client calls `rpc:discover`, displays the negotiated API version, and rejects unknown, missing, older, or newer versions. There is intentionally no legacy transport or authentication fallback. `bun test` provides automated unit and DOM coverage; behavior against a live Avi instance is not yet verified in real-world use.

## AIVAX remote relay

Next to **Add connection**, **Login with AIVAX** asks for the account login key delivered by email. It exchanges `{ loginKey }` at `https://inference.aivax.net/api/v1/auth/login`, then uses `data.accessToken` as a Bearer credential for `GET https://avi-relay.aivax.net/v1/relays`. The dialog displays the remote computers without individual connection actions. **Approve account** saves the access token in IndexedDB and adds every returned device to the main remote-instance list. Every time the Connections page opens, the saved token automatically fetches the current devices without asking for another login key. Open an instance from the main list; all discovered instances also appear in the workspace switcher. Manual refresh updates the list, and **Log out** removes the saved token and account devices. The login key is cleared after authentication and is never persisted. Authentication rejection clears the saved token and asks for login again; temporary service failures retain it for retry. Requests omit cookies and reject redirects.

`src/rpc/relay-socket.js` acquires a fresh consumer ticket for each attempt and negotiates `avi-relay-v1` with the ticket subprotocol. AIVAX authentication replaces the Avi Remote key on WAN: the first application frame is `{ type: 'avi-remote-open', version: 3, protocol: 'avi-orpc-draft2', path }` with no credential, and RPC becomes available only after `{ type: 'avi-remote-ready', version: 3, protocol: 'avi-orpc-draft2' }`; legacy version 1 and 2 handshakes are rejected instead of being accepted. The global `/rpc` route and selected `/rpc/conversations/streams/:id` route use independent consumers. Switching threads closes the previous stream; exiting closes both channels.

Heartbeat uses versioned `avi-remote-ping/pong` frames (version 3), with a 60-second deadline. Every relay failure retries with jittered exponential backoff (approximately 1–30 seconds), reset only after 30 stable seconds: ticket rejections (including 401/403), invalid tickets or handshakes, Remote rejections, and every close code. Authentication, protocol, and limit failures start from a fresh ORPC peer after a longer backoff. Outbound frames are queued and paced to at most 100 messages / 3 MiB per sliding second, below the relay's per-socket limit; from 80 messages, the send buffer reports full so ORPC slows down instead of closing the channel. Incomplete ORPC deliveries recover with at most one retry that keeps the same operation token under a fresh request id; the Desktop journal deduplicates it. Cancellation is delivery-only — a timed-out operation may still execute — so a lost outcome (`OUTCOME_UNKNOWN`) or a non-retryable failure is followed by state recovery, never blind command replay. Reconnection refreshes discovery and authoritative conversation context while preserving older loaded messages and the composer. Payloads and outgoing buffers/rates are bounded; this is not an unlimited transport.

Direct connections remain unchanged and keep the Avi API key; relay sessions authenticate with the AIVAX session only. Contract and UI tests use mocked services; a live Desktop/Workspace relay session still requires validation. TLS terminates at Cloudflare; there is no additional end-to-end encryption.

## Architecture

- `src/rpc/contracts.js` — final-contract method names, API compatibility, pagination, and wire-shape adapters. Protocol uncertainty is isolated here.
- `src/rpc/client.js` — ORPC request correlation, acknowledged events, timeout handling, strict subprotocol negotiation, reconnect behavior, and errors. The bundled [ORPC Draft 2 specification](docs/orpc-spec.md) documents the wire format.
- `src/storage/connections.js` — the only browser persistence boundary.
- `src/state/` — pure memory-only UI and authoritative conversation reducers.
- `src/components/` — Connections, sidebar, conversation lifecycle, rich messages, composer, interruptions, and auxiliary tabs.
- `styles/**/*.xcss` — all authored styles. `src/styles.css` is generated only by Cascadium.

One global `/rpc` socket remains active for discovery, conversation polling, creation, and connection status. Selecting a thread opens exactly one `/rpc/conversations/streams/:id` socket. That socket is closed on thread change, disconnect, or unmount. Discovery is scoped per socket: sidebar actions use the global method list, while composer, message details, attachments, and auxiliary actions use the conversation method list. On every `conversation:ready`, including reconnection, the client refreshes conversation discovery and retrieves authoritative `conversations:context`, a bounded recent message page, and the remote composer snapshot. Sequence gaps trigger another authoritative recovery instead of inferred replay.

The composer hydrates first from its per-conversation in-memory cache and then reconciles with the authoritative `composer` snapshot delivered by `conversations:context`; reconnect recovery for that same thread preserves the local draft and controls instead of reapplying an older snapshot. It never issues a separate `composer-state:get` fetch. Edits autosave through `composer-state:save` (draft text, context markers, permission mode, model, reasoning effort, Plan/Goal work mode, and Ultra flag) with serialized requests, visible save status, and a retry control when a save fails. Switching away cancels pending debounce timers and retains unsynced drafts in memory for the next visit; closing or reloading the browser tab loses that local cache. While a thread stays open, a non-overlapping periodic `conversations:context` projection refresh keeps run, queue, task, sub-agent, and context-usage counters live. It reconciles the authoritative recent message page by ID so missed stream updates converge, while preserving locally loaded older messages and leaving the composer snapshot untouched.

## Client state

One Avi instance is active at a time. The sidebar instance selector and the Connections manager switch between saved instances without re-entering credentials, and per-instance workspace memory keeps the selected thread and per-conversation drafts in memory while the page stays open, so switching back restores the previous view. When `rpc:discover` returns the instance `profile`, the instance selector shows its name and icon color; each Avi profile runs as its own instance on its own port, so use one saved connection per profile. The conversation header stays on one compact row. Desktop sidebar and auxiliary-panel edges can be dragged or adjusted with Arrow keys (Shift for larger steps), Home, and End. Widths are bounded to preserve conversation space and retained only in per-instance memory; mobile panels are not resizable. The Connections check keeps its socket open and prefetches the sidebar, so **Open workspace** reuses both instead of reconnecting. Each instance also keeps a sidebar snapshot in IndexedDB: reopening shows it immediately while the connection is established, then replaces it with live data (see Security and persistence).

Draft autosave is not offline storage: a page reload or crash before a successful save still loses recent edits.

Global instance status and the periodic projection refresh run serialized, so a refresh never overlaps recovery or status handling. Tool-call detail panels load on demand through `conversations:tool-call-details`, and every remote capability across sidebar, composer, attachments, and auxiliary panels is enabled only when `rpc:discover` advertises the method.

## Chat visualizations

Chat Markdown supports Avi block and inline callouts, findings, bar/line/pie/progress charts, copyable text, diffs, file references and excerpts, tabs, bot and thread mentions, Mermaid diagrams, and LaTeX equations. Nested `:::` containers that reuse the same fence length are repaired before parsing, and a file excerpt without content renders as a file reference. Mentions show the bot or thread name and open that thread. Invalid or incomplete directives remain literal text while streaming; fenced examples remain code. Raw HTML is not rendered, and Markdown links and attributes are sanitized. File references display host-relative paths only; they do not read or open host files.

Mermaid and KaTeX load on demand from bundled assets. Mermaid uses strict mode and sanitized SVG images; links, HTML, external resources, and diagram configuration directives are rejected. Equations use KaTeX with trust disabled and native MathML output, preserving the production policy against inline styles. Failed visualizations retain their source. The PWA shell cache also includes these bundled assets for offline rendering; they increase its installation download size.

## Installable PWA

Serve the production `dist/` directory over HTTPS (localhost also works). Chromium exposes installation in its browser menu; on iOS/iPadOS use Safari → Share → Add to Home Screen. The target is current Chromium and Safari/iOS 16.4+, with platform installation behavior requiring physical-device verification. Relative manifest URLs support subdirectory hosting; serve `sw.js` as JavaScript without redirects and preferably with `Cache-Control: no-cache`.

The interface automatically follows the system light/dark preference through `prefers-color-scheme`, including browser chrome where supported, without a saved theme setting. The standalone app uses dedicated regular/maskable/Apple icons, dynamic viewport height and safe-area insets; its manifest launch colors and iOS translucent status-bar style remain dark. After its first successful online load, the public app shell can open offline. Connections remain in IndexedDB; conversations, drafts and attachment bytes are not cached. Closing the app can lose unsynced drafts.

Each production build generates a new asset revision and service-worker cache name. Online navigation fetches fresh HTML without using the browser HTTP cache, falling back to the precached shell only when offline. The browser checks for service-worker updates on launch and when the PWA returns to the foreground. Once the new shell is cached, it activates immediately and removes older shell caches without deleting connections or conversations. The current screen is not force-reloaded; reopen the PWA to load the new JavaScript and CSS. Service workers are event-driven, not permanent background processes: they do not keep RPC WebSockets alive, send queued messages while closed, or guarantee timers. Background sync, push notifications and notification permissions are not implemented.

## Security and persistence

The browser sends WebSocket subprotocols:

1. `avi-orpc-draft2`
2. `avi-api-key.<base64url UTF-8 API key>`

The server-selected protocol must be exactly `avi-orpc-draft2`. API keys are never put in URLs.

IndexedDB stores direct connection records (`id`, `label`, `serverUrl`, `apiKey`, `createdAt`, and `updatedAt`) and the approved AIVAX access token in a separate account store. The token is a browser-persisted credential, accessible to code running on this origin; use logout to remove it on shared browsers. Unsupported fields are rejected at the storage boundary. A per-connection sidebar snapshot (discovery result, conversation, folder, bot and tag lists, sidebar status, models, last model, intelligence levels, and message delivery mode) is saved at most every 30 seconds and ignored after 7 days or when the server URL changes; it includes remote thread titles and metadata, but never messages, composer drafts, or attachments. Deleting a connection removes its snapshot, and AIVAX logout removes the snapshots of relay instances. Layout dimensions, theme, active connection/thread, messages, tasks, files, attachment bytes, queues, approvals, and all other UI/remote state stay in memory. The code does not use localStorage or sessionStorage. The production service worker uses CacheStorage only for the public, versioned application shell (HTML, JavaScript, CSS, fonts, icons and manifest), never for RPC traffic, API keys, conversations or attachments. Composer drafts are read/saved only with remote `composer-state:*` methods when advertised by discovery.

Remote attachments are fetched only after the user chooses **Load preview** and only when `attachments:read` is advertised. Requests carry conversation-owned `messageId` + `attachmentId` and a bounded per-chunk `offset`/`limit` that follows the server cursor until `hasMore` ends the attachment, with an enforced maximum of 25 MiB per attachment and a Cancel control that stops further chunk requests; caller-supplied paths are never sent. Chunks become an in-memory Blob URL that is revoked when its renderer changes or unmounts. Bytes are never persisted. Remote-local file paths are explicitly labeled and are not opened by the browser.

## Final RPC contract assumptions

The implementation consumes only the final RPC v1 browser contract:

- transport: ORPC Draft 2 multipart binary frames on the `avi-orpc-draft2` subprotocol; dotted wire methods (`folders.list`) over the colon application names (`folders:list`); requests and responses use multipart `REQ`/`RES` frames with base IDs `[0-9a-zA-Z_.@]+` (max 64) and no execution ID. This Avi binding targets 64 KiB frames (1 MiB maximum), 32 MiB reconstructed request/response bodies, 64 MiB aggregate transfer, 8192 parts, 64 concurrent operations, a 64 MiB queue, 1 MiB/s and 64 frames/s; it uses 60 s attempt and 150 s overall deadlines with one retry. After every reconstructed request and response, `CHECKSEND` with lowercase `sha256:<64 hex>` is mandatory; all supplied hashes must match before execution or success, and unsupported algorithms produce `CHECKFAIL`.
- global socket: `/rpc`
- conversation socket: `/rpc/conversations/streams/:id`
- discovery: `rpc:discover`, returning `versions.rpc === 1` and a `methods` string array
- working folders: `folders:list`, grouped by canonical absolute `path`
- folder-bound creation: `conversations:create { projectPath }`; omitting `projectPath` uses the Avi server's home folder
- bounded messages: `{ limit, cursor? }` returning `{ messages, cursor, hasMore }`; projected tool calls use `hasResult` and defer input, output, and media to `conversations:tool-call-details { messageId, segmentId }`
- bounded recovery: `conversations:context` with a limit, returning the `composer` snapshot (draft text, attachments, permission mode, model, reasoning effort, `workMode`, `ultraMode`) and `contextUsage { tokens, limit }`
- message submission: `chat:send { text, model, reasoningEffort, attachments, permissionMode, workMode, ultraMode, steer }`
- conversation-scoped `mentions:list`, `context:commands`, `files:diff { filePath }`, chunked `attachments:read`, and `chat:statistics`
- search and archive: `conversations:search { query?, folderPath?, updatedAfter?, includeArchived?, sort }`, where an empty query lists recent threads and every result is resolved from the thread, and `conversations:archive` with one ID or an ID array
- `PermissionMode` values `read_only`, `ask_for_approval`, `approve_for_me`, and `full_access`; bots persist `read_only`, `approve_for_me`, or `full_access`
- chunked attachment request: `{ messageId, attachmentId, offset, limit }`; response: `{ data, mime, name, cursor, hasMore }`

There is no path-based, renamed-field, or old-version fallback.

## Supported

- Connection add/edit/delete with confirmation, URL/API-key validation, and online/offline/checking states.
- Compact 222px/collapsed sidebar with folder-grouped navigation, folder colors, Bots, chat search with recent threads, tag filters and management, global Working/Review groups with bulk archive, agent-created filtering, and conversation rename/fork/archive/delete/copy-ID/tag actions. Agent-created threads stay listed while they wait for an approval or an answer, are blocked, or need attention without a running turn. Every remote action is enabled only when advertised by `rpc:discover`; selecting a completed thread acknowledges it through `sidebar:mark-seen` when available.
- Explicit working-folder selection for new chats and global conversation polling. At 860px and below — tablets and phones — the sidebar leaves the layout and the same navigation and management surfaces remain available through the fixed thread header and an immersive drawer with named rows, alongside modal auxiliary panels. The composer keeps its compact styles only at 640px and below. At that size, a queue summary opens a bottom sheet with full messages and per-message actions to move, apply at the next step, or remove an item; desktop retains inline queue controls.
- Authoritative recovery, bounded history, top lazy loading with scroll preservation, reconnect/error/request-timeout handling. Opening a thread anchors the viewport at the bottom on the latest messages.
- Markdown/GFM, code, canonical interleaved assistant timelines, expandable reasoning and tool activity/results (expanded blocks are at most 150 px tall, scroll inside, and follow the newest line while the assistant works unless you scroll up), a status line showing the latest tool goal or bold reasoning status, file references, diffs, approvals, questions, remote attachments, queue visibility/cancel, send/stop, permission modes including read-only, side-chat creation, child-thread navigation, tasks, and remote pickers.
- Auxiliary panel with tasks, agents, side chats, attention, and thread statistics: `chat:statistics` latency percentiles, output speed, token totals, request outcomes, and tool-call failures, loaded when the tab opens and refreshed on demand.
- Composer parity features: styled permission dropdown with labels/descriptions (read-only, ask for approval, approve for me, full access), styled model/reasoning menu, a Plus menu with Plan/Goal/Ultra modes and Side chat (no Electron-only actions), `/optimize-prompt` (`chat:expand-prompt`) and `/translate-prompt` (`chat:translate-prompt`) commands that rewrite the draft in place, circular send/stop, an edit-diff pill derived from `messages.edits`, task and sub-agent/rubber-duck status strips, queue strips with cancel/steer/reorder actions, live Goal elapsed time and transacted tokens, and a read-only footer with folder, Git branch, and context percentage. In regular chats, Enter uses Avi's global Queue/Steer preference from `models:list.messageDeliveryMode`, and Ctrl+Enter uses the opposite. New messages to a running bot interrupt its run regardless of that preference. Delivered bot messages show in the conversation; files referenced by the bot's delivery tool show their names and are opened in Avi Desktop. Regular message attachments remain downloadable. On phones (640px and below), the compact composer moves permission selection into the Plus menu and hides the metadata footer.
- Mobile media attachments (860px and below): native photo/video library selection, camera photo and video capture, and in-app microphone recording when MediaRecorder and microphone access are supported. Audio prefers MP4/M4A, then WebM; permissions and available formats depend on the browser. All media uses the same 10 MB per-file and 32 MiB request limits as other attachments.
- Mobile model bottom sheet with intelligence presets, the full model list and segmented reasoning effort controls; desktop retains its advanced popover picker.
- Send progress distinguishes sending from waiting for a connection. Command and mention suggestions announce searching and no matches without presenting loading rows as selectable options.
- Local Remix Icon assets, keyboard-visible focus, named form controls, polite Attention announcements, WCAG AA text contrast, a dark workspace palette, and reduced-motion behavior.

## Explicitly unsupported or discovery-gated

- Direct browser access to paths on the Avi host.
- File-picker and clipboard uploads accept up to 10 MB (10,485,760 bytes) per file. Existing attachment data URLs travel through native ORPC multipart frames, each at most 64 KiB; the relay's 1 MiB message limit is unchanged. The full JSON request, including base64 expansion, is bounded to 32 MiB with envelope headroom; split larger groups across messages.
- Attachment or diff previews when the corresponding RPC method is absent.
- Rubber Duck/sub-agent creation unless exposed by the final RPC discovery surface; existing child threads can be listed/opened.
- Bot priority queues, Inbox questionnaires and scheduled tasks or recurring jobs (`task-scheduler:*`); the sidebar lists bots, their status and attention count, and creates or edits them without those panels. Question options supplied by Avi are rendered as received, so their limits follow the server contract.
- Plugin inventory and API version information from `plugins:list`; this client does not install, enable, or remove plugins.
- Any RPC API version other than v1.
- Offline RPC operations. Only the sidebar snapshot is persisted, for display while connecting. The installed shell can launch offline after a successful initial load, but remote data and actions require a connection.

## Pending RPC capabilities

- Uploads use the documented Attachment.dataUrl format through existing composer/save and send methods; ORPC handles chunking, integrity checks and bounded delivery recovery. No separate upload protocol or caller-supplied host path is used. An unconfirmed send retains its draft; an operation with an unknown outcome must be checked against conversation state before resubmitting.
- Sub-agent and Rubber Duck creation wait for creation methods advertised by `rpc:discover`; listing and opening existing child threads already works.
- Draft saves are last-write-wins: `composer-state:save` has no revision checking or compare-and-set, so two writers on the same conversation can overwrite each other (see the Avi RPC v1 `composer-state:save` contract). Atomic or revision-checked draft saves are a roadmap dependency and are not implemented.
- New-thread drafts are not stored. The Workspace creates the conversation before composing, so `composer-draft:get` and `composer-draft:save`, which key a draft by the zero thread ID, have no surface here; drafts stay per conversation through `composer-state:*`.
- Other saved instances are not monitored in background. Aggregated monitoring requires separately scoped session/subscription design.

## Development

Requires Bun and a browser with IndexedDB and WebSocket support.

```sh
bun install
bun run dev
```

`bun run dev` compiles XCSS, then runs Cascadium in watch mode alongside Vite using Bun's parallel script runner (`bun run --parallel`). Vite's development response permits inline styles for CSS hot updates; production builds retain the strict `style-src 'self'` policy from `index.html`. To watch styles independently:

```sh
bun run styles:watch
```

## Test and build

```sh
bun test
bun run build
bun run preview
```

`bun run build` first regenerates `src/styles.css` from `styles/**/*.xcss`, then emits relative static assets under `dist/`. Host `dist/` with any static HTTPS server. The Avi server must accept the page origin, support the browser authentication subprotocol, and expose a secure `wss:` endpoint when the page is served over HTTPS.

`bun test` is automated unit and DOM coverage; it does not verify real-world behavior against a live Avi server, which remains unverified.

Avi's RPC endpoint binds to the local loopback host by default. Reaching it from another machine requires a `wss:`-capable tunnel or reverse proxy with TLS; exposing the endpoint and its security is the operator's responsibility. Deployments must keep the strict production CSP unchanged.

## Deploy to Cloudflare Workers

The app is deployed as **Workers Static Assets**, with no application Worker, database, or server-side secrets. `wrangler.jsonc` defines the asset directory and the `workspace.aivax.net` custom domain. Cloudflare provisions DNS and TLS for the custom domain in the authenticated account.

```sh
git clone https://github.com/aivaxlabs/avi-workspace.git
cd avi-workspace
bun install --frozen-lockfile
bun test
bun run build
bunx wrangler@4.129.0 login
bunx wrangler@4.129.0 deploy
```

The deploying account must have access to the `aivax.net` zone. For a fork, change the Worker name and custom domain in `wrangler.jsonc` before deploying. Upload only `dist/`, never the repository, credentials, or local configuration. The existing production CSP remains part of the generated HTML.

### Automatic deployment

Cloudflare Workers Builds is connected to `aivaxlabs/avi-workspace`. Every push to `main` triggers a production build and deployment to `https://workspace.aivax.net`. Other branches do not deploy to production.

- Runtime: Bun `1.3.14`.
- Build command: `bun install --frozen-lockfile && bun test && bun scripts/test-relay-e2e.mjs && bun run build`.
- Deploy command: `bunx wrangler@4.129.0 deploy`.
- Root directory: `/`.

The Git integration and build credential are managed in Cloudflare, not stored in this repository. Check the Worker's **Builds** page for deployment status and logs. Failed tests or builds prevent deployment. The manual commands above remain available for operator-driven deployments.

The installed PWA caches the application shell, not remote conversations. When a new version is available, use its update prompt to reload.
