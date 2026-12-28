---
name: figma-bridge
description: Control Figma via MCP bridge (figma-mcp-bridge) and run_script. Use for Figma design edits, tokens, variables, components, auto layout, FigJam, screenshots and Plugin API recipes.
disable-model-invocation: false
---

# figma-bridge

Practical guide to driving `figma-mcp-bridge` on Windows + Figma Desktop (MCP + CLI + plugin, Design and FigJam).
Reference recipes live in `recipes/` next to this file; index with args and return shapes in
`recipes/README.md`.

## 1. Fast start and self-healing

1. Call `list_files` first. If several files are connected, pass `fileKey` on subsequent calls so you
   edit the right document. `get_metadata` reports pages, current page and editor context.
2. On **"No plugin connected"**: do NOT ask the user to click menus. Call the `open_figma` MCP tool,
   or run `figma-mcp-bridge open` (or `figma-mcp-bridge open "<link or title>"` for a specific file).
   `open` accepts `figma.com/design` and `figma.com/board` links, and needs `run_script` enabled on
   the leader that owns port 1994 to close/restart a plugin already running there.
   - Need a **brand-new** file or board? Use `open_figma` with `{ "create": "board" }` (FigJam) or
     `{ "create": "design" }` (Design), or CLI `figma-mcp-bridge open --new board` / `open --new design`.
     It opens Figma's official `figma://<kind>/new` deep link, finds the new tab by CDP URL diff and
     runs the plugin in it. `create` and `file` are mutually exclusive.
   - Need canvas layers visible to desktop accessibility tools? Pass `adaptForScreenReader: true` to
     `open_figma` (or `figma-mcp-bridge open --adapt-for-screen-reader`). It turns on Figma's Mirror DOM
     (`Adapt content for screen readers`) in memory only for that tab's session -- never saved to the
     account or localStorage, resets on reload. Pass `false` to turn it off. For normal canvas reads
     prefer `get_layout_tree` / `run_script` (Mirror DOM only exposes a small window around selection).
   - New files are unsaved drafts (`fileKey` starts with `unsaved-` until Ctrl+S in Figma, while the
     URL has `localFileKey=LOCAL_...`). Always use the `fileKey` returned by `open_figma` or
     `list_files` for later calls -- never guess by `Untitled` title or the URL key alone.
3. Diagnostics and setup:
   - `figma-mcp-bridge status [--json]` (exit `0` ready, `2` needs action) reports Figma debug port /
     `app.asar` patch state, bridge server version on port 1994, `run_script` enabled state and
     connected files.
   - If Figma is not set up for the bridge, run `figma-mcp-bridge setup` to see items and
     `figma-mcp-bridge setup --apply` to apply them (needs Figma closed). This patches `app.asar`,
     creates a separate `Figma (bridge)` Start-menu shortcut with debug port 9222, copies the plugin
     to `%LOCALAPPDATA%/figma-mcp-bridge/plugin` and registers it in Figma `settings.json`.
   - If `open` fails with "Figma is running without the debug port", Figma was started from the
     everyday shortcut (or is still in the tray): quit from the tray icon, then `open`.
   - Only Windows + Figma Desktop is supported; view-only Community files hide the Plugins menu, so
     pass a link of a file you can edit.
4. "run_script is disabled" from the bridge: set `FIGMA_BRIDGE_ENABLE_RUN_SCRIPT: "1"` in EVERY MCP
   client's config and restart those clients. The first client to start owns leader port 1994 and
   its `run_script` flag governs `/rpc` and `call` until that client exits.

## 2. Token budget and tool choice (`FIGMA_BRIDGE_TOOLS=core`)

Full tool schemas cost ~30,000 tokens per session; `FIGMA_BRIDGE_TOOLS: "core"` cuts this to ~3,000
tokens for 10 MCP tools:

