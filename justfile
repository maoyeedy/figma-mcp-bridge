# Tasks for working on the fork. Using the bridge needs no clone: see `figma-mcp-bridge --help`.
# Scripts live in tools/, named after their recipe.

set quiet

[windows]
set shell := ["pwsh", "-NoLogo", "-NoProfile", "-CommandWithArgs"]

# team Figma build, installed by figma-install
figma_version := "126.12.8"

[private]
default:
    just --list

# build the plugin and the server that carries it (server/dist)
build:
    bun tools/build.ts

# the gate: builds, type checks, prettier, server and plugin tests
check:
    bun run check
    bun test ./server/src ./plugin/src/main

# build, put this checkout behind the global figma-mcp-bridge command, refresh the plugin in Figma
install: build
    bun tools/install.ts

# newest upstream tag against this fork; --apply merges it
[positional-arguments]
sync *args:
    bun tools/sync.ts @($args | Select-Object -Skip 1)

# push main and publish server/package.json's version to npm through a GitHub release
[confirm("Push main and publish to npm?")]
release:
    bun tools/release.ts

# Figma Plugin API docs, e.g. just docs "setCurrentPageAsync dynamic-page"
docs query:
    ctx7 docs /websites/developers_figma_plugins "{{ query }}"

# install the team Figma build (winget) and block winget upgrades; a no-op when present
figma-install:
    bun tools/figma-install.ts "{{ figma_version }}"
