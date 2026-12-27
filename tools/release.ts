#!/usr/bin/env bun
import { spawnSync } from "node:child_process";
import { createInterface } from "node:readline";
import { fail, read, root, run } from "./run.ts";

/** npm-style y/N prompt; Enter, EOF, or anything but y/yes declines. */
function confirm(question: string): Promise<boolean> {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  return new Promise((resolve) => {
    let answered = false;
    rl.question(`${question} (y/N) `, (answer) => {
      answered = true;
      rl.close();
      resolve(/^y(es)?$/i.test(answer.trim()));
    });
    rl.once("close", () => {
      if (!answered) resolve(false);
    });
  });
}

if (read(["git", "branch", "--show-current"]) !== "main") fail("not on main");
if (read(["git", "status", "--porcelain"])) fail("uncommitted changes; commit them first");
const { version } = await Bun.file(`${root}/server/package.json`).json();
// Plain v* tags belong to upstream and would collide on the next sync.
const tag = `fork-v${version}`;
const repo = "maoyeedy/figma-mcp-bridge";
if (read(["git", "ls-remote", "--tags", "origin", tag])) {
  fail(`${tag} exists; next: raise the version in server/package.json`);
}
if (!(await confirm("Push main and publish to npm?"))) {
  console.log("Aborted.");
  process.exit(0);
}
run(["git", "push", "origin", "main"]);
run(
  ["gh", "release", "create", tag, "--repo", repo, "--target", "main"].concat([
    "--title",
    tag,
    "--generate-notes",
  ])
);

// The release only starts the publish workflow, so wait for npm's answer.
const find = [
  "gh",
  "run",
  "list",
  "--repo",
  repo,
  "--workflow",
  "npm-publish.yml",
  "--branch",
  tag,
];
let id = "";
for (let i = 0; i < 15 && !id; i++) {
  await Bun.sleep(2000);
  id = read([...find, "--json", "databaseId", "--jq", ".[0].databaseId // empty"]);
}
if (!id) fail(`no publish run for ${tag}; next: gh run list --repo ${repo}`);
const watch = ["gh", "run", "watch", id, "--repo", repo, "--exit-status", "--compact"];
if (spawnSync(watch[0], watch.slice(1), { stdio: "inherit" }).status !== 0) {
  fail(`npm did not get ${version}; next: fix the cause, then gh run rerun ${id} --repo ${repo}`);
}
console.log(`ok: ${version} is on npm; next: bun add -g figma-mcp-bridge@${version}`);
