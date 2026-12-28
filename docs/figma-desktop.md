# Figma desktop and the bridge

How the bridge sets up, starts and repairs Figma desktop on Windows. Commands: `figma-mcp-bridge --help`.

## What setup changes

`figma-mcp-bridge setup` lists each item and its state; `--apply` does what is missing.

| Item                                                     | Why                                                                                                                                    |
| -------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| `resources/app.asar` of the newest Figma                 | Figma strips `--remote-debugging-port` from its command line. One switch name is changed, same length; `app.asar.bak` is the original. |
| `Figma (bridge)` in the Start menu                       | Starts Figma with debug port 9222. The everyday shortcut stays without it.                                                             |
| `%LOCALAPPDATA%/figma-mcp-bridge/plugin`                 | Figma keeps the absolute path of an imported plugin, so the plugin lives in one fixed folder.                                          |
| `localFileExtensions` in `%APPDATA%/Figma/settings.json` | The same entries "Import plugin from manifest" writes. The old file is kept as `settings.json.bak`.                                    |

The first and last need Figma closed: it locks or rewrites those files.

## `status`

`figma-mcp-bridge status [--json]` checks everything without changing anything: Figma's version and running
state, the `app.asar` patch state, who holds port 9222, the `Figma (bridge)` shortcut, plugin file
freshness and its installed stamp, whether the plugin import is in `%APPDATA%/Figma/settings.json`,
and on port 1994 the bridge server's version, its `run_script` state and connected files.

Exit codes: `0` when the bridge is ready to use (patched, running with debug port, plugin current and
imported, server running with `run_script` enabled and at least one file connected), `2` when setup or
`open` is still needed (the `next:` line says what to run), `1` on an unexpected error such as Figma not
being installed.

## What `open` does

1. It stops at once when the plugin is connected to the wanted file, unless `--restart` is given or the package carries a different or later plugin. Rebuilt plugin files change a content hash in `version.txt`, so a `just install` rebuild is detected even when the version did not change.
2. When Figma is closed, it patches a new `app.asar` if Figma updated itself, ends a leftover `figma_agent.exe` that still holds port 9222, then starts the `Figma (bridge)` shortcut.
3. It brings the wanted design or FigJam board tab forward (`figma.com/board/<key>` links and `figma://board/<key>` deep links are supported alongside `/design/` and `/file/`), because a background tab has no Plugins menu.
4. It updates the plugin folder when the package carries a different or later plugin, never when the installed stamp is a strictly newer version.
5. It closes the bridge plugin in that file. This needs `FIGMA_BRIDGE_ENABLE_RUN_SCRIPT=1` on the server that owns port 1994. Other files stay connected, except when `--plugin` starts a different plugin. If closing fails (for example `run_script` is disabled) or the old plugin is still connected after 10 seconds, `open` stops with an error instead of starting a second copy beside the old one.
6. It drives Main menu > Plugins > Development > the plugin with CDP mouse events (FPL submenus ignore DOM `.click()` in Figma 126.13.7), and waits until the server lists a new connection. Verified live on both Design files and FigJam boards on Figma Desktop 126.13.7.

## Creating new files (`open --new`)

`figma-mcp-bridge open --new board` or `open --new design` (or the `open_figma` MCP tool with `create: "board" | "design"`) starts Figma with the bridge if needed, opens Figma's official `figma://board/new` or `figma://design/new` deep link and identifies the **new CDP page target by URL diff** (`findNewPage` in `server/src/desktop/open.ts`) rather than by title or file key. It then runs the plugin on that exact `Page` target and waits for its connection.

- Why target diff: new files are all named `Untitled` and their local draft URL carries `?localFileKey=LOCAL_...` while `figma.fileKey` is `undefined` inside the plugin. Our plugin therefore reports a session fallback `fileKey` (`unsaved-...`) in `list_files` until the file is saved in Figma.
- Use the `fileKey` returned in `list_files` / `open_figma` for subsequent calls, and pass `create` without `file` (the two are mutually exclusive).

