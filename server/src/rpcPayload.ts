import type { RPCRequest } from "./types.js";
import {
  loadImageSourceAsBase64,
  loadLayersJson,
  readWorkspaceFile,
  resolveCreateSvgText,
} from "./tools.js";
import { MAX_SVG_BYTES } from "./schema.js";

/**
 * Resolves server-side file/source fields (`source` on create_svg/create_image/import_html_layers/
 * set_image_fill, `codePath` on run_script) into wire fields before `/rpc` schema validation,
 * mirroring what `tools.ts` resolves on the MCP path. Non-breaking: wire fields win when both
 * are supplied for a call that already passed MCP-style resolution.
 */
export async function resolveRpcPayload(
  rpcReq: RPCRequest,
  cwd: string = process.cwd()
): Promise<RPCRequest> {
  const { tool, params } = rpcReq;
  if (!params || typeof params !== "object") return rpcReq;

  if ((tool === "create_image" || tool === "set_image_fill") && typeof params.source === "string") {
    const imageBase64 = await loadImageSourceAsBase64(params.source, cwd);
    const { source: _source, ...rest } = params;
    return { ...rpcReq, params: { ...rest, imageBase64 } };
  }

  if (tool === "import_html_layers" && typeof params.source === "string") {
    const layers = await loadLayersJson(params.source, cwd);
    const { source: _source, ...rest } = params;
    return { ...rpcReq, params: { ...rest, layers } };
  }

  if (tool === "create_svg" && typeof params.source === "string") {
    const svgText = await resolveCreateSvgText(params.source, cwd);
    const { source: _source, svgText: _ignored, ...rest } = params;
    return { ...rpcReq, params: { ...rest, svgText } };
  }

  if (tool === "run_script") {
    if (params.code !== undefined && params.codePath !== undefined) {
      throw new Error("run_script: give exactly one of code or codePath");
    }
    if (typeof params.codePath === "string") {
      const code = (
        await readWorkspaceFile(params.codePath, cwd, MAX_SVG_BYTES, "codePath")
      ).toString("utf8");
      const { codePath: _codePath, ...rest } = params;
      return { ...rpcReq, params: { ...rest, code } };
    }
  }

  return rpcReq;
}
