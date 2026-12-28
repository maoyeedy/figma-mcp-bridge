# Live Figma probing (`fprobe`) and desktop internals

Read this when running live Figma probes (`bun tools/fprobe.ts ...`) or debugging CDP/desktop behavior.
Run `bun tools/fprobe.ts help` for the authoritative flag list.

## Rules that prevent wasted sessions

- Run `fprobe` directly with `bun tools/fprobe.ts <subcommand>`: never wrap it in a `just` pass-through or inline `node -e`. Only one agent touches live Figma at a time (see root `CLAUDE.md`).
- Bracket probes with `bun tools/fprobe.ts session start <name>` and end with `bun tools/fprobe.ts session clean <name>` (dry-run) then `--apply`. Wrap bridge calls as `bun tools/fprobe.ts call <tool> '<json>' --session <name>` so new files/tabs/plugins are tracked automatically. `session clean` only soft-trashes real file keys (recoverable Trash, never `unsaved-` keys) and only closes recorded tabs/plugins, never baseline ones.
- Never write to pages/files the user already had; open a clean target with `just cli open --new design` or `open --new board`.
- Fresh files are unsaved local drafts: `figma.fileKey` is `undefined` and bridge `fileKey` starts with `unsaved-` until saved (Ctrl+S). Always pass the returned `fileKey` (`-f` or `fileKey`), never match by `"Untitled"` title.
- Figma mutates `location.href` via same-document `history.replaceState` (`node-id`, `viewport`, `p`, `view`, rotating multiplayer token `t`) and drops `localFileKey` once a draft initializes. This is not a page reload (CDP targetId survives); match tabs by fileKey path or `localFileKey`, never full URL strings (`tools/fprobe/url.ts`).
- `click`, `hover`, `key`, `menu` and `click-at` refuse hidden tabs with a `next:` hint; run `activate --tab <ref>` first (or `--activate` on `menu`). Native Figma tab strip lives in `shell.html` (`shell-tabs` lists native tabs; pass `--tab shell.html` to target its strip directly).

## `fprobe` essentials

- Inspect: `tabs`, `shell-tabs`, `ax --tab <ref> [--filter regex] [--depth N] [--bounds] [--mirror]`, `tree --tab <ref> [--selector css] [--text s]`, `shot --target <ref|window> --out .shots/x.png` (uses OS `PrintWindow` for real window title bar), `eval --tab <ref> --file script.js` (file contents verbatim, wrap multi-statement code in an async IIFE).
- Interact:
  - `click`/`hover` accept `--selector css` or `--ax-name label` plus disambiguators `--index N`, `--role <role>`, `--in-menu`, or `--node-id <figmaNodeId>` (clicks Mirror DOM `[data-nodeid]` directly). Prefer `--in-menu` or `--role menuitem` when a label exists in both a menu and the sidebar.
  - `key --key <key>` supports combos like `Control+z`, `Control+a`, `Shift+1` and `--repeat N`. Pass `--focus-canvas` before canvas shortcuts: it presses `Escape` only if focus is inside a text input, then real-clicks the canvas center so Figma routes keys to the canvas (not sidebar panels or active text edits).
  - `click-at --x N --y N [--button left|right] [--count 2] [--modifiers shift,ctrl] [--drag dx,dy]` handles coordinate clicks, double-clicks and drags on canvas.
  - `menu --tab <ref> --path "Main menu" --path "Plugins" --path "Development" --path "<plugin>" [--observe]` drives FPL menus. `--dry-run` matches only currently visible labels and dispatches zero input events (so it cannot match unopened submenu children).
- `--observe` (or `--observe-mode canvas` / `--observe-selector <css>`) on `click`, `hover`, `key`, `click-at`, `menu` returns `{ observation: { status: "unchanged"|"delta", source, waitedMs, settled, summary, hunks: [{ startLine, deleteCount, lines }], failedHttp?, pageErrors? }, ... }`. Splice rule: replace `beforeLines[startLine .. startLine + deleteCount)` with `hunk.lines`. `--also-shell` adds native tab-strip (`shell.html`) tab deltas. Settle uses a browser-side `MutationObserver` quiet window (`--observe-quiet-ms`, cap `--observe-settle-ms` default 1200 ms).

## Canvas Mirror DOM (`Adapt content for screen readers`)

Figma renders WebGL on `<canvas>` -- invisible to AX/DOM by default. Figma's **Mirror DOM** renders real React DOM mirrors (`[data-nodeid]`, `<article>` for text, `Dimensions` `<dl>` and percentage `top/left/width/height`) for a **window** of the scenegraph: the anchor node (first selected or cursor-focused layer), its `prev`/`next` siblings and its first child. Unselected nodes outside this window do not appear, and unselected moves outside it cannot be observed.

Toggle it in memory only (`scope: "SESSION"` -- never touches `localStorage` or `/api/user`):

- MCP: `open_figma({ adaptForScreenReader: true })` (works even when the plugin is already connected). `adaptForScreenReader: false` turns it off.
- CLI: `just cli open "<file>" --adapt-for-screen-reader` (or `open --new design --adapt-for-screen-reader`).
- Per-probe: `fprobe mirror --tab <ref> [--on|--off|--toggle] [--keep]` or pass `--mirror` on `key`/`click`/etc. with `--observe-mode canvas` to enable temporarily and restore automatically. `--mirror` on `ax` also works.

Canvas keyboard notes:

- Enabling Mirror DOM moves focus to `div.focus-target[role="document"]`; re-focus the canvas with `key --focus-canvas` before shortcuts.
- Figma Design returns to the Move tool after `Enter` placement -- seeing `active-tool: Move` after `key Enter` is expected, not a failure.
- Mirror DOM positions are relative percentages inside a container box (e.g. `x=-20.5%, w=10%`), not canvas px. Exact node bounds still come from `run_script` / `get_layout_tree`; use Mirror DOM to verify selection, focus, placement and nudge deltas.

## Stale build traps

- `just build` does not update `figma-mcp-bridge` on PATH (Bun's global install); use `just cli` or `just sync-cli`.
- `.mcp.json` in this repo runs the checkout via `tools/mcp-local.mjs` on reconnect; other MCP configs on the machine use the global binary.
- A bridge server already listening on port 1994 keeps running its original `server/src` code and enforces its own `FIGMA_BRIDGE_ENABLE_RUN_SCRIPT` on `/rpc`. Restart it (or reconnect the owning MCP client) after editing `server/src`.
