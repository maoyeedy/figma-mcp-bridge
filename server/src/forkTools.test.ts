import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Node } from "./node.js";
import { validateRpc } from "./schema.js";
import { spillLargeScreenshots } from "./spillScreenshots.js";
import { registerTools } from "./tools.js";

/** Calls run_script in `cwd` and returns what reached the plugin, or the error text. */
async function runScript(cwd: string, args: Record<string, unknown>): Promise<unknown> {
  const before = { cwd: process.cwd(), flag: process.env.FIGMA_BRIDGE_ENABLE_RUN_SCRIPT };
  process.env.FIGMA_BRIDGE_ENABLE_RUN_SCRIPT = "1";
  process.chdir(cwd);
  try {
    const node = new Node(1, "::1");
    let sent: unknown;
    node.sendWithParams = async (type, _ids, params) => {
      sent = params;
      return { type, requestId: "1", data: {} };
    };
    const server = new McpServer({ name: "test", version: "0" });
    registerTools(server, node, 1);
    const client = new Client({ name: "test", version: "0" });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(a), client.connect(b)]);
    const result = await client.callTool({ name: "run_script", arguments: args });
    await client.close();
    return result.isError ? JSON.stringify(result.content) : sent;
  } finally {
    process.chdir(before.cwd);
    if (before.flag === undefined) delete process.env.FIGMA_BRIDGE_ENABLE_RUN_SCRIPT;
    else process.env.FIGMA_BRIDGE_ENABLE_RUN_SCRIPT = before.flag;
  }
}

test("codePath is read from the working directory and never from outside it", async () => {
  const outside = mkdtempSync(path.join(tmpdir(), "figma-code-path-"));
  const project = mkdtempSync(path.join(outside, "project-"));
  try {
    writeFileSync(path.join(project, "in.js"), "return 1");
    writeFileSync(path.join(outside, "out.js"), "return 2");
    expect(await runScript(project, { codePath: "in.js" })).toMatchObject({ code: "return 1" });
    for (const codePath of ["../out.js", path.join(outside, "out.js")]) {
      expect(await runScript(project, { codePath })).toContain("must be inside");
    }
    expect(await runScript(project, { code: "x", codePath: "in.js" })).toContain("exactly one");
    expect(await runScript(project, {})).toContain("exactly one");
  } finally {
    rmSync(outside, { recursive: true, force: true });
  }
});

const large = { exports: [{ nodeId: "1:2", base64: "A".repeat(50_000), width: 5 }] };

test("a large screenshot goes to a file, a small one stays inline", async () => {
  const spilled = await spillLargeScreenshots(large, "PNG", async () => 7);
  expect(spilled).toMatchObject({ exports: [{ nodeId: "1:2", width: 5, bytesWritten: 7 }] });
  expect(JSON.stringify(spilled)).not.toContain("AAAA");
  const small = { exports: [{ nodeId: "1:2", base64: "AAAA" }] };
  expect(await spillLargeScreenshots(small, "PNG", async () => 7)).toBe(small);
});

test("a large screenshot stays inline where no file can be written", async () => {
  const refuse = async (): Promise<number> => {
    throw new Error("EPERM");
  };
  expect(await spillLargeScreenshots(large, "PNG", refuse)).toBe(large);
});

test.each([
  [{}, 1],
  [{ scale: 3 }, 3],
])("get_screenshot over /rpc with %p exports at scale %p", (params, scale) => {
  expect(validateRpc("get_screenshot", ["1:2"], params)).toMatchObject({
    request: { params: { scale } },
  });
});

