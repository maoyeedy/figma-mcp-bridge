# server/ development

- Request path: `src/tools.ts` (MCP) or `src/leader.ts` (`/rpc`) -> `src/bridge.ts` -> WebSocket -> plugin `src/ui/App.tsx` -> plugin `src/main/dispatch.ts`. Desktop-only tools (`open_figma`) go through `src/desktop/tool.ts` and act over CDP on port 9222.
- Prefer `run_script` or a bundled recipe over a new MCP tool (every MCP tool costs client tokens); add a tool only when it needs files, Figma app control, or a repeated check scripts get wrong.

## Adding or changing a bridge plugin tool

1. `src/schema.ts`: add the Zod input in `toolInputSchemas` with `.describe()` on every field, its `rpcToArgs` mapper, and update `rpcInputSchemas` if `/rpc` params differ. Keep `/rpc` param resolution in sync in `src/leader.ts` and `src/desktop/cli.ts` so `figma-mcp-bridge call` never fails schema validation.
2. `src/tools.ts`: register with `server.tool(...)`, forward via `renderResponse(() => node.sendWithParams(...))`, and name result fields and limits in the description.
3. Implement the plugin handler under `plugin/src/main/<domain>/`, register it in `plugin/src/main/registry.ts` and add it to `plugin/src/main/registry.test.ts`.
4. Update `skills/figma-bridge/SKILL.md` when workflow guidance or recipes change. Do not add tool tables to `README.md`. Add to `CORE` in `src/toolset.ts` only when `run_script` cannot do it.

## Desktop code (`src/desktop/`) and live verification

- Read `docs/architecture.md` before changing `app.asar` handling, `open` deep links or menu automation, and `docs/figma-desktop.md` when changing `setup`, `status` or repair behavior.
- Local probe commands: use `just cli <cmd>` (refreshes only global CLI) or `node tools/run-cli.mjs --no-build <cmd>` (runs `server/dist` directly without touching the global package). `just cli` refuses no arguments so it cannot start an MCP server by mistake.
- Repo `.mcp.json` runs the checkout via `node tools/mcp-local.mjs` on reconnect; user/global MCP configs outside this repo use the global `figma-mcp-bridge` binary (sync with `just sync-cli` or `just install`).
- A running leader on port 1994 serves the `server/src` code it started with and enforces its own `FIGMA_BRIDGE_ENABLE_RUN_SCRIPT` on `/rpc` and `/ping`. After editing `server/src`, run probe servers from the checkout (or reconnect the owning MCP client) rather than trusting a pre-existing leader.
