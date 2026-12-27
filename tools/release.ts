#!/usr/bin/env bun
import { fail, read, root, run } from "./run.ts";

if (read(["git", "branch", "--show-current"]) !== "main") fail("not on main");
if (read(["git", "status", "--porcelain"])) fail("uncommitted changes; commit them first");
const { version } = await Bun.file(`${root}/server/package.json`).json();
// Plain v* tags belong to upstream and would collide on the next sync.
const tag = `fork-v${version}`;
if (read(["git", "ls-remote", "--tags", "origin", tag])) {
  fail(`${tag} exists; next: raise the version in server/package.json`);
}
run(["git", "push", "origin", "main"]);
run(
  [
    "gh",
    "release",
    "create",
    tag,
    "--repo",
    "maoyeedy/figma-mcp-bridge",
    "--target",
    "main",
  ].concat(["--title", tag, "--generate-notes"])
);
console.log(`ok: ${tag} released; next: gh run watch, then bun add -g figma-mcp-bridge@${version}`);
