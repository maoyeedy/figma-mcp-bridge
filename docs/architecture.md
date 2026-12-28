# Architecture and research notes

Module boundaries and live-probed Figma desktop internals for **Windows 10/11 + Figma Desktop**.
For probes (`fprobe`, Mirror DOM observation, stale-build traps), see `docs/desktop-probing.md`.
For `setup`/`status`/`open` repair, see `docs/figma-desktop.md`. For Plugin API traps, see `docs/plugin-api-traps.md`.

## Request path and boundaries

1. MCP clients connect over stdio (`server/src/index.ts`); leader election (`server/src/election.ts`, `node.ts`) puts the first process on `127.0.0.1:1994` (Leader, owns plugin WebSockets in `bridge.ts`) and later ones on `follower.ts` forwarding over HTTP `/rpc`.
2. `/ping` returns `{ status, version, runScriptEnabled, connectedFiles }`. `/rpc` rejects `Origin` headers and non-loopback clients; `run_script` is refused unless the leader itself has `FIGMA_BRIDGE_ENABLE_RUN_SCRIPT=1`.
3. Plugin sandbox (`plugin/src/main/code.ts`) has no DOM/network. `dispatch.ts` -> `registry.ts` -> domain handlers. UI (`plugin/src/ui/App.tsx`) relays `ws://localhost:1994/ws` to the sandbox via `postMessage`. Unsaved local drafts have `figma.fileKey === undefined`, so `code.ts` assigns `unsaved-<base36>-<rand>`.
4. Desktop control uses CDP on port 9222 (`server/src/desktop/cdp.ts`) and `tools/fprobe/` (`bun tools/fprobe.ts`). Figma strips `--remote-debugging-port` unless `resources/app.asar` patches `removeSwitch("remote-debugging-port")` -> `removeSwitch("remote-debugXing-port")`.

## Module map

- `server/src/tools.ts`, `schema.ts`, `toolset.ts` -- MCP tools, Zod schemas, `rpcToArgs`, `FIGMA_BRIDGE_TOOLS` (`core` set).
- `server/src/desktop/` -- CLI (`cli.ts`), setup/status/open (`setup.ts`, `status.ts`, `open.ts`, `figma.ts`, `plugin.ts`), `open_figma` MCP tool (`tool.ts`), Mirror DOM helper (`mirror.ts`), recipes (`recipes.ts`), `exportLibrary.ts`.
- `server/src/spillScreenshots.ts` -- writes large screenshot base64 to `.shots/`.
- `tools/fprobe/` -- `cdp.ts` (WebSocket CDP client with event subscription), `dom.ts` (AX tree, DOM tree, visibility-guarded input), `menu.ts` (FPL menu paths), `observe.ts` (post-action delta + network/error settle), `mirror.ts` (session-only Mirror DOM toggle), `url.ts` (canonical Figma URLs), `winshot.ts` (`PrintWindow` OS screenshots), `session.ts` (baseline ledger and safe cleanup).

## Figma desktop internals learned from live probing (do not rediscover)

Verified on Figma Desktop `126.13.7` (Electron 45, Chrome 156). Update `justfile` `figma_version` when bumping.

### Deep links, new files and URL churn

- Official deep links: `figma://design/new` and `figma://board/new` (also `/jam`) create files via normal tab opening. `shellOpen(...)` works in a running Figma.
- New tabs open on `/design/new?...&localFileKey=LOCAL_...` (or `/board/new`), then `history.replaceState` to `/design/<realKey>/<slug>?...` (or `/board/<realKey>/...`). All are titled `Untitled` and `figma.fileKey` stays `undefined` until saved, so bridge `fileKey` is `unsaved-...` and `unsaved-` keys CANNOT be soft-trashed via `/api/files_batch` until saved (close the tab instead; for real keys use `DELETE /api/files_batch` with `{ files: keys.map(key => ({ key })), trashed: true }`).
- Figma rewrites `t` (multiplayer token), `node-id`, `viewport`, `p`, `view` via same-document `history.replaceState` (CDP targetId and document survive). Match tabs by canonical URL / fileKey path / `localFileKey` (`canonicalTabUrl` in `open.ts`, `sameFigmaDocument` in `tools/fprobe/url.ts`).

### Shell tab strip and desktop bridge

- `shell.html` CDP target (`file:///.../app.asar/shell.html`) exposes `window.__figmaShell` (contextBridge over `shell:*` IPC):
  - `getOpenTabsByWindow()` -> `{ activeWindow, tabsByWindowId }` (`tabId`, `path`).
  - `closeTab(tabId, windowIdOrNull, source)` and `showTab(tabId, null, "tab")` (reliable fallback when `Target.activateTarget` + `Page.bringToFront` leave a Figma tab hidden).
  - `closeFileTab` checks unsaved changes and can show a native confirm dialog; never call `closeWindow()` on the last window.
- Document pages (`https://www.figma.com/...`) expose `window.__figmaDesktop` (MessageChannel bridge, not enumerable commands). `/rpc` strictness: unknown params give `warnings` by default; `--strict` (or `strict: true`) rejects them with close-match hints.

### FPL menus and plugin lifecycle

- Main menu on editable Design files: `Actions...`, `File`, `Edit`, `View`, `Object`, `Text`, `Arrange`, `Vector`, `Plugins`, `Widgets`, `Preferences`, `Libraries`, `Help and account`. View-only Community files hide `Plugins` and make `open` fail with a specific error.
- Menubar trigger buttons (e.g. `Main menu`) open on click (`mouseMoved` + press/release). Submenus inside `role="menu"` expand on hover (`mouseMoved` at item center) or `ArrowRight`; DOM `.click()` does not expand submenus. Leaf activation uses `mousePressed` + `mouseReleased` at `x = r.x + min(w/2, 40)` to avoid right-edge chevrons.
- Menu item `innerText` can start with icon glyphs (`"⚠  Figma MCP Bridge"`); strip leading non-letter/digit chars before matching, and prefer matches inside `role="menu"` over sidebar buttons of the same label.
- Overwriting `code.js`/`manifest.json` in `%LOCALAPPDATA%/figma-mcp-bridge/plugin` while the plugin is running causes `⚠ Figma MCP Bridge` -> `Plugin missing` until Figma restarts. Close Figma cleanly via `Browser.close` on `/json/version`'s `webSocketDebuggerUrl` before replacing plugin files.
- Closing the window or `taskkill /IM Figma.exe` without `/F` only hides to the tray. `figma_agent.exe` inherits and holds port 9222 after Figma exits; `releaseDebugPort()` kills only helpers whose dead parent owned the port.

### Canvas Mirror DOM (`Adapt content for screen readers`)

- Figma's React `WindowedAccessibilityRoot` renders a windowed mirror of the scenegraph next to `input[role="application"]` when the internal atom (`webpack module 384440` export `A4`) is true. Nodes are `div[role="group"][data-nodeid][data-parentid]` (`<article>` for text) with `aria-label="<name>, <type>"`, `<dl>` dimensions and percentage CSS positioning.
- Window contents = anchor node (`accessibilityState().pickCursorFocusedNode` or `mirror.sceneGraphSelection[0]`), its `prev` and `next` siblings, and its single first child (wrapped in its parent).
- Preferences toggle is disabled when `zj` atom (module `384440`) is `"platform_error"` or `"render_error"` ("Uses your system settings"). `module 8453` `X7({ enabled, scope: "SESSION" })` dispatched on Figma's Redux store sets `A4` in memory only and bypasses the disabled UI switch without touching `localStorage["enable.screenreader"]` or `PUT /api/user`.