- `run_script`: your main multi-step read/write engine via `codePath` + `args` (bundled recipes below).
- `open_figma`: start Figma + bridge plugin when disconnected, create a new file (`create: "board" | "design"`), or toggle session-only Mirror DOM (`adaptForScreenReader`).
- `list_files`: connected files and their `fileKey`s.
- `get_metadata`: pages, current page, file info -- cheap orientation before touching anything.
- `get_selection`: what the user has selected right now (ids, types, names).
- `get_node`: serialized details of specific node ids (fills, variables, component props, styles).
- `get_layout_tree`: absolute transforms and layout bounds for every node under a root. Best cheap
  check for overlaps, clipping, alignment and sizing -- far cheaper than screenshots.
- `get_screenshot`: PNG/SVG/JPG/PDF of `nodeId` or `nodeIds` (default scale is 1 here).
  Large image results spill to `.shots/` instead of flooding context.
- `save_screenshots`: exports screenshots straight to files inside the MCP server's cwd
  (`.shots/` or cwd; refuses to overwrite unless item sets `overwrite: true`) without base64 in
  context. Prefer this for visual verification loops.
- `create_image`: create an image rectangle from a URL, data URI or local file.

`run_script` with `codePath` + `args` beats pasting huge inline `code` strings: repeat runs cost no
script tokens. Two path rules matter:

- Through MCP `run_script`, `codePath` must resolve **inside the MCP server's working directory**
  (absolute paths outside cwd are rejected by `readWorkspaceFile`).
- Through CLI `figma-mcp-bridge call run_script '{"codePath":"...","args":{...}}'`, the CLI reads
  `codePath` from **the directory where you run the command** and sends inline `code` to `/rpc`.
  Always use an **absolute path** (e.g. resolved from this skill's directory, or
  `npm root -g` + `figma-mcp-bridge/dist/skills/...` when packaged there) for `call`, and put a copy
  or symlink inside cwd if calling `codePath` via MCP from outside cwd.

