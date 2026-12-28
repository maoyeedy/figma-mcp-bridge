# This fork against upstream

Compared with `gethopp/figma-mcp-bridge` at `v0.0.31`. See it yourself: `git diff v0.0.31 --stat`.

In short: upstream is an MCP server you install, plus a Figma plugin you import and start by hand. This fork makes that one package that also sets up and starts Figma on Windows, exports design files, and makes `run_script` good enough to do most work. Upstream's other tools are unchanged.

## What you notice

| Change                                                                                                                               | Where                                                                                          |
| ------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------- |
| `figma-mcp-bridge setup`, `status`, `open`, `export`, `call`, `recipe`; bare invocation runs MCP                                     | `server/src/desktop/cli.ts`, hook in `server/src/index.ts`                                     |
| `open` and `open_figma` accept `figma.com/board` links; `open` closes only same-file plugins and fails loudly if `run_script` is off | `server/src/desktop/open.ts`                                                                   |
| `figma-mcp-bridge status [--json]` checks patch, debug port, plugin files, bridge version and `run_script`                           | `server/src/desktop/status.ts`, `runScriptEnabled` in `/ping` (`server/src/leader.ts`)         |
| Plugin stamp stores a content hash so a same-version rebuild (`just install`) refreshes Figma                                        | `server/src/desktop/plugin.ts`                                                                 |
| Bundled agent skill and `run_script` recipes (7 offline-tested scripts)                                                              | `skills/figma-bridge/`, `server/src/desktop/recipes.ts`, `server/scripts/bundle-plugin.ts`     |
| `open_figma` tool: the agent starts Figma and the plugin itself (Windows)                                                            | `server/src/desktop/tool.ts`, `open.ts`, `cdp.ts`, `figma.ts`                                  |
| The npm package carries the plugin and keeps the imported copy up to date                                                            | `server/src/desktop/plugin.ts`, `server/scripts/bundle-plugin.ts`                              |
| Export of a file or some pages to a zip an agent reads offline                                                                       | `server/src/desktop/exportLibrary.ts`                                                          |
| `FIGMA_BRIDGE_TOOLS=core`: 10 tools instead of 85, about a tenth of the tokens                                                       | `server/src/toolset.ts`, hook in `index.ts`                                                    |
| `run_script` takes `codePath`, `args`, `page`, `transaction`; errors name the script line                                            | `plugin/src/main/runScriptSupport.ts`, hooks in `runScript.ts`, `schema.ts`, `tools.ts`        |
| Large `get_screenshot` results go to files in `.shots/` instead of the agent's context                                               | `server/src/spillScreenshots.ts`, hook in `tools.ts`                                           |
| `create_svg` also takes Iconify names (`lucide:home`) and http(s) URLs (SSRF-safe fetch on server)                                   | `server/src/svgSource.ts`, hooks in `tools.ts` and `schema.ts`                                 |
| `set_auto_layout` supports `layoutMode='GRID'` (counts, gaps, track sizes, auto tracks)                                              | hooks in `server/src/schema.ts`, `server/src/tools.ts`, `plugin/src/main/layout/autoLayout.ts` |
| `set_solid_fill` and `set_gradient_fill` report the variables and styles they removed (`droppedBindings`)                            | `plugin/src/main/appearance/fills.ts`                                                          |
| The plugin no longer misses its first status message, which left it disconnected                                                     | `plugin/src/ui/App.tsx`                                                                        |

## Defaults that differ

| Setting                     | Upstream             | Here                                          |
| --------------------------- | -------------------- | --------------------------------------------- |
| `get_screenshot` scale      | 2                    | 1                                             |
| `FIGMA_BRIDGE_HOST=0.0.0.0` | opens to the network | refused without `FIGMA_BRIDGE_ALLOW_REMOTE=1` |
| Arguments on the command    | ignored              | a command; an unknown one exits 1             |
| "No plugin connected"       | asks for a person    | names `open_figma` on Windows                 |

## Removed

- `AGENTS.MD`, `plugin/AGENTS.md`: rules for contributors to upstream. What still applies is in `CLAUDE.md`.
- `.github/workflows/release.yml`: upstream's release. This fork publishes with `npm-publish.yml`.

