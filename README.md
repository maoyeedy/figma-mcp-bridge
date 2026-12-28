# Figma MCP Bridge

MCP server, plugin and CLI that let AI agents read and edit Figma Design files and FigJam boards in Figma Desktop on Windows 10/11, without Figma REST API rate limits.

<img src="https://raw.githubusercontent.com/maoyeedy/figma-mcp-bridge/main/logo.png" alt="Figma MCP Bridge" width="96" />

Requires Windows 10/11 and Figma Desktop.

## Install with your agent

Paste this prompt to your coding agent (Claude Code, Codex, Cursor, etc.):

```
Read https://raw.githubusercontent.com/maoyeedy/figma-mcp-bridge/main/INSTALL.md and install figma-mcp-bridge (MCP server, Figma Desktop setup and agent skill) on this machine.
```

Manual install (`npm install -g` or `npx`, MCP config, skill via `npx skills add`): [`INSTALL.md`](https://github.com/maoyeedy/figma-mcp-bridge/blob/main/INSTALL.md).

## Reference

- CLI and repair reference: [`docs/cli.md`](https://github.com/maoyeedy/figma-mcp-bridge/blob/main/docs/cli.md) or `figma-mcp-bridge --help`.
- Development: [`docs/DEVELOPMENT.md`](https://github.com/maoyeedy/figma-mcp-bridge/blob/main/docs/DEVELOPMENT.md).

Independently maintained from v0.3.0. Based on [gethopp/figma-mcp-bridge](https://github.com/gethopp/figma-mcp-bridge) (GETHOPP LTD, MIT), with `html-figma` and other credits in [`CREDITS.md`](https://github.com/maoyeedy/figma-mcp-bridge/blob/main/CREDITS.md); see [`LICENSE.md`](./LICENSE.md).
