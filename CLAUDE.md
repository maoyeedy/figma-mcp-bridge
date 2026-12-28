# figma-mcp-bridge -- fork development

Source of the npm package `figma-mcp-bridge`: MCP server, command line and Figma plugin in one. Using it needs no clone; this file is for changing it. Tasks run through `just` (`just --list`).

- What this fork changes against upstream, and why: `docs/fork-vs-upstream.md`. Read it before a sync or before touching an upstream file, and update it when you add or drop a difference.
- How setup and `open` treat Figma desktop, and repairs: `docs/figma-desktop.md`.

## Where code goes

- Fork-only, change freely: `server/src/desktop/` (command line, `open_figma`, setup, status, recipes, export), `server/src/toolset.ts`, `server/src/spillScreenshots.ts`, `plugin/src/main/runScriptSupport.ts`, `skills/` (agent skill and `run_script` recipes, copied to `dist/skills` by `bundle-plugin.ts`), `server/scripts/`, `tools/`, `docs/`.
- Everything else is upstream's: hook in with one or two lines and put the code in a fork-only file, because each upstream line changed here can conflict in every later sync.
- Request path: `server/src/tools.ts` (MCP) or `leader.ts` (`/rpc`) -> `bridge.ts` -> WebSocket -> `plugin/src/ui/App.tsx` -> `plugin/src/main/dispatch.ts` -> `registry.ts` -> one handler per domain folder.
- The sandbox in `plugin/src/main/` alone can use the Figma Plugin API; it has no files and no network. The server alone reads and writes files, only inside its working directory.

## Add or change a tool

First ask whether `run_script` already does it: a new tool costs every client tokens. A tool earns its place when it needs files, the Figma app, or a check that scripts keep getting wrong.

1. `server/src/schema.ts`: the zod input in `toolInputSchemas`, every field with `.describe()`, and its `rpcToArgs` mapper.
2. `server/src/tools.ts`: `server.tool(...)` that forwards with `renderResponse(() => node.sendWithParams(...))`. The description is all the agent reads: name real result fields and limits.
3. `plugin/src/main/<domain>/`: the handler. Return what changed, throw an `Error` naming the tool and node, never re-check what the schema enforces. Guards for FigJam and Design: `figma/editor.ts`.
4. `plugin/src/main/registry.ts` as `read`, `session` or `write` (`write` is blocked in Dev Mode), plus the matching list in `registry.test.ts`.
5. A row in the README table of its group. Add it to `CORE` in `toolset.ts` only when `run_script` cannot do it.

- Before using an unfamiliar Plugin API, run `just docs "query"`: sync against async under dynamic-page and event timing are where memory is wrong. Then try it live, because the typings can be wrong too.

## Test

- Tests sit beside the code as `*.test.ts` (`bun:test`); `just check` (`bun run check`) builds, typechecks with `bun check`, lints with `bun lint`, checks formatting with `bun fmt` and runs all of them. A fake `figma` global for plugin code: `plugin/src/main/runScript.test.ts`.
- Toolchain is Bun 1.5 only: `bun check` / `bun lint` / `bun fmt` for gates; `typescript` stays in `server/` only because `tsc -p tsconfig.build.json` emits `dist/` (declarations and sourcemaps) for the npm package. `server/tsconfig.json` and `plugin/tsconfig*.json` are the check configs; `plugin/tsconfig.test.json` adds the test files.
- Mocks do not show Figma's timing, tabs or menus: after a change to `server/src/desktop/` or `run_script`, run the real command on a file nobody works in.
- Try writes on an empty page of a throwaway file and remove what you made.
- Parallel agents (worktrees/subagents): never share one live Figma for probes. Subagents run offline tests only and never `just install`, `open`, `setup` or `figma-mcp-bridge` commands against ports 1994/9222; one agent runs all live Figma probes sequentially after merging.

## After a change

- Run `just install`: it puts this checkout behind the global `figma-mcp-bridge` command and updates the plugin in Figma. Never use `bun link` or a checkout path in an MCP config, because every session on the machine shares that command.
- Plugin change: `figma-mcp-bridge open --restart`, then test with `figma-mcp-bridge call`.
- Server change: ask the user to run `/mcp` and reconnect `figma-bridge`. The oldest running client owns port 1994, so its server version answers `/rpc` until that client restarts; `figma-mcp-bridge setup` prints that version.

## Agent skill and recipes

- `skills/figma-bridge/SKILL.md` teaches agents the `run_script` workflow and traps; `skills/figma-bridge/recipes/*.js` are plain async-function bodies run with `figma` and `args` in scope, without `.remove(` unless `allowRemove: true`.
- `server/src/desktop/recipes.ts` (`figma-mcp-bridge recipe list`, `figma-mcp-bridge recipe <name> --args '<json>'`) reads a bundled recipe locally and sends `code` to `/rpc`, so callers do not need the file inside `process.cwd()` like MCP `codePath` does. `server/src/recipes.test.ts` runs every recipe offline against fake `figma` trees -- keep tests green when editing recipes.

## Sync and release

- `just sync` shows what upstream added; `--apply` merges it and settles the files this fork deleted and its fields in `server/package.json`. Resolve other conflicts by keeping upstream's code and putting the fork's hook back, then compare with `docs/fork-vs-upstream.md`: a hook lost in a merge often leaves the build green.
- Before `just release`, raise `version` in `server/package.json`: `open` updates the installed plugin only for a higher version. Versions 1.0.0 and 1.0.1 are taken on npm.
- Tags are `fork-v<version>`; plain `v*` tags belong to upstream.
- `npm-publish.yml` publishes through npm trusted publishing, so no token exists. An E404 on publish means npm does not trust that workflow: `npm trust list figma-mcp-bridge`.
- Naming, publishing and releasing npm packages: `~/.claude/docs/npm.md`.

## Contracts

- Scripts in other repos depend on `run_script`, its `args`, `page`, `transaction` and `script line L:C` errors, and on the read result shapes: extend, never rename.

## Security decisions (2026-11-22)

The bridge is a local development surface, not a hardened multi-user service; keep it that way instead of adding auth.

Yes:

- Bind the leader to `127.0.0.1`; a non-loopback `FIGMA_BRIDGE_HOST` requires `FIGMA_BRIDGE_ALLOW_REMOTE=1` and logs a warning (README, "The MCP Server").
- Keep `run_script` off in the server code and on in our own client configs (`FIGMA_BRIDGE_ENABLE_RUN_SCRIPT=1`), the shared `mcp` catalog entry included, because our Figma work depends on it.
- Keep the debug flag off the everyday Figma shortcut. `setup --apply` is the user's consent to the `app.asar` patch, and `open` may renew the patch only while the `Figma (bridge)` shortcut exists.
- Let the service live only as long as an MCP client runs; no daemon and no background listener.

No:

- No token or auth layer on `/rpc` or `/ws`: same-user code can read the token or patch the source, and another local user can write the install/config trees, so ACLs are the real boundary if that matters.
- No default LAN exposure and no persisted CDP port on the normal shortcut.
- No hardening aimed at unused sandbox accounts (the `CodexSandbox*` users on this machine were dead as of 2026-11-22); fix ACLs, not the bridge, if a sandbox must be a boundary.