Even when MCP exposes only `core`, the running bridge leader still serves ALL 85+ tools over `/rpc`,
so `figma-mcp-bridge call <tool> '<json>'` reaches everything (`delete_nodes` needs `"confirm": true`).
Caveats: `call` needs a bridge leader already listening on port 1994 (normally started by an open AI
session's MCP server; when none runs it throws "no bridge server is running"), and reaching
`run_script` via `/rpc` requires that leader to have been started with
`FIGMA_BRIDGE_ENABLE_RUN_SCRIPT=1`. Pass `-f <fileKey>` with `call` when multiple files are open.
Extra MCP tools can be exposed alongside core via `FIGMA_BRIDGE_TOOLS: "core,set_reactions"`.

## 3. Recommended MCP configuration

```json
{
  "mcpServers": {
    "figma-bridge": {
      "command": "figma-mcp-bridge",
      "args": [],
      "env": {
        "FIGMA_BRIDGE_ENABLE_RUN_SCRIPT": "1",
        "FIGMA_BRIDGE_TOOLS": "core"
      }
    }
  }
}
```

Warn users and obey yourself: if multiple MCP clients run (Claude Code, Cursor, Pi, ...), ALL must
set `FIGMA_BRIDGE_ENABLE_RUN_SCRIPT: "1"`. Whichever client starts first owns leader port 1994 and
enforces its own flag on `/rpc` for everyone else. `FIGMA_BRIDGE_TOOLS` only filters what one MCP
server advertises over MCP; it never disables `/rpc` tools.

## 4. Non-negotiable Plugin API rules

`run_script` code is the body of an `async function (figma, args)`:

- `await` and top-level `return` work; `import`/`export` do not. `args` is `{}` when omitted.
- `return` must be JSON-serializable. `figma.mixed` is a **Symbol** and throws
  `run_script: return value must be JSON-serializable` -- check `typeof v === "number"` / `Array.isArray`.
- Errors report `script line L:C` (line numbers inside your `code` body, starting at 1).
- Requests time out after **3 minutes** on the server; a script stuck in a loop keeps the plugin
  busy until Figma closes it. Batch big creation/edit work in chunks of **~10-16 frames per call**.

### Dynamic-page, pages and guards

- Always use `await figma.getNodeByIdAsync(id)`; synchronous `figma.getNodeById` throws under
  `documentAccess: "dynamic-page"`.
- Before reading children of a non-current page, `await page.loadAsync()` (or `figma.loadAllPagesAsync()`
  sparingly). Switch current page via `page` param on `run_script` (`openPage` matches id or exact
  name and calls `figma.setCurrentPageAsync(page)`) or call `await figma.setCurrentPageAsync(page)`.
  Avoid `findAll` over stale instance subtrees; walk explicit `children` arrays with depth limits.
- Check `figma.editorType`: `"figma"` is Design, `"figjam"` is FigJam, `"dev"` is Dev Mode.
  - Dev Mode is read-only: write tools and plugin writes are refused there.
  - Tools carry Design/FigJam guards (`create_frame` etc. are Design-only; `addMode` is Design-only).
  - `run_script` executes raw API calls: branch on `figma.editorType` yourself and don't create
    variables/modes in FigJam. Use FigJam tools (`create_sticky`, `create_shape_with_text`,
    `create_connector`, `create_section`) or branch inside `run_script` on `figma.editorType`.
- Plan limits: Starter plans allow **1 mode per variable collection**. `addMode` throws
  `"Limited to 1 modes only"` past that. Catch it and report `"SKIPPED - plan limit"` cleanly (or
  re-create a single-mode collection if the first collection creation partially failed), rather
  than leaving half-made collections or working around with hand-recolored copies.

### Instances, sublayers and slots (`I<inst>;<sub>` ids)

- **Instance sublayers** (children of an `INSTANCE` proper): `resize()` is **silently ignored**, and
  setting `x`/`y` or `layoutPositioning` throws `"cannot be overridden in an instance"`. Only `HUG`
  and `FILL` sizing works on them. Size the instance root or draw the component at natural size.
- **Slot content** (children appended into a `SLOT` inside an instance) is owned by the frame:
  `resize`, `x`/`y`, reparenting all work. Its ids look like `I<inst>;<slotId>;<ownId>` -- easy to
  confuse with sublayers. Check ancestry, not just the id prefix.
- Children appended into slot content render in flow, but an `ABSOLUTE`-pinned child of slot content
  may not render at all. Pin with layout (fixed-size column with `SPACE_BETWEEN` and a bottom row).
- **`setComponentProperty` does NOT exist** in the Plugin API. Per-instance nested swap:
  `subLayer.swapComponent(component)` then **re-fetch the node by id** before further writes -- the
  pre-swap reference goes stale and writes through it are lost. Also `INSTANCE_SWAP` renames the
  swapped node, and `addComponentProperty` INSTANCE_SWAP requires the icon layer to be an `INSTANCE`
  (turn loose `create_svg` vectors into a component first), and variants are passed via their
  component set's property (`combine_as_variants` etc.).
- After heavy slot edits, instance sublayer reads can go stale (children mirror the parent instance's
  name/size). Trust `get_layout_tree` and **export the containing frame**: `exportAsync` (and
  `get_screenshot`) on the `INSTANCE` node itself can serve a stale render after slot-content edits.

### Auto layout and sizing traps

- `layoutSizingHorizontal` / `layoutSizingVertical` (`"FIXED" | "HUG" | "FILL"`) are the reliable
  sizing knobs. Prefer them over manual `resize` when auto layout is active.
- `FILL` on the primary axis eats free space, so `itemSpacing` and `SPACE_BETWEEN` read back as set
  but never visually space siblings. Use fixed-size (`FIXED`) or `HUG` children plus `SPACE_BETWEEN`
  when you need space-between gaps.
- `FILL` requires the node to already sit in an auto-layout parent (append to parent first).
- `HUG` is invalid on `layoutMode === "NONE"` frames.
- `counterAxisAlignItems` accepts `"MIN" | "MAX" | "CENTER" | "BASELINE"` -- there is **no `"STRETCH"`**
  value on `counterAxisAlignItems` (use `layoutAlign: "STRETCH"` on children instead).
- `Group.resize(w, h)` **scales its children** (unlike Frame resize). Don't group just to resize.
- Individual stroke weights use `strokeTopWeight` / `strokeRightWeight` / `strokeBottomWeight` /
  `strokeLeftWeight`; `strokeWeight` can read back `figma.mixed` when sides differ.

### Deletion, transactions and variable bindings

- `.remove()` guard: source matching `/\.remove\s*(?:\?\.)?\s*\(/` is rejected unless
  `allowRemove: true` is passed. That includes comments or strings mentioning `.remove()`. The 7
  bundled recipes never delete nodes and never need `allowRemove`. Only pass `allowRemove: true` for
  a deliberate cleanup script (e.g. removing a throwaway test page you created).
- `transaction: true` marks a session id counter and, on throw, removes nodes **created by this
  script** (by `session:counter` comparison). It does NOT undo:
  - property edits or position moves of existing nodes,
  - new nodes moved into slots of older nodes (kept to avoid orphaning older content).
    Never rely on `figma.triggerUndo()` -- it can undo earlier unrelated scripts and does not track
    cloned children reliably via `documentchange`.
- Variable binding pitfalls: `setBoundVariable` / `bind_variables` binds fields, but **re-setting
  `node.fills = [...]` drops variable bindings** on fills (and strokes likewise). To recolor a bound
  layer, set a new binding via `bind_variables` instead of overwriting `fills` when you want to
  preserve the binding, or rebind after replacing `fills`. The bridge reports `droppedBindings` to
  `set_solid_fill` and `set_gradient_fill` responses -- check `droppedBindings` in the result; if
  non-empty, your fill call detached a variable/style binding and you must rebind it.

## 5. Bundled recipes (`recipes/`)

All run via `run_script` `codePath` + `args`. Full arg/return tables in `recipes/README.md`.
Use `run_script` `args` (not string-replaced code) to parameterize them:

- `recipes/free-space.js` -- read-only. Returns `{ x, y, ... }` clear of page children, or right of
  (or `direction: "below"`) `anchorId`. Use this or max-right + `gap` instead of piling new frames at
  `(0,0)` on top of existing work. Returns page-local `x,y` for direct placement on page children.
- `recipes/audit-tokens.js` -- read-only. Audits hardcoded SOLID fills/strokes (skips variable-bound
  and paint-style paints), default names (`Frame 12`, ...), off-`grid` `itemSpacing`/padding, detached
  `INSTANCE`s (`mainComponent === null`) and unreadable `mainComponent` (`unknownMainComponent`).
  Skips `INSTANCE` internals and hidden subtrees by default; max 20 examples per bucket + counts.
- `recipes/a11y-contrast.js` -- read-only WCAG contrast audit for `TEXT` nodes: large text is
  `fontSize >= 24` or (`>= 18.66` and bold/`fontWeight >= 700`) with `thresholdLarge = 3`, normal text
  `thresholdNormal = 4.5`. Walks ancestors for composited SOLID backgrounds over white. Marks mixed
  `fontSize`, non-solid text fills and gradient/image backgrounds `unverified` instead of guessing.
- `recipes/tidy-canvas.js` -- write (sets `node.x`/`node.y` only). `mode`: `"grid"` (wraps at
  `columnWidth`), `"row"`, `"column"`. With `ids`, moves only those; without `ids`, requires `page` /
  `pageId` and moves all non-`SECTION` top-level nodes there. Skips and reports `locked` nodes in
  `skippedLocked`. `originId` sets the layout top-left from that node. **Not undone by `transaction`.**
- `recipes/find-repeated.js` -- read-only. Groups `FRAME`/`GROUP` subtrees by a depth-4, 50-node-budget
  signature of types and size buckets (ignores text content). Suggests component candidates with
  `count >= minCount` (default 3).
- `recipes/set-text-ranges.js` -- write. Per-range text styling our dedicated tools lack. Loads all
  existing fonts via `node.getRangeAllFontNames(0, len)` and target fonts via `loadFontAsync` before
  `setRangeFontName`/`setRangeFontSize`/`setRangeFills`/`setRangeLineHeight` (Figma requires existing
  fonts loaded for range edits). Throws clear out-of-bounds errors for `start`/`end`.
- `recipes/boolean-shapes.js` -- write. `figma.union` / `subtract` / `intersect` / `exclude` on >= 2
  distinct nodes, verifying signatures `figma[op](nodes, parent)`. Never deletes nodes directly, but
  Figma boolean ops reparent inputs into the resulting `BooleanOperationNode` (and `SUBTRACT` removes
  later inputs from standalone existence into the operation group).

Example (`run_script` MCP tool when the skill dir is inside cwd; otherwise read recipe text and pass
as `code`):

```json
{
  "codePath": "skills/figma-bridge/recipes/free-space.js",
  "args": { "width": 1440, "height": 900, "gap": 200 },
  "page": "Designs"
}
```

And from a shell against a running leader:

```bash
figma-mcp-bridge call run_script '{"codePath":"C:/absolute/path/to/skills/figma-bridge/recipes/audit-tokens.js","args":{"rootId":"12:34"},"fileKey":"..."}'
```

## 6. Workflow patterns

### Place in free space, never at (0,0)

Before creating sections or screens on an existing page, call `free-space.js` (or read top-level
`x/y/width/height` and place at `maxX + gap`, `minY`). Top-level page children use page-local `node.x`
and `node.y`; do not mix `node.x` with nested `absoluteTransform` coordinates.

### Read -> edit -> bounds check -> visual loop

1. Recon small: `get_metadata`, `get_node` or `get_layout_tree` on the target root; `get_variable_defs`
   and `get_styles` before creating tokens/styles so you do not collide with existing names.
2. Edit a **small batch** (~10-16 frames max per `run_script` call). Prefer dedicated tools for
   straightforward node creation and token binding; use `run_script` for multi-step or API gaps
   (`codePath` + `args`).
3. Check geometry cheaply first: `get_layout_tree` to confirm nothing overlaps, overflows or has zero
   size before spending image tokens on screenshots.
4. Then `save_screenshots` (files land in `.shots/` or server cwd, no base64 flooding context) or
   `get_screenshot` at scale 1. After heavy slot edits, screenshot the containing frame, not the
   instance root. Inspect the saved image, fix, repeat.
5. Verify variable binding after fills: check `droppedBindings` from fill tools and read back fills
   to ensure colors are bound (`get_node` reports BOUND variables) rather than hardcoded hexes.

### Clean up throwaway work

On test runs in a throwaway file, create a dedicated page (`create_page` / `figma.createPage()`) and do
all experiments there. Clean up only that page (or nodes you created on it) at the end via `delete_nodes`
(with `"confirm": true`) or a targeted `run_script` cleanup with `allowRemove: true` limited strictly
to that page's node ids. Never delete or touch pages the user already had.

### Icons, gaps in tool surface (`figma-use` comparisons)

- This bridge does NOT expose comment-driven workflows (no list/post comment tools) or version
  history tools. Don't hunt for them.
- Icons: use `create_svg` with `source: "lucide:home"` (any Iconify `<prefix>:<name>`; fetched on the
  server with a 15s timeout and 2 MiB cap, cached briefly), or an `https://` SVG URL, or inline
  `<svg>...</svg>` markup, or a workspace-local `.svg` path inside the MCP server cwd. Remote SVGs
  keep their own colors (`currentColor` imports black or parent fill): bind its fill/stroke to a
  color variable after creating it. For an `INSTANCE_SWAP` property, convert that vector into its own component
  (`create_component_from_node` on the imported frame outside any component) and place instances
  with `create_instance` -- loose vectors are rejected by `INSTANCE_SWAP`.
- Per-segment text styling: use `recipes/set-text-ranges.js`. Vector boolean ops: use
  `recipes/boolean-shapes.js` (dedicated tools do not cover them).
