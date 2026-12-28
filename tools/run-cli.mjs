// Pure Node script (no Bun-only import.meta.dir) so `just` shell wrapping cannot drop CLI arguments.
// Builds the server, refreshes the global `figma-mcp-bridge` package (CLI only), then runs that exact
// installed entrypoint so probes and agents never execute a stale global build.
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2).filter((a) => a !== "--");
if (args.length === 0) {
  console.error("next: pass at least one CLI subcommand, e.g. status or --help");
  process.exit(2);
}

function run(command, commandArgs) {
  const r = spawnSync(command, commandArgs, { cwd: root, stdio: "inherit" });
  if (r.status !== 0) process.exit(r.status ?? 1);
}

run("bun", ["tools/build-server.ts"]);
run("bun", ["tools/install.ts", "--cli-only"]);

const binResult = spawnSync("bun", ["pm", "bin", "-g"], { encoding: "utf8" });
const entry = path.join(
  (binResult.stdout || "").trim(),
  "../install/global/node_modules/figma-mcp-bridge/dist/index.js"
);
if (!existsSync(entry)) {
  console.error(`FAIL: installed entrypoint missing after sync: ${entry}`);
  process.exit(1);
}

const result = spawnSync(process.execPath, [entry, ...args], { stdio: "inherit" });
process.exit(result.status ?? 1);
