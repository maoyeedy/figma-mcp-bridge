# Architecture and research notes

Standalone project maintained for **Windows 10/11 + Figma Desktop** (Figma Design and FigJam boards). Not synced with any upstream repository; `gethopp/figma-mcp-bridge` is credited in `CREDITS.md` as the origin of the plugin domain handlers and server skeleton.

## Product boundary

- **Windows only.** `setup`, `open`, `status` and `open_figma` assume Windows paths, Win32 shortcut/registry behavior, PowerShell process/port checks and `tasklist`. Do not add macOS/Linux branches or instructions.
- **Figma Desktop only** (not the browser): the bridge needs Figma's local `app.asar`, `%APPDATA%/Figma/settings.json`, local plugin manifest import and `figma://` protocol handler.

## Request path

1. **MCP clients** connect to a bridge process over stdio (`server/src/index.ts`).
2. **Leader election** (`election.ts`, `node.ts`): the first bridge process binds `127.0.0.1:1994` and becomes the **Leader** (owns `bridge.ts` WebSocket connections to plugin UI windows). Later processes become **Followers** (`follower.ts`) forwarding over HTTP `POST /rpc` to `127.0.0.1:1994`.
   - `/ping` returns `{ status, version, runScriptEnabled, connectedFiles }`.
   - `/rpc` rejects requests with an `Origin` header or non-loopback remote address; `run_script` is refused unless the **leader** was started with `FIGMA_BRIDGE_ENABLE_RUN_SCRIPT=1`.
   - Only one plugin WebSocket per `fileKey` is kept; unsaved local drafts have `figma.fileKey === undefined`, so `code.ts` assigns a session key `unsaved-<base36>-<rand>`.
3. **Plugin sandbox ↔ UI**: `plugin/src/main/code.ts` runs inside Figma's JS sandbox (no DOM, no network, `documentAccess: "dynamic-page"`). `dispatch.ts` routes `type` to a handler in `registry.ts`. `plugin/src/ui/App.tsx` relays WebSocket messages between `ws://localhost:1994/ws` and the sandbox via `postMessage`.
4. **Desktop control (CDP on port 9222)**: Figma strips `--remote-debugging-port` unless `resources/app.asar` has `removeSwitch("remote-debugging-port")` patched to `removeSwitch("remote-debugXing-port")`. `server/src/desktop/` uses `http://127.0.0.1:9222/json` and CDP WebSocket to bring tabs forward and drive Figma's FPL menus.

## Module map

- `server/src/desktop/` -- CLI (`cli.ts`, `status.ts`, `setup.ts`, `open.ts`, `exportLibrary.ts`, `recipes.ts`), Figma process/asar handling (`figma.ts`, `plugin.ts`), minimal CDP client (`cdp.ts`), `open_figma` MCP tool (`tool.ts`).
- `server/src/tools.ts`, `schema.ts` -- MCP tool registrations, Zod schemas, `rpcToArgs` wire mapping, screenshot/image/SVG helpers.
- `server/src/toolset.ts` -- `FIGMA_BRIDGE_TOOLS` filtering (`core` = 10 tools; `/rpc` is unfiltered).
- `server/src/spillScreenshots.ts` -- writes large `get_screenshot` base64 payloads to `.shots/` and returns file paths.
- `plugin/src/main/` -- sandbox handlers by domain; `runScriptSupport.ts` adds `openPage`, `transaction` and script-relative stack frames for `run_script`.
- `skills/figma-bridge/` -- agent skill and `run_script` recipes. `server/scripts/bundle-plugin.ts` copies `skills/` into `server/dist/skills/` so `figma-mcp-bridge recipe` and npm `files: ["dist"]` carry them.

## Live probe tooling (`tools/fprobe.ts`)

`bun tools/fprobe.ts <subcommand>` is the unified live probe CLI (run directly, never through `just` `*args` wrappers); `tools/run-cli.mjs` (`just cli`) runs `server/dist` and supports `--no-build` / `--skip-build` to run `server/dist/index.js` from the checkout without touching the global package. Modules under `tools/fprobe/`:

