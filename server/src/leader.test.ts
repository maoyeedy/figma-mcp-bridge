import { afterEach, expect, test } from "bun:test";
import type { Server } from "node:http";
import { Leader } from "./leader.js";

let leader: Leader | undefined;

afterEach(() => {
  leader?.stop();
  leader = undefined;
  delete process.env.FIGMA_BRIDGE_ENABLE_RUN_SCRIPT;
});

test("/rpc create_svg resolves inline source and workspace files into svgText", async () => {
  const { url } = await startLeader();
  const sent: unknown[] = [];
  const bridge = leader!.getBridge() as unknown as {
    sendWithParams: (...args: unknown[]) => Promise<{ data: unknown }>;
  };
  bridge.sendWithParams = async (...args) => {
    sent.push(args);
    return { data: { ok: true } };
  };

  const callRpc = (params: Record<string, unknown>) =>
    fetch(`${url}/rpc`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ tool: "create_svg", params }),
    });

  const inline = '<svg width="10" height="10"><rect width="10" height="10"/></svg>';
  const okRes = await callRpc({ source: inline, name: "Inline" });
  expect(okRes.status).toBe(200);
  expect(await okRes.json()).toEqual({ data: { ok: true } });
  expect(sent[0]).toEqual([
    "create_svg",
    undefined,
    { name: "Inline", svgText: inline },
    undefined,
  ]);

  const htmlRes = await callRpc({ source: "<html><body>not svg</body></html>" });
  const htmlBody = (await htmlRes.json()) as { error?: string };
  expect(htmlBody.error).toContain("<svg>");
});

async function startLeader(): Promise<{ url: string }> {
  leader = new Leader(0, "127.0.0.1");
  await leader.start();
  const server = (leader as unknown as { server: Server | null }).server;
  const address = server?.address();
  if (!address || typeof address === "string") throw new Error("leader did not bind a tcp port");
  return { url: `http://127.0.0.1:${address.port}` };
}

test("/ping reports server version, run_script opt-in and connected file count", async () => {
  delete process.env.FIGMA_BRIDGE_ENABLE_RUN_SCRIPT;
  const { url } = await startLeader();
  const first = (await (await fetch(`${url}/ping`)).json()) as Record<string, unknown>;
  expect(first).toMatchObject({
    status: "ok",
    runScriptEnabled: false,
    connectedFiles: 0,
  });
  expect(typeof first.version).toBe("string");
  leader?.stop();
  leader = undefined;

  process.env.FIGMA_BRIDGE_ENABLE_RUN_SCRIPT = "1";
  const second = await startLeader();
  const secondPing = (await (await fetch(`${second.url}/ping`)).json()) as Record<string, unknown>;
  expect(secondPing.runScriptEnabled).toBe(true);
});

test("/rpc rejects browser origins and refuses run_script when disabled on the leader", async () => {
  delete process.env.FIGMA_BRIDGE_ENABLE_RUN_SCRIPT;
  const { url } = await startLeader();
  const fromBrowser = await fetch(`${url}/rpc`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: "https://evil.example" },
    body: JSON.stringify({ tool: "list_files" }),
  });
  expect(fromBrowser.status).toBe(403);

  const script = await fetch(`${url}/rpc`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ tool: "run_script", params: { code: "return 1" } }),
  });
  expect(script.status).toBe(403);
  expect(await script.json()).toMatchObject({ error: expect.stringContaining("run_script") });
});
