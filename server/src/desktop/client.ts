import { readFileSync } from "node:fs";

/** Client for the loopback endpoints of the bridge leader (see leader.ts). */

export interface ConnectedFile {
  fileKey: string;
  fileName: string;
}

export interface CallRequest {
  tool: string;
  params?: Record<string, unknown>;
  nodeIds?: string[];
  fileKey?: string;
}

export const CALL_USAGE =
  "usage: figma-mcp-bridge call <tool> [params json] [-n <nodeId>,<nodeId>] [-f <fileKey>]";

const base = `http://127.0.0.1:${process.env.FIGMA_BRIDGE_PORT ?? 1994}`;

export interface BridgeInfo {
  version?: string;
  runScriptEnabled?: boolean;
}

export async function bridgeInfo(): Promise<BridgeInfo | undefined> {
  try {
    const res = await fetch(base + "/ping", { signal: AbortSignal.timeout(2000) });
    if (!res.ok) return undefined;
    const { version, runScriptEnabled } = (await res.json()) as {
      version?: string;
      runScriptEnabled?: boolean;
    };
    return {
      version: version ?? "unknown",
      ...(typeof runScriptEnabled === "boolean" && { runScriptEnabled }),
    };
  } catch {
    return undefined;
  }
}

export async function bridgeVersion(): Promise<string | undefined> {
  const info = await bridgeInfo();
  return info ? (info.version ?? "unknown") : undefined;
}

export async function call<T>(request: CallRequest, timeoutMs = 200_000): Promise<T> {
  const res = await fetch(base + "/rpc", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(request),
    signal: AbortSignal.timeout(timeoutMs),
  }).catch((error: unknown) => {
    if (error instanceof TypeError) {
      throw new Error("no bridge server is running; it runs while an AI session with it is open");
    }
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(`bridge request failed (${request.tool}): ${detail}`);
  });
  const text = await res.text();
  let body: { data: T; error?: string };
  try {
    body = JSON.parse(text) as { data: T; error?: string };
  } catch {
    throw new Error(
      `bridge server returned a non-JSON response for ${request.tool} (HTTP ${res.status}): ${text.slice(0, 200)}`
    );
  }
  if (body.error) throw new Error(body.error);
  if (!res.ok) throw new Error(`bridge server returned HTTP ${res.status} for ${request.tool}`);
  return body.data;
}

/** Files with a running plugin; empty when no server is up. */
export async function connectedFiles(): Promise<ConnectedFile[]> {
  try {
    return (await call<ConnectedFile[] | null>({ tool: "list_files" }, 2000)) ?? [];
  } catch {
    return [];
  }
}

/** Turns `call` arguments into a request. The leader takes inline code only, so codePath is read here. */
export function parseCall(
  args: string[],
  readFile: (file: string) => string = (file) => readFileSync(file, "utf8")
): CallRequest {
  const rest = [...args];
  const option = (flag: string): string | undefined => {
    const at = rest.indexOf(flag);
    if (at < 0) return undefined;
    const [, value] = rest.splice(at, 2);
    if (!value) throw new Error(`${flag} needs a value\n${CALL_USAGE}`);
    return value;
  };
  const nodeIds = option("-n")?.split(",");
  const fileKey = option("-f");
  const [tool, json = "{}", ...extra] = rest;
  if (!tool || tool.startsWith("-") || extra.length > 0) throw new Error(CALL_USAGE);
  let params: Record<string, unknown>;
  try {
    params = JSON.parse(json);
  } catch {
    throw new Error(`params must be valid JSON\n${CALL_USAGE}`);
  }
  if (typeof params.codePath === "string") {
    const { codePath, ...others } = params;
    params = { ...others, code: readFile(codePath) };
  }
  return { tool, params, ...(nodeIds && { nodeIds }), ...(fileKey && { fileKey }) };
}