- `cdp.ts` -- minimal CDP WebSocket client using global `WebSocket` with integer sequence ids.
- `dom.ts` -- AX tree, DOM snapshot, and visibility-guarded input (`click`/`menu` refuse hidden tabs with a `next:` hint unless `--activate` or `activate --tab` is used).
- `menu.ts` -- FPL menu path runner: label strip, hover + `ArrowRight` for submenus, and chevron-avoiding leaf click at `x = r.x + min(w/2, 40)` with `buttons: 1` on press and `buttons: 0` on release.
- `winshot.ts` -- OS window screenshots via PowerShell `PrintWindow` (`PW_RENDERFULLCONTENT`) from a temp `.ps1` script, capturing the title bar even when partially covered, with `CopyFromScreen` fallback.
- `session.ts` -- session ledger and `session clean` cleanup: dry-run unless `--apply`; soft-trashes only recorded non-`unsaved-` keys via recoverable Trash, closes only recorded tabs (verified gone) and recorded plugins, never touching baseline targets/keys.

## Figma desktop internals learned from live probing (do not rediscover)

Verified on Figma Desktop `126.13.7` (Electron 45, Chrome 156). Keep these facts current when bumping `justfile` `figma_version`.

### Creating new files and boards

- **Official deep links**: `figma://design/new` creates a new Figma Design file; `figma://board/new` (also `/jam`) creates a new FigJam board. In `app.asar`'s main bundle, the external URL handler (`Vr(url, { isExternalOpen })`) rewrites `<protocol>://` to `https://www.figma.com/` and routes `design/new`, `file/new`, `board/new|jam`, `slides/new`, `site/new` through normal tab opening.
- **Implementation**: call `shellOpen("figma://design/new")` or `shellOpen("figma://board/new")` (`cmd /c start "" <url>`). Works in a running Figma without clicking menus and without restarting Figma.
- **Finding the new tab**: `figma://board/new` opens `/board/new?...&localFileKey=LOCAL_...` first and navigates a few seconds later to `/board/<realKey>/...`. During that navigation the CDP **target id can change** (so `webSocketDebuggerUrl` does not stay constant), while `localFileKey` stays constant. New files are all titled `Untitled` and `figma.fileKey` is `undefined` until saved, so `connectedFiles()` returns a session key `unsaved-...`.
- Therefore `openNewFile` snapshots `listPages()` URLs, finds the new URL carrying `localFileKey` (visible), then waits for the tab with that same `localFileKey` to settle on `/board/<12+char key>/` (or `/design/<key>/`, `findNewPage` in `open.ts`), and only then calls `startPlugin` on that settled `Page`. Do not match by title, `figma.fileKey` or the initial `webSocketDebuggerUrl`.
- **Opening `/board/<key>`**: `open` supports `/board/`, `/design/` and `/file/` URLs. For a draft URL carrying `localFileKey=LOCAL_...`, `open` matches by tab URL/title and connects under an `unsaved-...` bridge key; tell callers to use the returned `fileKey` for subsequent tool calls.

### Figma 126 menus (FPL components)

- **Main menu structure on editable Design files**: `Actions...`, `File`, `Edit`, `View`, `Object`, `Text`, `Arrange`, `Vector`, `Plugins`, `Widgets`, `Preferences`, `Libraries`, `Help and account`.
  - **View-only files hide `Plugins`** (e.g. Community files the user has not duplicated, like `... (Community)` opened read-only). `open` on those fails with a specific error.
  - **Submenus ignore DOM `.click()`**: `li[role=menuitem][aria-haspopup="menu"]` only expands on pointer hover (`Input.dispatchMouseEvent` `mouseMoved` at item center) or keyboard focus + `ArrowRight` (`Input.dispatchKeyEvent`). Activation of leaf items uses CDP `mousePressed` + `mouseReleased`.
  - **`innerText` includes icon glyphs**: items can read `"⚠  Figma MCP Bridge"` or include icon/chevron spans. Strip leading non-letter/non-number characters before comparing labels.
