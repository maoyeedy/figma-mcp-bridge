# CLI and configuration reference

For rare human-run operations and troubleshooting. Agents should rely on MCP tools (`open_figma`, `run_script`, `list_files`, ...), the bundled `figma-bridge` skill, and `figma-mcp-bridge --help`.

## Setup and repair

`figma-mcp-bridge setup` lists missing items; `figma-mcp-bridge setup --apply` applies them (quit Figma completely, including tray, first: it locks `app.asar` and rewrites `settings.json`):

- Patches `resources/app.asar` (replaces `removeSwitch("remote-debugging-port")` with a same-length decoy name so Figma accepts `--remote-debugging-port=9222`; `app.asar.bak` is the original).
- Creates a separate Start-menu shortcut `Figma (bridge)` with debug port 9222. The everyday Figma shortcut stays unpatched.
- Copies the plugin to `%LOCALAPPDATA%/figma-mcp-bridge/plugin` and imports it in `%APPDATA%/Figma/settings.json` (`localFileExtensions`). Backups end in `.bak`.
- Figma self-updates overwrite the `app.asar` patch; `open` re-applies it when starting Figma.

`figma-mcp-bridge status [--json]` is read-only (exit `0` ready, `2` needs `setup` or `open`, `1` error). Common failure fixes:

| Symptom                                                             | Fix                                                                                                                                                                                                       |
| ------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Figma is running without the debug port`                           | Quit Figma from its tray icon, then `figma-mcp-bridge open`                                                                                                                                               |
| `port 9222 belongs to another program` or held by `figma_agent.exe` | Close the holder; inherited sockets survive Figma restarts                                                                                                                                                |
| `Plugin missing` (`⚠ Figma MCP Bridge`)                             | Plugin files were overwritten while running. Quit Figma cleanly (`Browser.close` on `127.0.0.1:9222/json/version` `webSocketDebuggerUrl`) and run `open` again                                            |
| `run_script is disabled` on `open`                                  | Set `FIGMA_BRIDGE_ENABLE_RUN_SCRIPT=1` on **every** MCP client config and reconnect clients. `open` refuses to start a second plugin copy beside a stuck one                                              |
| `Plugins` menu missing                                              | View-only Community files hide `Plugins`; pass an editable file link to `open`. Multiple open plugins can also stall each other; `open` closes the bridge in other files when starting a different plugin |

## `open` flags

```
figma-mcp-bridge open [link|key|title] [--restart] [--plugin <name>]
                      [--new design|board] [--adapt-for-screen-reader]
```

- `open_figma` MCP tool takes the same options (`file`, `restart`, `plugin`, `create`, `adaptForScreenReader`). `create` and `file` are mutually exclusive.
- New files are unsaved local drafts: `fileKey` starts with `unsaved-` until saved in Figma (Ctrl+S). Use the `fileKey` returned by `open_figma` or `list_files`.

## Other CLI commands

```
figma-mcp-bridge export [file] [out.zip] [--page <name>]   # zip for offline reading (default ~/Downloads)
figma-mcp-bridge call <tool> [json] [-n ids] [-f fileKey] [--strict]
figma-mcp-bridge recipe list
figma-mcp-bridge recipe <name> [--args '<json>'] [--page <id|name>] [--transaction] [--allow-remove]
```

`call` and `recipe` talk to the bridge leader on port 1994. CLI `call` resolves `codePath` in its current working directory and sends inline `code`.

## MCP configuration and tokens

`FIGMA_BRIDGE_TOOLS` values: omit for all tools, `"core"` for 10 tools (`run_script`, `open_figma`, `list_files`, `get_metadata`, `get_selection`, `get_node`, `get_layout_tree`, `get_screenshot`, `save_screenshots`, `create_image`), or a comma-separated list (`core,set_reactions`). It only filters MCP tool discovery per client; `/rpc` and `figma-mcp-bridge call` are unfiltered.

Multiple MCP clients can run at once: the first binds `127.0.0.1:1994` as leader, later ones proxy over `/rpc`. Only the leader's `run_script` flag applies to `/rpc`.

Non-loopback leader binding (`FIGMA_BRIDGE_HOST`) requires `FIGMA_BRIDGE_ALLOW_REMOTE=1` and is intended only for isolated networks; `/rpc` and `/ws` have no token auth by design.
