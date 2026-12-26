#!/usr/bin/env bun
import { spawnSync } from "node:child_process";

const ID = "Figma.Figma";

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

function winget(
  args: string[],
  mode: "silent" | "quiet" | "capture" | "echo"
): { status: number; stdout: string } {
  // stderr is dropped wherever the caller only reads stdout, and kept where a failure is the
  // only thing the user can see.
  const stdio: ["ignore", "ignore" | "pipe" | "inherit", "ignore" | "inherit"] =
    mode === "silent"
      ? ["ignore", "ignore", "ignore"]
      : mode === "quiet"
        ? ["ignore", "ignore", "inherit"]
        : mode === "capture"
          ? ["ignore", "pipe", "ignore"]
          : ["ignore", "inherit", "inherit"];
  const result = spawnSync("winget", args, { encoding: "utf8", stdio });
  if (result.error) fail(`winget: ${result.error.message}`);
  return { status: result.status ?? 1, stdout: result.stdout ?? "" };
}

const args = process.argv.slice(2);
const version = args[0] ?? "";
if (version === "") fail("figma-install: missing <version>; expected: figma-install.ts <version>");
if (version.startsWith("-"))
  fail(`figma-install: unknown flag ${version}; expected: figma-install.ts <version>`);
if (args.length > 1)
  fail(`figma-install: unexpected argument ${args[1]}; expected: figma-install.ts <version>`);

// The probe answers through its exit code only, so every byte it writes is thrown away.
const listed =
  winget(["list", "--id", ID, "-e", "--accept-source-agreements"], "silent").status === 0;
if (!listed) {
  const install = winget(
    [
      "install",
      "--id",
      ID,
      "-e",
      "--version",
      version,
      "--accept-package-agreements",
      "--accept-source-agreements",
      "--disable-interactivity",
    ],
    "echo"
  );
  if (install.status !== 0) process.exit(install.status);
} else {
  const listing = winget(
    ["list", "--id", ID, "-e", "--accept-source-agreements"],
    "capture"
  ).stdout;
  if (listing.toLowerCase().includes(version.toLowerCase())) {
    console.log(`Figma ${version} already installed`);
  } else {
    // Figma self-updates and the bridge patch follows whatever build is installed: warn, do not fail.
    console.warn(
      `WARNING: Figma is not on the team build ${version}; Figma self-updates and the bridge patch follows the installed build`
    );
  }
}

const pinLines = () =>
  winget(["pin", "list"], "capture")
    .stdout.split("\n")
    .map((line) => line.replace(/\r$/, ""))
    .filter((line) => line.toLowerCase().includes(ID.toLowerCase()));

if (pinLines().length === 0)
  winget(["pin", "add", "--id", ID, "-e", "--blocking", "--accept-source-agreements"], "quiet");
for (const line of pinLines()) console.log(line);
