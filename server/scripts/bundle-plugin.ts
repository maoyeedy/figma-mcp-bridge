// Puts what the npm package needs from the rest of the repo into server/: the built plugin, README,
// INSTALL, CREDITS and the license.

import { copyFileSync, cpSync, existsSync, mkdirSync, rmSync } from "node:fs";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "../..");
const plugin = path.join(root, "plugin");
const server = path.join(root, "server");
const target = path.join(server, "dist/plugin");

if (!existsSync(path.join(plugin, "dist/code.js"))) {
  console.error("plugin/dist is missing; run `bun run build` in plugin/ first");
  process.exit(1);
}
mkdirSync(target, { recursive: true });
for (const item of ["manifest.json", "dist"]) {
  cpSync(path.join(plugin, item), path.join(target, item), { recursive: true });
}
for (const file of ["README.md", "LICENSE.md", "INSTALL.md", "CREDITS.md"]) {
  copyFileSync(path.join(root, file), path.join(server, file));
}
// Fork: ship the agent skill and run_script recipes inside dist so npm's `files: ["dist"]` carries them.
const skillSource = path.join(root, "skills");
if (existsSync(skillSource)) {
  rmSync(path.join(server, "dist/skills"), { recursive: true, force: true });
  cpSync(skillSource, path.join(server, "dist/skills"), { recursive: true });
}
