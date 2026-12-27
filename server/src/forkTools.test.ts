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
