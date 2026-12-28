// Pure Node script (no Bun-only import.meta.dir) so `just` shell wrapping cannot drop CLI arguments.
// By default builds when server sources are newer than server/dist and syncs the global CLI only when
// it is older than the fresh build. `--no-build` / `--skip-build` runs server/dist/index.js directly.
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

export function parseRunCliArgs(argv) {
  let noBuild = false;
  const args = [];
  for (const arg of argv) {
    if (arg === "--no-build" || arg === "--skip-build") noBuild = true;
    else if (arg !== "--") args.push(arg);
  }
  return { noBuild, args };
}

export function newestMtime(target) {
  if (!existsSync(target)) return 0;
  const st = statSync(target);
  if (!st.isDirectory()) return st.mtimeMs;
  let newest = 0;
  for (const name of readdirSync(target)) {
    const child = newestMtime(path.join(target, name));
    if (child > newest) newest = child;
  }
  return newest;
}

export function needsBuild({ srcNewest, distMtime }) {
  return distMtime === null || srcNewest > distMtime;
}

export function isStale(srcPaths, distFile) {
  const distMtime = existsSync(distFile) ? statSync(distFile).mtimeMs : null;
  const srcNewest = Math.max(0, ...srcPaths.map((p) => newestMtime(p)));
  return needsBuild({ srcNewest, distMtime });
}

function run(command, commandArgs) {
  const r = spawnSync(command, commandArgs, { cwd: root, stdio: "inherit" });
  if (r.status !== 0) process.exit(r.status ?? 1);
}

function main() {
  const { noBuild, args } = parseRunCliArgs(process.argv.slice(2));
  if (args.length === 0) {
    console.error("next: pass at least one CLI subcommand, e.g. status or --help");
    process.exit(2);
  }

  const distEntry = path.join(root, "server/dist/index.js");
  let entry = distEntry;
  if (noBuild) {
    if (!existsSync(distEntry)) {
      console.error(`FAIL: ${distEntry} missing; build first with bun tools/build-server.ts`);
      process.exit(1);
    }
  } else {
    if (
      isStale(
        [
          path.join(root, "server/src"),
          path.join(root, "server/scripts"),
          path.join(root, "skills"),
        ],
        distEntry
      )
    ) {
      run("bun", ["tools/build-server.ts"]);
    }
    const binResult = spawnSync("bun", ["pm", "bin", "-g"], { encoding: "utf8" });
    const globalEntry = path.join(
      (binResult.stdout || "").trim(),
      "../install/global/node_modules/figma-mcp-bridge/dist/index.js"
    );
    if (!existsSync(globalEntry) || statSync(globalEntry).mtimeMs < statSync(distEntry).mtimeMs) {
      run("bun", ["tools/install.ts", "--cli-only"]);
    }
    entry = globalEntry;
  }

  const result = spawnSync(process.execPath, [entry, ...args], { stdio: "inherit" });
  process.exit(result.status ?? 1);
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))
) {
  main();
}
