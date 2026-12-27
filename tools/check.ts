#!/usr/bin/env bun
// The full gate: build, typecheck, lint, format check and tests. Installs missing dependencies
// first, so a fresh clone needs no setup step before `just check`.
import { existsSync } from "node:fs";
import path from "node:path";
import { root, run } from "./run.ts";

for (const project of ["", "server", "plugin"]) {
  const dir = path.join(root, project);
  if (!existsSync(path.join(dir, "node_modules"))) {
    run(["bun", "install", "--frozen-lockfile"], dir);
  }
}

run(["bun", "tools/build.ts"]);
for (const script of ["typecheck", "lint", "fmt:check", "test"]) {
  run(["bun", "run", script]);
}
