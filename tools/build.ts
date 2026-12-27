#!/usr/bin/env bun
import path from "node:path";
import { root, run } from "./run.ts";

const server = path.join(root, "server");
const plugin = path.join(root, "plugin");
for (const dir of [plugin, server]) {
  run(["bun", "install", "--frozen-lockfile"], dir);
  run(["bun", "run", "build"], dir);
}
run(["bun", "run", "bundle-plugin"], server);
console.log("ok: built server/dist");