async function callTool(
  name: string,
  cwd: string,
  args: Record<string, unknown>
): Promise<{
  sent: Record<string, unknown> | undefined;
  result: { isError?: boolean; content: unknown };
}> {
  const before = process.cwd();
  process.chdir(cwd);
  try {
    const node = new Node(1, "::1");
    let sent: Record<string, unknown> | undefined;
    node.sendWithParams = async (_type, _ids, params) => {
      sent = params as Record<string, unknown>;
      return { type: name, requestId: "1", data: {} };
    };
    const server = new McpServer({ name: "test", version: "0" });
    registerTools(server, node, 1);
    const client = new Client({ name: "test", version: "0" });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(a), client.connect(b)]);
    const result = (await client.callTool({ name, arguments: args })) as unknown as {
      isError?: boolean;
      content: unknown;
    };
    await client.close();
    return { sent, result };
  } finally {
    process.chdir(before);
  }
}

test("set_auto_layout GRID params pass schema and reach sendWithParams", async () => {
  const gridParams = {
    layoutMode: "GRID" as const,
    gridColumnCount: 2,
    gridRowCount: 2,
    gridColumnGap: 16,
    gridRowGap: 8,
    gridColumnSizes: [
      { type: "FIXED" as const, value: 200 },
      { type: "FLEX" as const, value: 1 },
    ],
    gridRowSizes: [{ type: "HUG" as const }, { type: "FLEX" as const, value: 2 }],
  };
  expect(validateRpc("set_auto_layout", ["1:2"], gridParams)).toEqual({
    error: null,
    request: { tool: "set_auto_layout", nodeIds: ["1:2"], params: gridParams },
  });

  const { sent, result } = await callTool("set_auto_layout", process.cwd(), {
    nodeId: "1:2",
    ...gridParams,
  });
  expect(result.isError).not.toBe(true);
  expect(sent).toMatchObject(gridParams);
});

test("set_auto_layout rejects invalid grid track sizes, mismatches and auto-track conflicts", () => {
  for (const params of [
    { layoutMode: "GRID", gridColumnSizes: [{ type: "FIXED", value: 0 }] },
    { layoutMode: "GRID", gridColumnSizes: [{ type: "FLEX", value: -1 }] },
    { layoutMode: "GRID", gridColumnSizes: [{ type: "PERCENT", value: 10 }] },
    { layoutMode: "GRID", gridRowCount: 0 },
    { layoutMode: "GRID", gridRowCount: 2, gridRowSizes: [{ type: "HUG" }] },
    {
      layoutMode: "GRID",
      gridAutoTracks: "ROWS",
      gridRowCount: 2,
    },
  ]) {
    expect(validateRpc("set_auto_layout", ["1:2"], params).error).not.toBeNull();
  }
  expect(validateRpc("set_auto_layout", ["1:2"], { nodeId: "1:2" }).error).not.toBeNull();
  expect(validateRpc("set_auto_layout", ["1:2"], { gridColumnGap: 12 }).error).toBeNull();
});

test("create_svg forwards inline and workspace SVG markup and rejects traversal", async () => {
  const outside = mkdtempSync(path.join(tmpdir(), "svg-src-out-"));
  const project = mkdtempSync(path.join(outside, "project-"));
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24"/>';
  try {
    writeFileSync(path.join(project, "icon.svg"), svg);
    writeFileSync(path.join(outside, "outside.svg"), svg);

    const inline = await callTool("create_svg", project, { source: svg, name: "Inline" });
    expect(inline.result.isError).not.toBe(true);
    expect(inline.sent).toMatchObject({ svgText: svg, name: "Inline" });

    const local = await callTool("create_svg", project, { source: "icon.svg" });
    expect(local.result.isError).not.toBe(true);
    expect(local.sent).toMatchObject({ svgText: svg });

    const traversal = await callTool("create_svg", project, { source: "../outside.svg" });
    expect(traversal.result.isError).toBe(true);
    expect(traversal.sent).toBeUndefined();

    const badIcon = await callTool("create_svg", project, { source: "notanicon:" });
    expect(badIcon.result.isError).toBe(true);
    expect(badIcon.sent).toBeUndefined();
  } finally {
    rmSync(outside, { recursive: true, force: true });
  }
});
