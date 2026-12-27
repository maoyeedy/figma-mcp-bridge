import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";

/**
 * What an agent needs beside run_script: ready-made reads, starting Figma, and files on disk, which
 * the plugin sandbox cannot reach. run_script covers the other tools.
 */
const CORE = [
  "run_script",
  "open_figma",
  "list_files",
  "get_metadata",
  "get_selection",
  "get_node",
  "get_layout_tree",
  "get_screenshot",
  "save_screenshots",
  "create_image",
];

/**
 * Applies FIGMA_BRIDGE_TOOLS: a comma list of tool names, where `core` stands for the set above.
 * Unset or empty offers every tool. The list only decides what MCP clients see; the leader still
 * answers every tool on /rpc, because followers and `figma-mcp-bridge call` depend on it.
 * @param register - Registers all tools on the server it is given.
 */
export function registerSelected(
  server: McpServer,
  selection: string | undefined,
  register: (server: McpServer) => void
): void {
  const names = (selection ?? "").split(",").flatMap((name) => name.trim() || []);
  if (names.length === 0) return register(server);

  const wanted = new Set(names.flatMap((name) => (name === "core" ? CORE : name)));
  const known = new Set(["core"]);
  register(
    new Proxy(server, {
      get(target, property) {
        const value: unknown = Reflect.get(target, property, target);
        if (typeof value !== "function") return value;
        if (property !== "tool") return value.bind(target);
        return (name: string, ...rest: unknown[]) => {
          known.add(name);
          return wanted.has(name) ? value.call(target, name, ...rest) : undefined;
        };
      },
    })
  );
  const unknown = names.filter((name) => !known.has(name));
  if (unknown.length > 0) {
    throw new Error(`FIGMA_BRIDGE_TOOLS names tools that do not exist here: ${unknown.join(", ")}`);
  }
}
