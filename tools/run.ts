import { spawnSync } from "node:child_process";
import path from "node:path";

export const root = path.resolve(import.meta.dir, "..");

export function fail(message: string): never {
  console.error(`FAIL: ${message}`);
  process.exit(1);
}

/** Runs a command with its output shown; stops the script when it fails. */
export function run(command: string[], cwd = root): void {
  const { status } = spawnSync(command[0], command.slice(1), { cwd, stdio: "inherit" });
  if (status !== 0) fail(command.join(" "));
}

/** Returns the trimmed output of a command; stops the script when it fails. */
export function read(command: string[], cwd = root): string {
  const { status, stdout, stderr } = spawnSync(command[0], command.slice(1), {
    cwd,
    encoding: "utf8",
  });
  if (status !== 0) fail(`${command.join(" ")}\n${stderr}`);
  return stdout.trim();
}
