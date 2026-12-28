# Development

Clone `https://github.com/maoyeedy/figma-mcp-bridge` and install root dependencies:

```bash
bun install
```

Gates (Bun 1.5 toolchain; `tsc` only emits npm `dist/`):

```bash
bun run fmt
just check          # or: bun run check (build, typecheck, lint, format check, tests)
```

- `just install` builds and updates the global `figma-mcp-bridge` package and the installed plugin. Quit Figma before overwriting plugin files (`Plugin missing` otherwise).
- `just cli <cmd>` refreshes only the global CLI (never plugin files) and runs `<cmd>` against checkout builds.
- `just sync-cli` refreshes only the global CLI without running a command.
- Architecture notes: `docs/architecture.md`. Live probes and Mirror DOM: `docs/desktop-probing.md`. CLI flags: `docs/cli.md`.
- Release: bump `version` in both `server/package.json` and `plugin/package.json`, tag `v<version>` and run `just release` (npm trusted publishing via `.github/workflows/npm-publish.yml`).
