# Installing figma-mcp-bridge

You are an agent installing `figma-mcp-bridge` for your user. Do this yourself rather than handing steps back to the user. `figma-mcp-bridge` is Windows-only (Windows 10/11 + Figma Desktop); if this machine is not Windows, tell the user and stop.

## 1. Check prerequisites

- Figma Desktop (`Figma.exe`) is installed. The browser version cannot run local plugins.
- Node.js >= 20 or Bun 1.5+ is installed (`node --version`, `bun --version`).

## 2. Install the package

Pick one way to run the CLI/MCP binary (it runs on plain Node, no Bun needed at runtime):

- Global (best for MCP configs so they use a stable command path):
  - `npm install -g figma-mcp-bridge` or `bun add -g figma-mcp-bridge`
  - Use `figma-mcp-bridge` in MCP config afterwards.
- No global install (`npx` / `bunx`):
  - Use `"command": "npx"`, `"args": ["-y", "figma-mcp-bridge"]` in MCP config. (The binary is plain Node with `#!/usr/bin/env node`.)

`figma-mcp-bridge setup --apply` copies the plugin out of wherever the package is currently installed into `%LOCALAPPDATA%/figma-mcp-bridge/plugin` and registers that fixed path in Figma's `settings.json`. `npx` works for `setup`, but a globally installed package keeps `npx`/cache-cleanups from ever causing mismatched versions; prefer global for MCP.

## 3. Patch Figma Desktop and register the plugin

1. Make sure Figma is fully closed, including its tray icon (it locks `app.asar` and rewrites `settings.json` while running).
2. Run `<bin> setup` (dry run) then `<bin> setup --apply`, where `<bin>` is `figma-mcp-bridge` or `npx -y figma-mcp-bridge`.
3. `setup --apply` patches `app.asar` to keep `--remote-debugging-port=9222`, creates a `Figma (bridge)` Start-menu shortcut, copies the plugin into `%LOCALAPPDATA%/figma-mcp-bridge/plugin`, and adds it to Figma's `settings.json`. Do not add the debug flag to the user's everyday Figma shortcut.

## 4. Register the MCP server in the user's client

Use these environment variables:

- `FIGMA_BRIDGE_ENABLE_RUN_SCRIPT: "1"` (opt-in `run_script`; must be set on every client that runs the bridge because the first client owns leader port 1994).
- `FIGMA_BRIDGE_TOOLS: "core"` (optional: 10 tools, ~3,000 tokens instead of ~30,000; omit for all tools).

MCP server definition (`mcpServers` for Cursor/Windsurf/Claude Desktop; equivalent for other clients):

```json
{
  "figma-bridge": {
    "command": "figma-mcp-bridge",
    "args": [],
    "env": {
      "FIGMA_BRIDGE_ENABLE_RUN_SCRIPT": "1",
      "FIGMA_BRIDGE_TOOLS": "core"
    }
  }
}
```

For `npx` instead of global install, replace `command`/`args` with `"command": "npx", "args": ["-y", "figma-mcp-bridge"]`.

Ready-made CLI commands when present:

- Claude Code: `claude mcp add figma-bridge -e FIGMA_BRIDGE_ENABLE_RUN_SCRIPT=1 -e FIGMA_BRIDGE_TOOLS=core -- figma-mcp-bridge` (or `-- npx -y figma-mcp-bridge`).
- Codex: `codex mcp add figma-bridge --env FIGMA_BRIDGE_ENABLE_RUN_SCRIPT=1 --env FIGMA_BRIDGE_TOOLS=core -- figma-mcp-bridge` (or `-- npx -y figma-mcp-bridge`).

If you cannot reconnect this MCP server from your own session, tell the user to reload/reconnect `figma-bridge` in their MCP client after you finish the remaining steps.

## 5. Install the agent skill

The skill teaches the agent to use `run_script` and bundled recipes safely.

- Preferred (works with any agent harness `skills` supports): run `npx skills add maoyeedy/figma-mcp-bridge --skill figma-bridge -g -y` (or without `-g` for a project-only install). For non-interactive selection of a specific agent, pass `-a <agent>` (e.g. `-a claude-code`).
- If you installed the npm package globally (`npm install -g` or `bun add -g`), it also ships `dist/skills/figma-bridge/` next to `package.json` in the global package folder (locate with `npm root -g`). Copy that `figma-bridge` folder into the client's skills directory (`~/.claude/skills/figma-bridge` for Claude Code, `~/.codex/skills/figma-bridge` for Codex). This works offline and matches the exact npm version.
- Manual fallback without global install: fetch `https://github.com/maoyeedy/figma-mcp-bridge/archive/refs/heads/main.zip` and extract `skills/figma-bridge/` the same way. Never clobber unrelated files in an existing skill folder.

## 6. Verify

1. Run `<bin> status` (read-only). Exit `0` means patched and healthy once Figma and the plugin are running.
2. With the MCP server connected, call `open_figma` (`{"create": "design"}` creates a fresh test file and runs the plugin in it; or `{}` to use an already-open file). Expect a `fileKey` and `url` back. Do not edit files the user already had open.
3. Tell the user what you installed, whether the MCP client still needs a reload, and that Figma should be started via the `Figma (bridge)` shortcut (or via `open_figma`) so debug port 9222 is open.

For rare CLI troubleshooting (`setup`/`open`/`status` failure table, `export`, `call`, `recipe`), see `https://github.com/maoyeedy/figma-mcp-bridge/blob/main/docs/cli.md`.