- Run one plugin at a time: the bridge and the Unity UI Toolkit Connector stall each other. `open --plugin "Unity UI Toolkit Connector"` switches to it, and `open` switches back.
- A `figma.com/community/...` page has no file to open: click "Open in Figma" there and use the link of the copy.
- The debug port gives every local process control of the Figma session. A web page cannot reach it: the port rejects foreign `Host` headers and WebSocket origins. Start Figma from the everyday shortcut when you are not using the bridge.
- Menus are driven with CDP mouse events in the page because nothing else works: Figma ignores injected OS keys, browser shortcuts ignore keys sent through the port, Quick Actions sends an unmatched name to Figma's AI, and Figma 126.13.7's FPL submenus ignore DOM `.click()`.
- Do not overwrite `code.js` or `manifest.json` in the plugin folder while the bridge plugin is running in Figma: Figma notices the change mid-session and can show the plugin under a `⚠` submenu as `Plugin missing`. Quit Figma cleanly (`Browser.close`) before replacing plugin files if that happens.

## When it fails

| Symptom                                                     | Cause                                                                                                                | Fix                                                                                                                                                                         |
| ----------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Figma is running without the debug port`                   | Started from the everyday shortcut, or still in the tray after its window closed                                     | Quit it from the tray icon, then `open`                                                                                                                                     |
| `did not open port 9222`                                    | Another process inherited the port from an earlier Figma, or the first start after an update is slow                 | Run `open` again; if it repeats, find the holder (below), end that PID, quit Figma, `open`                                                                                  |
| `port 9222 belongs to another program`                      | A browser with the same debug port                                                                                   | Close it                                                                                                                                                                    |
| `the debug-port patch does not fit`                         | Figma changed its startup code                                                                                       | Update the two strings in `server/src/desktop/figma.ts`                                                                                                                     |
| `is not in the Plugins menu`                                | The import is missing, points at a moved folder, or `open` targeted a view-only Community file (no Plugins menu)     | Run `figma-mcp-bridge open "<link of a file you can edit>"`, or `figma-mcp-bridge setup`                                                                                    |
| `the Plugins menu was not found (view-only files...)`       | The foreground tab is a view-only file (e.g. a Community file you do not edit) where Figma hides `Plugins`           | Pass an editable file link or title to `open`                                                                                                                               |
| Plugin listed as `⚠ Figma MCP Bridge` -> `Plugin missing`   | Plugin files were overwritten while the plugin was running, or Figma cached a failed load                            | Quit Figma cleanly with `Browser.close` (`docs/figma-desktop.md`), then run `figma-mcp-bridge open`                                                                         |
| `run_script is disabled`                                    | The server that owns port 1994 was started without the variable                                                      | Set `FIGMA_BRIDGE_ENABLE_RUN_SCRIPT=1` in every client's config, restart them                                                                                               |
| `could not close the old plugin` (`run_script is disabled`) | `open` could not close the running bridge plugin because port 1994's server lacks `FIGMA_BRIDGE_ENABLE_RUN_SCRIPT=1` | Set the variable in every MCP client's config and restart those clients (run `status` to confirm `run_script: yes`), or quit the plugin by hand and rerun `open`            |
| Rebuilt plugin did not restart on `open`                    | Previously `open` compared version numbers only, so a rebuild with the same version was skipped                      | Fixed: `version.txt` stores a content hash of the bundled plugin, so `open` updates and restarts a rebuilt plugin; run `figma-mcp-bridge status` to compare stamp and files |
| Server version differs from package in `status`             | The oldest running MCP client still owns port 1994 and answers `/ping` with its own server version                   | Restart the MCP clients (e.g. `/mcp` reconnect) so the current package's server owns port 1994                                                                              |

### Quit Figma

Closing the window, or `taskkill` without `/F`, only hides Figma in the tray. With the debug port up, send
`Browser.close` to the `webSocketDebuggerUrl` from `http://127.0.0.1:9222/json/version`. Otherwise use the
tray icon. Force a PID only when no document window is open. Tabs come back on the next start.

### Find what holds port 9222

`netstat -ano | rg ":9222.*LISTEN"` can name a PID that no longer exists: the socket was inherited.
The holder is then a child of that PID:

```powershell
Get-CimInstance Win32_Process | Where-Object ParentProcessId -eq <pid> | Select-Object ProcessId, Name
```
