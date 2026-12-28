# Tasks for developing figma-mcp-bridge. Using it needs no clone: see `figma-mcp-bridge --help`.
# Scripts live in tools/, named after their recipe.

set quiet

[windows]
set shell := ["pwsh", "-NoLogo", "-NoProfile", "-CommandWithArgs"]

# verified Figma desktop build, pinned by figma-install
figma_version := "126.13.7"

[private]
default:
    just --list

# build the plugin and the server that carries it (server/dist)
build:
    bun tools/build.ts

# the gate: builds, type checks, lints, format check and tests (tools/check.ts)
check:
    bun run check

# build, put this checkout behind the global figma-mcp-bridge command, refresh the plugin in Figma
install: build
    bun tools/install.ts

# build and refresh only the global figma-mcp-bridge CLI (never touches plugin files or Figma)
sync-cli:
    bun tools/build-server.ts
    bun tools/install.ts --cli-only

# build, refresh the global CLI, then run `figma-mcp-bridge <args>` so tests never hit a stale binary
[positional-arguments]
cli *args:
    node tools/run-cli.mjs @($args | Select-Object -Skip 1); exit $LASTEXITCODE

# push main and publish server/package.json's version to npm through a GitHub release
release:
    bun tools/release.ts

# Figma Plugin API docs, e.g. just docs "setCurrentPageAsync dynamic-page"
docs query:
    ctx7 docs /websites/developers_figma_plugins "{{ query }}"

# pin Figma desktop to a verified build with winget and block winget upgrades (Figma self-updates anyway)
figma-install:
    bun tools/figma-install.ts "{{ figma_version }}"
