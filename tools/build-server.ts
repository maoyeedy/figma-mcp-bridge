#!/usr/bin/env bun
// Compiles only the server (tsc + plugin/skill bundling) without rebuilding the plugin UI/sandbox.
import { existsSync } from "node:fs";
import path from "node:path";
import { root, run } from "./run.ts";

const server = path.join(root, "server");
const plugin = path.join(root, "plugin");
if (!existsSync(path.join(plugin, "dist", "code.js"))) {
  run(["bun", "tools/build.ts"], root);
} else {
  if (!existsSync(path.join(server, "node_modules"))) {
    run(["bun", "install", "--frozen-lockfile"], server);
  }
  run(["bun", "run", "build"], server);
  run(["bun", "run", "bundle-plugin"], server);
}
