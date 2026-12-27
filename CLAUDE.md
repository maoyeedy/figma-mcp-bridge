# figma-mcp-bridge -- fork development

Source of the npm package `figma-mcp-bridge`: MCP server, command line and Figma plugin in one. Using it needs no clone; this file is for changing it. Tasks run through `just` (`just --list`).

## Layout

- Server (tool schemas, descriptions, param plumbing): `server/src/schema.ts`, `server/src/tools.ts`.
- Plugin (runs inside Figma): `plugin/src/main/`; read `plugin/AGENTS.md` before changing it. Node serialization: `plugin/src/main/document/serializeNode.ts`.
- Fork-only code: `server/src/desktop/` (command line, `open_figma`, setup, library export), `server/scripts/`, `tools/`. How it behaves in Figma: `docs/figma-desktop.md`.

## Fork

- Put new fork code in the fork-only folders and touch upstream files in one or two lines, because every upstream line changed here can conflict in `just sync --apply`.
- In a sync conflict keep this fork's `name`, `version`, `repository` and `scripts` in `server/package.json`, and keep `.github/workflows/release.yml` deleted: `npm-publish.yml` publishes this fork through npm trusted publishing, so no token exists; an E404 on publish means npm does not trust that workflow (`npm trust list figma-mcp-bridge`).
- Tag releases `fork-v<version>`; plain `v*` tags belong to upstream. Raise `version` in `server/package.json` with each release, because `open` updates the installed plugin only for a higher version.
- `AGENTS.MD` holds upstream's contribution rules. Here they yield on tests (`server/src/desktop/` has its own) and on `package.json` edits.

## Figma Plugin API docs

- Before writing plugin code against an unfamiliar or version-sensitive API, run `just docs "query"`.
- Authoritative for sync vs async under dynamic-page, event timing and deprecations; prefer it over memory whenever the claim is checkable.
- Server-side-only changes do not need this.

## After a change

- Run `just install`: it puts this checkout behind the global `figma-mcp-bridge` command and updates the plugin in Figma. Never use `bun link` or a checkout path in an MCP config, because every session on the machine shares that command.
- Plugin change: `figma-mcp-bridge open --restart`, then retry the call.
- Server change (tool descriptions included): ask the user to run `/mcp` and reconnect `figma-bridge`. The oldest running client owns port 1994, so its server version answers until that client restarts.
- Verify with the smallest live call (`figma-mcp-bridge call`), then commit (Conventional Commits).

## Style

- `run_script` and the read result shapes are contracts that scripts in other repos depend on, so extend rather than rename.
- Errors surfaced by `run_script` are rewritten to script-relative `line:col` (a 2-line AsyncFunction offset is subtracted); keep that working when touching the error path.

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
