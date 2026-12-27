import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { afterEach, beforeEach, expect, test } from "bun:test";
import { Node } from "./node.js";
import { registerTools } from "./tools.js";
import { registerSelected } from "./toolset.js";

const before = process.env.FIGMA_BRIDGE_ENABLE_RUN_SCRIPT;
beforeEach(() => {
  process.env.FIGMA_BRIDGE_ENABLE_RUN_SCRIPT = "1";
});
afterEach(() => {
  if (before === undefined) delete process.env.FIGMA_BRIDGE_ENABLE_RUN_SCRIPT;
  else process.env.FIGMA_BRIDGE_ENABLE_RUN_SCRIPT = before;
});

/** The tool names a client sees for one FIGMA_BRIDGE_TOOLS value. */
async function offered(selection?: string): Promise<string[]> {
  const server = new McpServer({ name: "test", version: "0" });
  registerSelected(server, selection, (target) => registerTools(target, new Node(1, "::1"), 1));
  const client = new Client({ name: "test", version: "0" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  const { tools } = await client.listTools();
  await client.close();
  return tools.map((tool) => tool.name).sort();
}

const core = [
  "create_image",
  "get_layout_tree",
  "get_metadata",
  "get_node",
  "get_screenshot",
  "get_selection",
  "list_files",
  "run_script",
  "save_screenshots",
];

test("core offers the short list, and named tools add to it", async () => {
  expect(await offered("core")).toEqual(core);
  expect(await offered("core, set_reactions")).toEqual([...core, "set_reactions"].sort());
});

test("unset and empty offer every tool", async () => {
  const all = await offered();
  expect(all).toContain("set_reactions");
  expect(all).toContain("run_script");
  expect(await offered("")).toEqual(all);
});

test("a misspelled tool stops the server instead of vanishing", async () => {
  await expect(offered("core,get_nodes")).rejects.toThrow("get_nodes");
});
