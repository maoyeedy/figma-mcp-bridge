# Running Figma with the bridge

Install, patch, launch and repair Figma desktop and the bridge plugin on Windows. Recipes run in this
clone; from another repo use `just -f <clone>/justfile <recipe>`. How the launch scripts work
inside: `tools/relaunch-plugin/CLAUDE.md`.

## Everyday

| Want                                             | Run                                                                                                                     |
| ------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------- |
| Figma closed, or no plugin connected             | `just open` (starts Figma when closed, then the plugin)                                                                 |
| Figma open, plugin gone or stuck                 | `just relaunch`                                                                                                         |
| A given file when several are open               | `node tools/relaunch-plugin/relaunch.mjs --file "<title part or file key>"`                                             |
| See what is attached                             | `just connected`                                                                                                        |
| Unity UI Toolkit Connector instead of the bridge | `just connector`; `just relaunch` switches back                                                                         |
| Library file to a zip for agents                 | `just export`, `just export "<title part>"` or `just export "<figma.com/design link>"` (starts and opens what it needs) |

- Run one plugin at a time: the bridge and the Unity connector stall each other.
- `just connector` exits 1 even when it worked: the check only looks for the bridge.
- `just open` and `just relaunch` confirm through the bridge server. With no MCP client running there
  is no server, so they launch the plugin and still exit 1. `just export` starts its own server.
- The restored tab must be a design file; an empty Figma gives exit 3.
- Everything here needs Figma started from the "Figma (bridge)" shortcut, which opens debug port 9222.
  The port gives any local process control of the Figma session, so go back to the normal shortcut
  when done.

- A link must be a file this account can open. For a `figma.com/community/...` page, click "Open in Figma"
  first and use the link of the copy. A link closes the plugin in other open files.

## First setup

1. `just figma-install`: the team Figma build through winget, plus a pin against winget upgrades.
   Figma still updates itself; a newer build is fine.
2. `just build`: builds `server/dist` and `plugin/dist` for this checkout.
3. In Figma: Plugins > Development > Import plugin from manifest > `plugin/manifest.json` in this clone.
4. Install the server command on PATH: `bun add -g figma-mcp-bridge` (the published fork; `just link`
   in `server/` links this checkout instead for live server edits).
5. Register it user-wide in `~/.claude/skills/global/.mcp.json`, which every project and claude-compat
   harness reads; a project `.mcp.json` entry of the same name overrides it:

   ```json
   "figma-bridge": {
     "type": "stdio",
     "command": "figma-mcp-bridge",
     "args": [],
     "env": { "FIGMA_BRIDGE_ENABLE_RUN_SCRIPT": "1" }
   }
   ```

6. `just patch` with Figma closed: writes the debug-port patch and the "Figma (bridge)" shortcut.
   Optional; without it, start the plugin by hand (`Ctrl+Alt+P` runs the last plugin).

## When it fails

| Symptom                                                                                              | Cause                                                                                        | Fix                                                                           |
| ---------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| Port 9222 never answers, right after a Figma update                                                  | The new version folder has an unpatched `app.asar`                                           | `just patch-check`, close Figma, `just patch`, `just open`                    |
| `Figma is running without the CDP port`                                                              | Started from the normal shortcut                                                             | Quit Figma (below), `just open`                                               |
| The same, but no Figma window is open                                                                | Figma stays in the tray after its window closes                                              | Quit it from the tray, or by PID (below)                                      |
| Port 9222 never answers although the patch and the flag are there                                    | `figma_agent.exe` (Figma's font helper) outlived the previous Figma and still holds the port | End that one PID (below), restart Figma                                       |
| `not in the Plugins menu`, and Development shows the plugin with a warning sign and "Plugin missing" | The clone moved; Figma keeps the old absolute path                                           | Import the manifest again, or edit the settings (below)                       |
| Plugin launches but does not connect                                                                 | No bridge server                                                                             | Start an MCP client, or check `just connected`                                |
| `run_script is disabled`                                                                             | The server that owns the port was started without the variable                               | Set `FIGMA_BRIDGE_ENABLE_RUN_SCRIPT=1` in every client's config, restart them |
| Plugin dead after a bare `bun run build`                                                             | Hot reload fired while `dist/` was empty                                                     | `just relaunch`; build through `just`                                         |

### Quit Figma

Closing the window, or `taskkill` without `/F`, only hides Figma in the tray. With the debug port up,
send `Browser.close` to the `webSocketDebuggerUrl` from `http://127.0.0.1:9222/json/version`. Otherwise
use the tray icon. Force a PID only when no document window is open. Tabs come back on the next start.

### Find what holds port 9222

`netstat -ano | rg ":9222.*LISTEN"` can name a PID that no longer exists: the socket was inherited.
The holder is then a child of that PID:

```powershell
Get-CimInstance Win32_Process | Where-Object ParentProcessId -eq <pid> | Select-Object ProcessId, Name
```

### Repair the plugin path in Figma's settings

Imported plugins live in `%APPDATA%\Figma\settings.json` under `localFileExtensions`: one entry with
`fileMetadata.type` `manifest`, and the `code` and `ui` entries its `codeFileId` and `uiFileIds` name.

1. Quit Figma fully; it rewrites this file on exit.
2. Copy `settings.json` as a backup.
3. In those three entries change only the folder part of `manifestPath` to this clone. Keep the ids
   and the escaped backslashes; other entries are leftovers of older imports.
4. Check that the file still parses, then `just open`.
