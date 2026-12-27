#!/usr/bin/env bun
// Copies the build over the globally installed package. A linked or path-installed package would
// tie every MCP client to this checkout; `bun add -g --force figma-mcp-bridge` restores the release.
import { cpSync, existsSync, rmSync } from "node:fs";
import path from "node:path";
import { fail, read, root, run } from "./run.ts";

const server = path.join(root, "server");
const installed = path.join(
  read(["bun", "pm", "bin", "-g"]),
  "../install/global/node_modules/figma-mcp-bridge"
);
if (!existsSync(installed)) fail("not installed yet; next: bun add -g figma-mcp-bridge");

const dependencies = async (dir: string): Promise<string> =>
  JSON.stringify((await Bun.file(path.join(dir, "package.json")).json()).dependencies);
const changed = (await dependencies(server)) !== (await dependencies(installed));

rmSync(path.join(installed, "dist"), { recursive: true, force: true });
for (const item of ["dist", "package.json"]) {
  cpSync(path.join(server, item), path.join(installed, item), { recursive: true });
}
if (changed) run(["bun", "install", "--production"], installed);
run(["figma-mcp-bridge", "setup", "--apply"]);
console.log("next: reconnect figma-bridge in each MCP client; figma-mcp-bridge open --restart");