`just sync --apply` keeps these deleted when upstream edits them.

## Hooks a merge can lose

Each is one or a few lines in an upstream file. The build stays green without most of them.

| File                                   | Hook                                                                                           | Lost, it means                                                        |
| -------------------------------------- | ---------------------------------------------------------------------------------------------- | --------------------------------------------------------------------- |
| `server/src/index.ts`                  | `process.argv.length > 2` -> `runCli`                                                          | every command silently starts a server                                |
| `server/src/index.ts`                  | `registerSelected`, `registerDesktopTools`                                                     | no `open_figma`, no core set                                          |
| `server/src/index.ts`                  | `REMOTE_HOSTS` check                                                                           | one variable opens the bridge to the network                          |
| `server/src/bridge.ts`                 | "No plugin connected" text                                                                     | agents ask the user instead of starting Figma                         |
| `server/src/tools.ts`                  | `run_script` handler and description, `spillLargeScreenshots`, scale 1                         | `codePath` and `args` fail, export breaks; images flood context       |
| `server/src/schema.ts`                 | `run_script` fields, `get_screenshot` scale in `rpcToArgs`                                     | the same                                                              |
| `plugin/src/main/runScript.ts`         | `openPage`, `beginTransaction`, `formatScriptError`, `args`                                    | the same                                                              |
| `plugin/src/main/appearance/fills.ts`  | `describeDroppedPaintRefs`                                                                     | bindings vanish without a word                                        |
| `plugin/src/ui/App.tsx`                | `ui-ready` on mount                                                                            | the plugin sometimes never connects                                   |
| `server/package.json`                  | `name`, `version`, links, `scripts` (`just sync` keeps them)                                   | publishes under a foreign name, or without the plugin                 |
| `server/tsconfig.build.json`           | `exclude` of tests                                                                             | the build fails on `bun:test`                                         |
| `server/src/schema.ts`                 | GRID enum/fields in `setAutoLayoutInput` and its grid refines                                  | GRID calls fail validation or `rowCount` throws under auto-tracks     |
| `server/src/leader.ts`                 | `runScriptEnabled` and `connectedFiles` in `/ping` JSON; `create_svg` `source` -> `svgText`    | `status`/`setup` report `run_script` unknown; `call create_svg` fails |
| `server/src/tools.ts`                  | `set_auto_layout` GRID description, `resolveSvgSource` + `fetchRemoteSvgBytes` in `create_svg` | GRID is undocumented; Iconify/URL SVGs are read as file paths         |
| `plugin/src/main/layout/autoLayout.ts` | GRID gap/count/autoTracks/track-size handling (`isGridTarget`)                                 | grid gaps ignored; `itemSpacing` written instead                      |

Tests notice a lost `codePath`, `args`, `page`, `transaction`, screenshot scale or test exclude. Check the others by hand.

## Learned the hard way

- `figma.triggerUndo()` is no rollback: it also undid the scripts before the last `commitUndo()`. `transaction` compares node ids instead (`session:counter`, counting up).
- `documentchange` does not list the children of a cloned node, and arrives late.
- Only the visible Figma tab has a Plugins menu, and a restored tab keeps a `/file/` link and no title until it is shown.
- `figma_agent.exe` outlives Figma and keeps the debug port, so the next start has none until it ends.
- Figma keeps the absolute path of an imported plugin, so it must never point into a clone.

## Known limits, left as they are

- A failed `transaction` does not undo edits or moves of existing nodes.
- A failed `transaction` leaves nodes it put into a slot of an older instance.
- `open` accepts `figma.com/board` links and `/board/` tabs, but starting the plugin in a board is unverified in FigJam live sessions (menu path and tab focus).
- A prerelease such as `0.3.0-beta.1` counts as later than `0.3.0` for the plugin update. Do not publish prereleases.
- Exported frames have a picture and their text, no layer outline; components have one.

## Worth offering upstream

Best first: `ui-ready` in `App.tsx`, a small bug fix without ties to this fork. Then `droppedBindings`, then `args`, `page` and the line numbers of `run_script`.
