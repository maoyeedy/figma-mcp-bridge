# Credits and references

`figma-mcp-bridge` is maintained as a standalone Windows-focused project. We are grateful to the projects and sources below, from which the codebase and our design decisions originate.

## Origin of the codebase

- **[gethopp/figma-mcp-bridge](https://github.com/gethopp/figma-mcp-bridge)** (MIT License, Copyright © 2026 GETHOPP LTD)
  - We originally started as a fork of this project (last upstream point compared: `v0.0.31`, December 2026) and have since split off into independent maintenance for Windows + Figma Desktop.
  - Most of the Figma plugin sandbox domain handlers under `plugin/src/main/` (components/variants, styles, variables, prototyping, motion, FigJam shapes/connectors, serialization, layout tools), the MCP server core (`bridge.ts`, `follower.ts`, `election.ts`, `node.ts`, base `tools.ts`/`schema.ts`) and the React plugin UI (`plugin/src/ui/App.tsx`) come from that project. We removed its Hopp logo and sponsorship links from the UI in 0.3.0.
  - Original copyright notice is preserved in `LICENSE.md`.

## Vendored third-party code

- **[html-figma](https://github.com/sergcen/html-to-figma)** (npm `html-figma` v0.3.1, MIT License, Copyright © Sergei Savelev)
  - Vendored in `plugin/src/html-figma/` (figma-side `addLayersToFrame` renderer and types), used by the `import_html_layers` tool. License and provenance details: `plugin/src/html-figma/NOTICE.md`.

## Ideas and techniques we studied or learned from

- **[dannote/figma-use](https://github.com/dannote/figma-use)** (MIT License, Copyright © Danila Poyarkov; studied at `v0.13.5`)
  - No code is copied from `figma-use`. We reviewed its CLI, JSX renderer, linter, MCP wrapper and `SKILL.md` to audit complementary workflows.
  - Concepts that inspired our work (reimplemented in our own architecture):
    - An agent-facing `SKILL.md` with concise, practical recipes and explicit "common mistakes" callouts (`skills/figma-bridge/SKILL.md`).
    - Bundled `run_script` recipes for design audits (hardcoded tokens, off-grid spacing, WCAG contrast), canvas tidy packing (`tidy-canvas`) and repeated-pattern discovery (`find-repeated`).
    - Iconify icon-by-name convenience (`lucide:home`), implemented natively in our own `create_svg` (`server/src/svgSource.ts`) via public-IP-filtered fetching rather than its transport.
    - GRID track input ergonomics (`FIXED`/`FLEX`/`HUG`) for `set_auto_layout`.
  - We deliberately avoided its CDP webpack/rspack injection transport, HTTP CORS-open MCP server, and Unix-socket-only daemon design.

- **Figma Plugin API typings and documentation** (`@figma/plugin-typings`)
  - `just docs "<query>"` (Context7 `/websites/developers_figma_plugins`) plus local `plugin/node_modules/@figma/plugin-typings/plugin-api.d.ts` were used to verify API contracts (GRID layout, `GridTrackSize`, `getRangeAllFontNames`, `figma.union`/`subtract`/`intersect`/`exclude`, dynamic-page loading rules).

- **Figma Desktop runtime behavior**
  - Deep-link routes (`figma://design/new`, `figma://board/new`), FPL menu pointer-event behavior, dynamic-page and `GridTrackSize` semantics, and `figma_agent.exe` port inheritance were verified by reading local Figma desktop bundle code (`app.asar`) for interoperability and live probing Figma Desktop 126.13.x. All findings are recorded in `docs/architecture.md`, `docs/figma-desktop.md` and `docs/plugin-api-traps.md` so future contributors do not have to rediscover them.

## Libraries powering the bridge

- [Bun](https://bun.sh) -- package manager, runtime for scripts/tests, typecheck/lint/format gates (`bun check`, `bun lint`, `bun fmt`).
- [Model Context Protocol TypeScript SDK](https://github.com/modelcontextprotocol/typescript-sdk) -- MCP server and stdio transport.
- [zod](https://zod.dev/) -- tool input and wire validation.
- [ws](https://github.com/websockets/ws) -- WebSocket server/client for plugin and CDP connections.
- [React](https://react.dev/) + [Vite](https://vite.dev/) (`vite-plugin-singlefile`) -- plugin UI.
- [request-filtering-agent](https://github.com/indutny/request-filtering-agent) -- SSRF protection (public-IP filtering at connect time) for remote image and SVG downloads.
