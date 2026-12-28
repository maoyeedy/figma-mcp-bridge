# figma-mcp-bridge development

`figma-mcp-bridge` is an independent npm package: MCP server, Windows CLI and Figma plugin in one repo. It is not a fork to sync with upstream. Using it needs no clone; this file is for changing it. Only Windows 10/11 with Figma Desktop (Figma Design and FigJam boards) is supported; do not add macOS, Linux or browser-only code paths. Origin and third-party credits live in `CREDITS.md`; never delete `LICENSE.md` copyright notices for GETHOPP LTD or html-figma.

## Where code goes

- Module map and live-probed Figma desktop internals (deep links, menus, CDP, unsaved drafts): read `docs/architecture.md` before editing `server/src/desktop/`, touching `app.asar` handling, or adding new-file or menu automation.
- Setup, `status` and `open` repair table: `docs/figma-desktop.md`. Instance and slot API traps: `docs/plugin-api-traps.md`.
- Request path: `server/src/tools.ts` (MCP) or `server/src/leader.ts` (`/rpc`) -> `bridge.ts` -> WebSocket -> `plugin/src/ui/App.tsx` -> `plugin/src/main/dispatch.ts` -> `registry.ts` -> one handler per domain folder.
- The sandbox in `plugin/src/main/` alone can call the Figma Plugin API; it has no filesystem and no network. The server (`server/src/`) does all file and network I/O, with local files restricted to the working directory (except bundled skill recipes, which `server/src/desktop/recipes.ts` reads from `dist/skills/`).
- Do not depend on upstream sync hooks: edit any file in this repo directly, keeping changes minimal and covered by tests.

## Add or change a tool

Prefer `run_script` (or a bundled recipe in `skills/figma-bridge/recipes/`) over a new MCP tool: every MCP tool costs client tokens. A tool earns its place when it needs files, Figma app control, or a repeated check scripts keep getting wrong.

1. `server/src/schema.ts`: add the Zod input in `toolInputSchemas` with `.describe()` on every field and its `rpcToArgs` mapper; if `/rpc` needs different params, update `rpcInputSchemas` too.
2. `server/src/tools.ts`: register with `server.tool(...)`, forward via `renderResponse(() => node.sendWithParams(...))`, and write descriptions that name result fields and limits. If a tool resolves `source` on the server (like `create_svg`), also resolve it on `/rpc` in `leader.ts` or `figma-mcp-bridge call` will fail validation.
3. `plugin/src/main/<domain>/`: implement the handler, return what changed, and throw `Error` naming the tool and node. Never re-check what the schema enforces. Apply FigJam and Design guards from `plugin/src/main/figma/editor.ts` (`write` registry kind is already blocked in Dev Mode).
4. Register in `plugin/src/main/registry.ts` as `read`, `session` or `write`, and add it to the matching list in `plugin/src/main/registry.test.ts`.
5. Add a row to its group table in `README.md`. Add to `CORE` in `server/src/toolset.ts` only when `run_script` cannot do it.

Before using an unfamiliar Plugin API, run `just docs "<query>"` and check local `plugin/node_modules/@figma/plugin-typings/plugin-api.d.ts`, then verify live: typings and memory disagree on dynamic-page, host-array mutability and timing.

## Test

- Run `just check` (`bun run check`) as the full gate: build, `bun check` typecheck, `bun lint`, `bun fmt` check and `bun:test` tests. Format before running it with `bun run fmt`.
- Toolchain is Bun 1.5: use `bun check` / `bun lint` / `bun fmt` for gates. `typescript` stays in `server/` only because `tsc -p tsconfig.build.json` emits the npm `dist/`. Test files sit beside code as `*.test.ts`; fake `figma` examples live in `plugin/src/main/runScript.test.ts` and `plugin/src/main/layout/autoLayout.test.ts`.
- Model Figma host-array immutability in fake `figma` objects when relevant: `GridTrackSize` properties are non-configurable, so plain-object fakes pass tests that throw in real Figma.
- Mocks do not show Figma's menus, tab focus or multiplayer timing: after changing `server/src/desktop/` or `run_script`, run a real probe on a dedicated new file or page (`figma-mcp-bridge open --new board` or `--new design` gives a clean target).

### Live probes never run stale builds

- Never call bare `figma-mcp-bridge ...` after editing `server/src` or `server/scripts` until you have refreshed the global install: `figma-mcp-bridge` on PATH resolves to Bun's global `node_modules/figma-mcp-bridge`, so `just build` alone leaves the global command running old code.
- Run live CLI commands as `just cli <command> [args...]` (e.g. `just cli status`, `just cli open --new board`). It skips rebuilding when `server/dist` is already newer than sources, copies only `dist` + `package.json` into the global package (`bun tools/install.ts --cli-only`, never touching plugin files), runs the installed entrypoint and propagates its exact exit code; bare `just cli` is refused so it cannot start an MCP server by mistake. `node tools/run-cli.mjs` / `just cli` also accepts `--no-build` (or `--skip-build`) to run `server/dist/index.js` straight from the checkout without building or touching the global package.
- Repo-root `.mcp.json` launches the checkout via `node tools/mcp-local.mjs` (builds server + plugin bundles when stale, never touches the global `figma-mcp-bridge` package on PATH, so local agent harnesses get checkout code automatically on reconnect). User-scope/global MCP configs outside this repo still use the global `figma-mcp-bridge` bin -- keep it synced with `just install` or `just sync-cli`.
- Use `just sync-cli` only when you need the global CLI refreshed without running a command (for example right before `just cli` in a loop, or before running `node` directly against the global package).
- `just install` is required whenever the **plugin** changed, and `setup` needs Figma closed when plugin/settings files are stale. Overwriting `code.js` while Figma has the plugin running triggers `Plugin missing`, which is why `just cli` never touches plugin files.
- A running bridge server on port 1994 keeps serving the code it was started from even after `just cli` or `just install` updates `dist/`. When `server/src` changed (including `/rpc` handlers or `/ping`), start or restart your own probe server from the checkout (`FIGMA_BRIDGE_ENABLE_RUN_SCRIPT=1 node server/dist/index.js` after stopping only your own probe server) or reconnect the owning MCP client before trusting probe results.

