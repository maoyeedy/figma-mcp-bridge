#!/usr/bin/env bun
import { existsSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { fail, read, root, run } from "./run.ts";

/** Upstream files this fork deleted; a later upstream edit to one is not worth a conflict. */
const DELETED = ["AGENTS.MD", "plugin/AGENTS.md", ".github/workflows/release.yml"];

/** Fields of server/package.json that stay this fork's; upstream changes its version every release. */
const OURS = ["name", "version", "scripts", "repository", "homepage", "bugs"];
const PACKAGE = "server/package.json";

const args = process.argv.slice(2);
if (args.some((arg) => arg !== "--apply")) fail("usage: just sync [--apply]");

const conflicts = (): string[] =>
  read(["git", "diff", "--name-only", "--diff-filter=U"]).split("\n").filter(Boolean);

async function settleKnownConflicts(): Promise<void> {
  for (const file of conflicts()) {
    if (DELETED.includes(file)) {
      run(["git", "rm", "--quiet", file]);
    } else if (file === PACKAGE) {
      const ours = JSON.parse(read(["git", "show", `:2:${file}`]));
      const merged = JSON.parse(read(["git", "show", `:3:${file}`]));
      for (const field of OURS) merged[field] = ours[field];
      await Bun.write(`${root}/${file}`, JSON.stringify(merged, null, 2) + "\n");
      run(["git", "add", file]);
    }
  }
}

run(["git", "fetch", "--quiet", "--tags", "upstream"]);
// Upstream owns the v* tags; this fork releases as fork-v*.
const tag = read(["git", "tag", "--list", "v*", "--sort=-v:refname"]).split("\n")[0];
const missing = read(["git", "log", "--oneline", `HEAD..${tag}`]);
if (!missing) {
  console.log(`ok: up to date with upstream ${tag}`);
} else if (args.length === 0) {
  console.log(missing);
  console.log(`dry run: ${missing.split("\n").length} commits to ${tag}; next: just sync --apply`);
} else {
  if (read(["git", "status", "--porcelain"])) fail("uncommitted changes; commit them first");
  const merge = spawnSync("git", ["merge", "--no-edit", tag], { cwd: root, encoding: "utf8" });
  if (merge.status !== 0) {
    if (
      !existsSync(read(["git", "rev-parse", "--path-format=absolute", "--git-path", "MERGE_HEAD"]))
    )
      fail(`git merge ${tag}\n${merge.stderr}`);
    await settleKnownConflicts();
    const left = conflicts();
    if (left.length > 0) {
      fail(`conflicts in ${left.join(", ")}; next: resolve them, then git commit --no-edit`);
    }
    run(["git", "commit", "--quiet", "--no-edit"]);
  }
  console.log(`ok: merged ${tag}; next: just check`);
}
