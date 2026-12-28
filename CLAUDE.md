# figma-mcp-bridge development

- This is an independent npm package (MCP server, Windows CLI, Figma plugin), not an upstream fork; edit any file directly and keep `CREDITS.md` and the GETHOPP LTD / html-figma notices in `LICENSE.md`.
- Only Windows 10/11 with Figma Desktop (Design and FigJam boards) is supported; never add macOS, Linux or browser-only code paths.
- `plugin/src/main/` alone can call the Figma Plugin API and has no DOM, filesystem or network. Do all file and network I/O in `server/`, restricted to the working directory (except bundled recipes in `dist/skills/`).
- Extend `run_script` params and tool result fields; never rename `run_script` `args`, `page`, `transaction`, `allowRemove`, its `script line L:C` error format or existing result fields that external scripts depend on.

## Gates and conventions

- Run `bun run fmt` then `just check` as the full gate (build, `bun check`, `bun lint`, `bun fmt` check, `bun test`). Toolchain is Bun 1.5 (`bun check` / `bun lint` / `bun fmt`, not eslint/tsc gates; `tsc` only emits npm `dist/`).
- Verify unfamiliar Plugin APIs with `just docs "<query>"`, `plugin/node_modules/@figma/plugin-typings/plugin-api.d.ts` and a live check before relying on them.

## Live Figma probes and shared machine state

- Use live Figma probes (`bun tools/fprobe.ts ...`, `just cli ...`, CDP on 9222, bridge on 1994) in the main agent only, never from subagents or parallel worktrees; subagents run offline tests only. Live Figma is shared machine state and even offline `just install` or `just cli` writes the shared global package.
- Never run bare `figma-mcp-bridge ...` after editing `server/`: `just cli <cmd>` refreshes the global CLI without touching plugin files. Plugin changes need `just install` (Figma closed) and restarting the plugin via `just cli open --restart`.
- Never write to files or pages the user already had; create a fresh target with `just cli open --new design` (or `--new board`) or a dedicated page, and delete only what you created.
- Bracket live probes with `bun tools/fprobe.ts session start <name>` and `bun tools/fprobe.ts session clean <name> --apply` (dry-run first without `--apply`). Read `docs/desktop-probing.md` when using `fprobe` flags, Mirror DOM observation, or debugging stale builds/port 1994.
- Close bridge plugins and tabs you opened when done. Do not close Figma or its debug port unless you started Figma for the probe and it was closed at baseline; closing only hides it to the tray unless sent CDP `Browser.close`.
- Never overwrite installed plugin `code.js` while the bridge plugin is open in Figma (triggers `Plugin missing` until Figma restarts).

## Docs, skill and release

- Keep `README.md` a one-screen install guide (do not add tool/recipe tables; tools come from MCP schemas and `skills/figma-bridge/SKILL.md`). Document rare CLI behavior in `docs/cli.md`. Keep `SKILL.md` accurate for tool/recipe behavior; `server/scripts/bundle-plugin.ts` copies `README.md` to `server/README.md` and `skills/` to `server/dist/skills/`.
- Keep plugin API traps in `docs/plugin-api-traps.md` and `skills/figma-bridge/SKILL.md`, and desktop/CDP internals in `docs/architecture.md` rather than duplicating them across `CLAUDE.md`.
- Tags are `v<version>` matching both `server/package.json` and `plugin/package.json`; `just release` publishes via npm trusted publishing (`npm-publish.yml`). E404 means broken npm trust (`npm trust list figma-mcp-bridge`).

## Security invariants

- Bind the leader to `127.0.0.1`; allow non-loopback `FIGMA_BRIDGE_HOST` only with `FIGMA_BRIDGE_ALLOW_REMOTE=1` and reject browser `Origin` headers on `/rpc`.
- Keep `run_script` opt-in (`FIGMA_BRIDGE_ENABLE_RUN_SCRIPT=1`) on both client server and leader; refuse `run_script` on a leader started without it.
- Keep `--remote-debugging-port` only on the `Figma (bridge)` shortcut; `open` may re-patch `app.asar` only while that shortcut exists.
- Keep the bridge process lifetime tied to MCP clients (no daemon), with no auth token on `/rpc` or `/ws` and no LAN exposure by default.
