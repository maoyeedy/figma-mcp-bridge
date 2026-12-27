// Copies the built plugin into server/dist/plugin, so the npm package and a checkout both carry it.

import { cpSync, existsSync, mkdirSync } from "node:fs";
import path from "node:path";

const plugin = path.resolve(import.meta.dirname, "../../plugin");
const target = path.resolve(import.meta.dirname, "../dist/plugin");

if (!existsSync(path.join(plugin, "dist/code.js"))) {
  console.error("plugin/dist is missing; run `bun run build` in plugin/ first");
  process.exit(1);
}
mkdirSync(target, { recursive: true });
for (const item of ["manifest.json", "dist"]) {
  cpSync(path.join(plugin, item), path.join(target, item), { recursive: true });
}
