import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { Leader } from "./leader.js";
import { Node } from "./node.js";
import { registerTools } from "./tools.js";

interface SentCall {
  tool: string;
  nodeIds: string[] | undefined;
  params: Record<string, unknown>;
  fileKey: string | undefined;
}

const tempDir = path.join(process.cwd(), `.tmp-parity-${process.pid}`);
const dataUri =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
const svgMarkup = '<svg xmlns="http://www.w3.org/2000/svg"><rect width="4" height="4"/></svg>';

let leader: Leader;
let baseUrl = "";
let sent: SentCall[];
let prevFlag: string | undefined;

type JsonBody = { error?: string; warnings?: string[] } & Record<string, unknown>;

async function postRpc(body: Record<string, unknown>): Promise<{ status: number; json: JsonBody }> {
  const res = await fetch(`${baseUrl}/rpc`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  return { status: res.status, json: (await res.json()) as JsonBody };
}

async function callMcp(tool: string, args: Record<string, unknown>): Promise<SentCall> {
  const before = sent.length;
  const node = new Node(1, "::1");
  node.sendWithParams = async (type, ids, params, fileKey) => {
    sent.push({ tool: type, nodeIds: ids, params: params as Record<string, unknown>, fileKey });
    return { type, requestId: "1", data: { ok: true } };
  };
  const server = new McpServer({ name: "test", version: "0" });
  registerTools(server, node, 1);
  const client = new Client({ name: "test", version: "0" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  try {
    const res = await client.callTool({ name: tool, arguments: args });
    if (res.isError) throw new Error(JSON.stringify(res.content));
  } finally {
    await client.close();
  }
  expect(sent.length).toBe(before + 1);
  return sent[sent.length - 1];
}

async function callRpc(
  tool: string,
  params: Record<string, unknown>,
  extra: Record<string, unknown> = {}
): Promise<SentCall> {
  const before = sent.length;
  const res = await postRpc({ tool, params, ...extra });
  expect(res.status).toBe(200);
  expect(res.json.error).toBeUndefined();
  expect(sent.length).toBe(before + 1);
  return sent[sent.length - 1];
}

beforeAll(async () => {
  prevFlag = process.env.FIGMA_BRIDGE_ENABLE_RUN_SCRIPT;
  process.env.FIGMA_BRIDGE_ENABLE_RUN_SCRIPT = "1";
  mkdirSync(tempDir, { recursive: true });
  writeFileSync(path.join(tempDir, "icon.svg"), svgMarkup);
  writeFileSync(path.join(tempDir, "script.js"), "return 42;");
  writeFileSync(path.join(tempDir, "layers.json"), JSON.stringify({ type: "FRAME", children: [] }));

  leader = new Leader(0, "127.0.0.1");
  sent = [];
  leader.getBridge().sendWithParams = (async (
    tool: string,
    nodeIds: string[] | undefined,
    params: Record<string, unknown>,
    fileKey: string | undefined
  ) => {
    sent.push({ tool, nodeIds, params, fileKey });
    return { type: tool, requestId: "1", data: { ok: true } };
  }) as never;
  await leader.start();
  const port = (leader as unknown as { server: { address(): { port: number } } }).server.address()
    .port;
  baseUrl = `http://127.0.0.1:${port}`;
});

afterAll(() => {
  leader.stop();
  rmSync(tempDir, { recursive: true, force: true });
  if (prevFlag === undefined) delete process.env.FIGMA_BRIDGE_ENABLE_RUN_SCRIPT;
  else process.env.FIGMA_BRIDGE_ENABLE_RUN_SCRIPT = prevFlag;
});

describe("MCP vs /rpc payload parity", () => {
  test("create_svg inline svg resolves to svgText on both paths", async () => {
    const mcp = await callMcp("create_svg", { source: svgMarkup });
    const rpc = await callRpc("create_svg", { source: svgMarkup });
    for (const call of [mcp, rpc]) {
      expect(call.params.svgText).toContain("<svg");
      expect("source" in call.params).toBe(false);
    }
  });

  test("create_svg workspace file source resolves to svgText on both paths", async () => {
    const rel = path.relative(process.cwd(), path.join(tempDir, "icon.svg"));
    const mcp = await callMcp("create_svg", { source: rel });
    const rpc = await callRpc("create_svg", { source: rel });
    for (const call of [mcp, rpc]) {
      expect(call.params.svgText).toContain("<svg");
      expect("source" in call.params).toBe(false);
    }
  });

  test("run_script codePath resolves to code on both paths", async () => {
    const rel = path.relative(process.cwd(), path.join(tempDir, "script.js"));
    const mcp = await callMcp("run_script", { codePath: rel });
    const rpc = await callRpc("run_script", { codePath: rel });
    expect(mcp.params.code).toBe("return 42;");
    expect(rpc.params.code).toBe("return 42;");
    expect("codePath" in rpc.params).toBe(false);
  });

  test("create_image data URI resolves to imageBase64 on both paths", async () => {
    const mcp = await callMcp("create_image", { source: dataUri });
    const rpc = await callRpc("create_image", { source: dataUri });
    for (const call of [mcp, rpc]) {
      expect(call.params.imageBase64).toEqual(expect.any(String));
      expect(call.params.imageBase64).not.toContain("data:image");
      expect("source" in call.params).toBe(false);
    }
  });

  test("set_image_fill data URI and nodeId reach plugin as imageBase64 on both paths", async () => {
    const mcp = await callMcp("set_image_fill", { source: dataUri, nodeId: "1:2" });
    const rpc = await callRpc("set_image_fill", { source: dataUri, nodeId: "1:2" });
    for (const call of [mcp, rpc]) {
      expect(call.params.imageBase64).toEqual(expect.any(String));
      expect(call.nodeIds).toEqual(["1:2"]);
    }
  });

  test("import_html_layers JSON source resolves to layers on both paths", async () => {
    const rel = path.relative(process.cwd(), path.join(tempDir, "layers.json"));
    const mcp = await callMcp("import_html_layers", { source: rel });
    const rpc = await callRpc("import_html_layers", { source: rel });
    for (const call of [mcp, rpc]) {
      expect(call.params.layers).toBeDefined();
      expect("source" in call.params).toBe(false);
    }
  });
});

describe("strict param checking over /rpc", () => {
  test("strict:true rejects switchTo on create_page with 400 and suggestion without forwarding", async () => {
    const before = sent.length;
    const res = await postRpc({
      tool: "create_page",
      params: { switchTo: true },
      strict: true,
    });
    expect(res.status).toBe(400);
    expect(res.json.error).toContain("switchTo");
    expect(sent.length).toBe(before);

    // Levenshtein hints only suggest close spellings: `switchTo` is too far from `setAsCurrent`,
    // whereas a close typo names the canonical field.
    const typo = await postRpc({
      tool: "create_page",
      params: { setAsCurent: true },
      strict: true,
    });
    expect(typo.status).toBe(400);
    expect(typo.json.error).toContain("setAsCurrent");
    expect(sent.length).toBe(before);
  });

  test("non-strict forwards unknown keys and returns warnings", async () => {
    const res = await postRpc({
      tool: "create_page",
      params: { name: "Test", totallyUnknownKey: 1 },
    });
    expect(res.status).toBe(200);
    expect(res.json.warnings).toBeArray();
    expect(res.json.warnings?.join(" ")).toContain("totallyUnknownKey");
  });
});
