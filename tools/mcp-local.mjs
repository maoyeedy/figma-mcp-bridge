#!/usr/bin/env node
// Local-development MCP launcher for this checkout (referenced by .mcp.json).
// Builds server/dist (and plugin/dist if sources changed) only when stale, never touches the
// global `figma-mcp-bridge` install on PATH, and never overwrites installed plugin files in Figma.
import { spawn, spawnSync } from "node:child_process";
import { existsSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function newestMtime(target) {
  if (!existsSync(target)) return 0;
  const st = statSync(target);
  if (!st.isDirectory()) return st.mtimeMs;
  let newest = 0;
  for (const name of readdirSync(target)) {
    if (name === "node_modules" || name === "dist") continue;
    newest = Math.max(newest, newestMtime(path.join(target, name)));
  }
  return newest;
}

const serverDist = path.join(root, "server/dist/index.js");
const pluginDist = path.join(root, "plugin/dist/code.js");
const bundledPlugin = path.join(root, "server/dist/plugin/dist/code.js");
const serverMtime = existsSync(serverDist) ? statSync(serverDist).mtimeMs : 0;
const pluginMtime = Math.max(
  existsSync(pluginDist) ? statSync(pluginDist).mtimeMs : 0,
  existsSync(bundledPlugin) ? statSync(bundledPlugin).mtimeMs : 0
);

const serverStale =
  !serverMtime ||
  newestMtime(path.join(root, "server/src")) > serverMtime ||
  newestMtime(path.join(root, "server/scripts")) > serverMtime ||
  newestMtime(path.join(root, "skills")) > serverMtime;
const pluginStale =
  !pluginMtime ||
  newestMtime(path.join(root, "plugin/src")) > pluginMtime ||
  newestMtime(path.join(root, "plugin/package.json")) > pluginMtime;

if (pluginStale || serverStale) {
  const script = pluginStale ? "tools/build.ts" : "tools/build-server.ts";
  const r = spawnSync("bun", [script], { cwd: root, stdio: ["ignore", "inherit", "inherit"] });
  if (r.status !== 0) process.exit(r.status ?? 1);
}

const child = spawn(process.execPath, [serverDist, ...process.argv.slice(2)], {
  cwd: root,
  stdio: "inherit",
  env: process.env,
});
child.on("exit", (code, signal) => {
  if (signal) process.kill(process.pid, signal);
  else process.exit(code ?? 0);
});
process.on("SIGINT", () => child.kill("SIGINT"));
process.on("SIGTERM", () => child.kill("SIGTERM"));
