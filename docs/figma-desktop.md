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

## What `open` does

1. It stops at once when the plugin is connected to the wanted file, unless `--restart` is given or the package carries a later plugin.
2. When Figma is closed, it patches a new `app.asar` if Figma updated itself, ends a leftover `figma_agent.exe` that still holds port 9222, then starts the `Figma (bridge)` shortcut.
3. It brings the wanted design tab forward, because a background tab has no Plugins menu.
4. It updates the plugin folder when the package carries a later plugin, never for the same or an older one.
5. It closes the bridge plugin in that file. This needs `FIGMA_BRIDGE_ENABLE_RUN_SCRIPT=1` on the server that owns port 1994. Other files stay connected, except when `--plugin` starts a different plugin.
6. It clicks Main menu > Plugins > Development > the plugin, and waits until the server lists a new connection.

- Run one plugin at a time: the bridge and the Unity UI Toolkit Connector stall each other. `open --plugin "Unity UI Toolkit Connector"` switches to it, and `open` switches back.
- A `figma.com/community/...` page has no file to open: click "Open in Figma" there and use the link of the copy.
- The debug port gives every local process control of the Figma session. A web page cannot reach it: the port rejects foreign `Host` headers and WebSocket origins. Start Figma from the everyday shortcut when you are not using the bridge.
- Menus are clicked in the page because nothing else works: Figma ignores injected OS keys, browser shortcuts ignore keys sent through the port, and Quick Actions sends an unmatched name to Figma's AI.

## When it fails

| Symptom                                   | Cause                                                                                                | Fix                                                                                        |
| ----------------------------------------- | ---------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| `Figma is running without the debug port` | Started from the everyday shortcut, or still in the tray after its window closed                     | Quit it from the tray icon, then `open`                                                    |
| `did not open port 9222`                  | Another process inherited the port from an earlier Figma, or the first start after an update is slow | Run `open` again; if it repeats, find the holder (below), end that PID, quit Figma, `open` |
| `port 9222 belongs to another program`    | A browser with the same debug port                                                                   | Close it                                                                                   |
| `the debug-port patch does not fit`       | Figma changed its startup code                                                                       | Update the two strings in `server/src/desktop/figma.ts`                                    |
| `is not in the Plugins menu`              | The import is missing or points at a moved folder                                                    | `figma-mcp-bridge setup`                                                                   |
| `run_script is disabled`                  | The server that owns port 1994 was started without the variable                                      | Set `FIGMA_BRIDGE_ENABLE_RUN_SCRIPT=1` in every client's config, restart them              |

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
