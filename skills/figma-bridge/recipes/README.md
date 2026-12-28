# run_script recipes

Each `.js` file is a run_script async-function body (`figma` and `args` in scope, no `import`/`export`).
Bodies are wrapped in `return (async () => { ... })();` (with a `/* global figma, args */` lint comment)
so `bun lint` and `bun fmt` accept them as files; inside `run_script`'s async function this simply
awaits and returns the inner async result, and works under `new Function("figma", "args", code)` too.
Script-relative error line numbers are therefore offset by 2 lines from the file's lines. All seven
recipes are read-only except where noted and none calls `.remove()`,
so none needs `allowRemove: true`. Every recipe returns compact, JSON-serializable summaries and caps
returned lists.

Run from MCP (`run_script` tool): pass `codePath` pointing at the file (must be inside the MCP server's
working directory) and `args`. Run from a shell via a running bridge leader:
`figma-mcp-bridge call run_script '{"codePath":"<absolute path>","args":{...},"page":"..."}'` -- `codePath`
for `call` is read relative to the directory you run the command from (or absolute).

| Recipe               | Write?              | `args` (defaults)                                                                                                                | Returns                                                                                                                                                                                                                                                                             |
| -------------------- | ------------------- | -------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `free-space.js`      | no                  | `{ width = 1200, height = 800, gap = 200, anchorId?, page?, direction?: "right"\|"below" = "right" }`                            | `{ x, y, width, height, pageBounds: { x, y, width, height }, pageId, pageName, anchorId?, direction? }` (`x,y` page-local)                                                                                                                                                          |
| `audit-tokens.js`    | no                  | `{ rootId?, maxDepth = 12, includeHidden = false, grid = 8 }`                                                                    | `{ rootId, rootName, scannedCount, hardcodedFills, hardcodedStrokes, defaultNames, offGridSpacing, detachedInstances, unknownMainComponent, limitPerCategory: 20 }` -- each category `{ count, examples: [{ id, name, type, detail }] }` (≤20 examples). Skips `INSTANCE` subtrees. |
| `a11y-contrast.js`   | no                  | `{ rootId?, maxDepth = 12, includeHidden = false, thresholdNormal = 4.5, thresholdLarge = 3 }`                                   | `{ checkedCount, passCount, failCount, unverifiedCount, failures: [{ id, name, text, foregroundHex, backgroundHex, ratio, minRatio }] (≤30), unverifiedReasons, unverifiedExamples (≤20) }`                                                                                         |
| `tidy-canvas.js`     | yes (positions)     | `{ ids?, pageId?, page?, mode?: "grid"\|"row"\|"column" = "grid", gap = 80, columnWidth = 1600, originId? }`                     | `{ movedCount, skippedLocked: string[], mode, bounds: { x, y, width, height }, placements: [{ id, x, y }] (≤20), placementsTruncated }`. With `ids` omitted, requires `page`/`pageId` and moves all non-`SECTION` top-level nodes on it; `originId` sets top-left of the layout.    |
| `find-repeated.js`   | no                  | `{ rootId?, minCount = 3, maxDepth = 10 }`                                                                                       | `{ rootId, scannedCount, totalGroups, groups: [{ count, signatureSummary, sampleSizes, nodeIds (≤5), names (≤5) }] (≤20), truncated }`                                                                                                                                              |
| `set-text-ranges.js` | yes (text style)    | `{ nodeId, ranges: [{ start, end?, fontFamily?, fontStyle?, fontSize?, hex?, lineHeightPx? }] }` (`end` defaults to end of text) | `{ nodeId, updatedRanges, characters }`                                                                                                                                                                                                                                             |
| `boolean-shapes.js`  | yes (boolean group) | `{ nodeIds: string[] (≥2), operation: "UNION"\|"SUBTRACT"\|"INTERSECT"\|"EXCLUDE", parentId?, name? }`                           | `{ id, name, type, width, height, childCount }`. Reparents inputs into the boolean group; target `parentId` must not sit inside any input.                                                                                                                                          |

Transaction caveat: for `tidy-canvas.js`, `set-text-ranges.js` and `boolean-shapes.js`, passing
`transaction: true` only removes _newly created_ nodes on throw. Moves and text edits to existing nodes
are not rolled back, and `boolean-shapes.js` reparents existing inputs.