- **Overwriting plugin files while running breaks the menu entry**: replacing `code.js`/`manifest.json` in `%LOCALAPPDATA%/figma-mcp-bridge/plugin` while the plugin is open in Figma can make Figma show `⚠ Figma MCP Bridge` -> `Plugin missing` until Figma restarts. Close Figma cleanly (`Browser.close` on `/json/version`'s `webSocketDebuggerUrl`) before replacing plugin files when debugging this state.

### CDP and desktop gotchas

- Closing Figma's window or `taskkill /IM Figma.exe` (without `/F`) only hides it to the tray and does **not** close the debug port or release `settings.json`. Use `Browser.close` (or `/F` only after document windows are closed).
- `figma_agent.exe` (font helper) inherits and holds port 9222 after Figma exits; `releaseDebugPort()` kills only helpers whose dead parent owned the port.
- Never run live Figma probes from parallel agents/worktrees: one Figma desktop app, one debug port, one menu state. Subagents run offline tests only; one agent performs sequential live probes on a dedicated page and restores original page child counts afterward.
- `figma-mcp-bridge` on PATH is Bun's global package, not the checkout: use `just cli <cmd>` (`tools/run-cli.mjs`, which rebuilds only when `server/dist` is older than sources -- or never with `--no-build`/`--skip-build` -- runs `tools/install.ts --cli-only` unless `--no-build`/`--skip-build` is set, and runs `dist/index.js` directly with Node, propagating exit codes). Never pass args to a just recipe via `{{ args }}` interpolation or multi-line `exit` blocks (quoted JSON splits and exit code 2 collapses to 1); `justfile`'s `cli` recipe forwards `@($args | Select-Object -Skip 1)` on one line under `[positional-arguments]`.

### Shell tab strip, desktop bridge, drafts and `/rpc` (verified from `app.asar`)

- **`shell.html` CDP target** (`file://.../app.asar/shell.html`) is the tab-strip renderer and exposes `window.__figmaShell` via contextBridge (preload `shell_app_binding_renderer.js`, IPC `shell:*`):
  - `getOpenTabsByWindow()` -> `{ activeWindow, tabsByWindowId }` with `tabId` and `path`.
  - `closeTab(tabId, windowIdOrNull, source)`, `showTab(tabId, null, "tab")`, `closeCurrentTab()`.
  - Caveat: `closeFileTab` checks unsaved changes and can show a native confirm dialog unless forced (shell `closeTab` IPC doesn't pass `shouldForceClose`). Never call `closeWindow()` on the last window -- it quits Figma.
- **`https://www.figma.com/...` page targets** expose `window.__figmaDesktop`, a MessageChannel-backed bridge with `postMessage`/`promiseMessage`, not an enumerable command list.
- **Unsaved local drafts** (`?localFileKey=LOCAL_...`, `figma.fileKey === undefined`) have bridge `unsaved-...` keys and CANNOT be soft-trashed via `/api/files_batch` until saved with a real key. Cleanup closes their tabs instead and only trashes real file keys via `DELETE /api/files_batch` with body `{ files: keys.map(key => ({ key })), trashed: true }` (recoverable Trash only, never permanent delete; `fetch` works in background/hidden tabs).
- **`/rpc` parity and strictness**: `/rpc` resolves server-side file params like MCP: `create_svg` `source` -> `svgText`, `create_image`/`set_image_fill` `source` -> `imageBase64`, `import_html_layers` `source` -> `layers`, and `run_script` `codePath` -> `code` (guarded by cwd containment). Unknown parameter keys produce non-blocking `warnings` on `/rpc` responses and stderr on `figma-mcp-bridge call`; `--strict` (or `strict: true` on `/rpc`) rejects them with close-match hints (e.g. `switchTo` -> `setAsCurrent`).
- **`run_script` extras**: optional `trace: true` injects `trace(message)` -> UI -> bridge stderr `[run_script trace +Nms] ...`; results carry non-blocking `warnings` from `runScriptLint.ts`; and best-effort `figma.closePlugin()` rescue runs after the 3-minute request timeout.

### Plugin API truths (also in `docs/plugin-api-traps.md` and `SKILL.md`)

- `GridTrackSize` properties (`type`, `value`) are non-configurable host accessors: `delete tracks[i].value` throws `"could not delete property"`. Set `tracks[i].type = "HUG"` (Figma keeps `value: 1` on HUG tracks) and only assign `.value` for `FIXED`/`FLEX`. Set `gridAutoTracks = "NONE"` before setting `gridRowCount`/`gridRowSizes`.
- Dynamic-page: `figma.getNodeById` (sync) throws; use `await figma.getNodeByIdAsync(id)` and `await page.loadAsync()` before reading another page's `.children`. Pass `setAsCurrent: true` to `create_page` to switch pages (`open`/`run_script` `page` param also switches).
- Iconify's default SVG uses `width="1em" height="1em"` (Figma imports that at 12px); `create_svg` requests `?width=24&height=24` or callers should pass `width`/`height`.