### Unified probe CLI (fprobe)

- Run live Figma probes through `bun tools/fprobe.ts <subcommand>` directly -- NEVER via a `just` `*args` pass-through wrapper, inline `node -e` or temporary scripts in `server/scripts/`.
- Always bracket live probes with `bun tools/fprobe.ts session start <name>` and end with `bun tools/fprobe.ts session clean <name> --apply` (dry-run without `--apply`). Clean soft-trashes only recorded non-`unsaved-` file keys with `trashed: true` from a recoverable Trash, closes only recorded tabs and verifies them gone, and closes only recorded plugins -- never touching baseline targets/keys. Wrap bridge calls in `bun tools/fprobe.ts call <tool> '<json>' --session <name>` (or `--strict` on `figma-mcp-bridge call`) so new artifacts are tracked automatically and unknown params like `switchTo` are caught.
- Subcommands: `tabs`, `shell-tabs`, `activate`, `eval --file`, `ax`, `tree`, `shot --target window|tab`, `click`, `hover`, `key`, `menu --path`, `call`, `track`, `session`, `watch`. Notes: `eval --file` evaluates file contents verbatim (use an async IIFE); `click`/`menu` refuse hidden tabs with a `next:` hint unless activated (`--activate` or `activate --tab`); OS window screenshots (`--target window`) use PowerShell `PrintWindow` and capture the title bar even when partially covered.

### Live Figma probes and parallel agents

- Only one agent may touch live Figma at a time. Subagents and worktree agents run offline tests only: never run `just install`, `just cli`, `just sync-cli`, `setup`, `open`, `status`, or any `figma-mcp-bridge` CLI command against ports 1994 or 9222, and never kill `Figma.exe` or `figma_agent.exe`. They must not run `just install` or `just cli` even offline, because both write to the shared global package behind other sessions' back.
- Never write to pages or files the user already had. Create a fresh board/file (`open --new board` / `--new design`) or a dedicated page, record baseline child counts, delete only what you created, and close what you started.
- When done with a live probe, close the bridge plugin via `run_script` `figma.closePlugin()`, close only tabs you created, and close Figma cleanly with CDP `Browser.close` so port 9222 is not left open. Never overwrite installed plugin `code.js` while Figma has the plugin open (Figma then shows `Plugin missing` until restarted).

## After a change

- Run `just install` to put this checkout behind the global `figma-mcp-bridge` command and update the installed plugin (use `just cli <cmd>` instead for server/CLI probes so plugin files are left alone). Never use `bun link` or a checkout path in MCP configs: every session on the machine shares the global command.
- Plugin change: restart the plugin with `just cli open --restart`, then test with `just cli call <tool> '<json>'` (restart any running bridge server on 1994 if server code changed too).
- Server change: ask the user to reconnect `figma-bridge` in their MCP client. The first running client owns leader port 1994 and enforces its own `run_script` env and code version on `/rpc`; `figma-mcp-bridge status` reports the running server's version and `run_script` state.

## Agent skill and recipes

- `skills/figma-bridge/SKILL.md` and `skills/figma-bridge/recipes/*.js` ship inside npm (`dist/skills/`) via `server/scripts/bundle-plugin.ts`. Keep `README.md`'s recipe table and `SKILL.md` consistent when adding recipes or tool features.
- Recipes are plain async function bodies run with `figma` and `args` in scope (no `import`/`export`), must return JSON-serializable values without `Symbol`, and may not call `.remove(` unless run with `allowRemove: true`.
- `server/src/recipes.test.ts` executes every recipe offline against fake `figma` trees and checks the `.remove(` guard: update it whenever adding or editing recipes.

## Release

- Tags are `v<version>` matching `server/package.json`. Before `just release`, raise `version` in `server/package.json` and keep `plugin/package.json` in sync.
- `npm-publish.yml` publishes with npm trusted publishing (`id-token: write`) after running `bun run check` and a plain-Node CLI smoke test; there is no npm token in GitHub secrets. An E404 means npm lost trust in the workflow: check `npm trust list figma-mcp-bridge`.
- Publishing details: `~/.claude/docs/npm.md`.

## Contracts

- External scripts depend on `run_script` and its `args`, `page`, `transaction`, `allowRemove` and `script line L:C` error format, and on existing tool result shapes: extend fields, never rename them.

## Security invariants

The bridge is a local development surface, not a multi-user service: keep it local and keep its lifetime tied to an MCP client, instead of adding auth.

- Bind the leader to `127.0.0.1`; allow a non-loopback `FIGMA_BRIDGE_HOST` only with `FIGMA_BRIDGE_ALLOW_REMOTE=1`. Reject browser `Origin` headers on `/rpc`.
- Keep `run_script` opt-in in server code (`FIGMA_BRIDGE_ENABLE_RUN_SCRIPT=1`) and refuse `run_script` on the leader unless the leader itself has the flag.
- Keep `--remote-debugging-port` only on the `Figma (bridge)` shortcut; `open` may re-patch `app.asar` only while that shortcut exists. Never persist a debug flag on the everyday Figma shortcut.
- Keep the bridge process lifetime tied to MCP clients (no background daemon). Do not add token auth on `/rpc` or `/ws`, LAN exposure by default, or hardening based on sandbox users: ACLs and user consent via `setup --apply` are the boundary.
