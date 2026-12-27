#!/usr/bin/env bun
import { fail, read, run } from "./run.ts";

const args = process.argv.slice(2);
if (args.some((arg) => arg !== "--apply")) fail("usage: just sync [--apply]");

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
  run(["git", "merge", "--no-edit", tag]);
  console.log(`ok: merged ${tag}; next: just check`);
}
