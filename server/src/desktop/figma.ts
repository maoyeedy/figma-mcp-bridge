import { spawn, spawnSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  readdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

/**
 * The Figma desktop install on Windows. Figma strips --remote-debugging-port from its own command
 * line, so app.asar gets a same-length patch that makes it strip a switch that does not exist.
 * Every Figma update brings an unpatched app folder.
 */

export const CDP_PORT = 9222;

const STRIPS_PORT = Buffer.from('removeSwitch("remote-debugging-port")');
const KEEPS_PORT = Buffer.from('removeSwitch("remote-debugXing-port")');

export type PatchState = "patched" | "unpatched" | "unknown";

export interface FigmaInstall {
  exe: string;
  asar: string;
  version: string;
}

export function patchState(asar: Buffer): PatchState {
  if (asar.includes(STRIPS_PORT)) return "unpatched";
  return asar.includes(KEEPS_PORT) ? "patched" : "unknown";
}

/** Patches every occurrence in place; the length never changes, so the archive needs no repacking. */
export function patchBuffer(asar: Buffer): void {
  for (let at = asar.indexOf(STRIPS_PORT); at >= 0; at = asar.indexOf(STRIPS_PORT, at)) {
    KEEPS_PORT.copy(asar, at);
  }
}

/** The installer keeps one app-<version> folder per release and starts the highest one. */
export function newestApp(names: string[]): string | undefined {
  return names
    .filter((name) => /^app-\d+(\.\d+)*$/.test(name))
    .sort((a, b) => a.localeCompare(b, "en", { numeric: true }))
    .at(-1);
}

export function findFigma(): FigmaInstall | undefined {
  const exe = [
    process.env.FIGMA_BIN,
    path.join(process.env.LOCALAPPDATA ?? "", "Figma", "Figma.exe"),
    path.join(homedir(), "scoop", "apps", "figma", "current", "Figma.exe"),
  ].find((candidate) => candidate && existsSync(candidate));
  if (!exe) return undefined;
  const root = path.dirname(realpathSync(exe));
  const asarIn = (dir: string): string => path.join(root, dir, "resources", "app.asar");
  if (existsSync(asarIn("."))) return { exe, asar: asarIn("."), version: path.basename(root) };
  const app = newestApp(readdirSync(root).filter((name) => existsSync(asarIn(name))));
  return app ? { exe, asar: asarIn(app), version: app.slice("app-".length) } : undefined;
}

/** Figma must be closed. */
export function patchFigma({ asar }: FigmaInstall): void {
  const content = readFileSync(asar);
  const state = patchState(content);
  if (state === "patched") return;
  if (state === "unknown") {
    throw new Error(
      `Figma changed its startup code, so the debug-port patch does not fit: ${asar}`
    );
  }
  copyFileSync(asar, asar + ".bak");
  patchBuffer(content);
  writeFileSync(asar, content);
}

export function figmaRunning(): boolean {
  const { stdout } = spawnSync("tasklist", ["/FI", "IMAGENAME eq Figma.exe", "/NH"], {
    encoding: "utf8",
    windowsHide: true,
  });
  return /Figma\.exe/i.test(stdout ?? "");
}

export interface PortReport {
  /** Processes that own the debug port, also when they no longer exist. */
  owners: number[];
  agents: { id: number; parent: number }[];
}

/**
 * Figma's font helper can outlive the Figma that started it and keep the inherited debug port, which
 * stops the next Figma from opening it. Only a helper whose dead parent owns the port is at fault.
 */
export function portBlockers({ owners, agents }: PortReport): number[] {
  return agents.filter(({ parent }) => owners.includes(parent)).map(({ id }) => id);
}

/**
 * Ends the font helpers that block the debug port; Figma starts a new one. Figma must be closed.
 * @returns Whether a helper was ended.
 */
export function releaseDebugPort(): boolean {
  const script = [
    `$owners = @(Get-NetTCPConnection -LocalPort ${CDP_PORT} -State Listen -ErrorAction SilentlyContinue | ForEach-Object { [int]$_.OwningProcess })`,
    "$agents = @(Get-CimInstance Win32_Process -Filter \"Name='figma_agent.exe'\" | ForEach-Object { @{ id = [int]$_.ProcessId; parent = [int]$_.ParentProcessId } })",
    "ConvertTo-Json -Compress -Depth 3 @{ owners = $owners; agents = $agents }",
  ].join("; ");
  const { status, stdout } = spawnSync(
    "powershell.exe",
    ["-NoProfile", "-NonInteractive", "-Command", script],
    { encoding: "utf8", windowsHide: true }
  );
  if (status !== 0) return false;
  const report: PortReport = JSON.parse(stdout);
  const blockers = portBlockers(report);
  for (const id of blockers) process.kill(id);
  return blockers.length > 0;
}

/** Browser name behind the debug port, or undefined when nothing answers. */
export async function debugPortOwner(): Promise<string | undefined> {
  try {
    const res = await fetch(`http://127.0.0.1:${CDP_PORT}/json/version`, {
      signal: AbortSignal.timeout(1500),
    });
    const info = (await res.json()) as Record<string, string>;
    return info["User-Agent"] ?? info.Browser ?? "unknown";
  } catch {
    return undefined;
  }
}

/**
 * The debug flag lives on this second shortcut only: the port is unauthenticated control of the
 * Figma session, so the everyday shortcut must not open it. It also records that setup ran.
 */
export const shortcut = path.join(
  process.env.APPDATA ?? "",
  "Microsoft/Windows/Start Menu/Programs/Figma (bridge).lnk"
);

export function writeShortcut({ exe }: FigmaInstall): void {
  const script = [
    "$ErrorActionPreference = 'Stop'",
    "$s = (New-Object -ComObject WScript.Shell).CreateShortcut($env:BRIDGE_LNK)",
    "$s.TargetPath = $env:BRIDGE_EXE",
    "$s.WorkingDirectory = Split-Path -Parent $env:BRIDGE_EXE",
    "$s.IconLocation = $env:BRIDGE_EXE + ',0'",
    "$s.Arguments = $env:BRIDGE_ARGS",
    "$s.Description = 'Figma with the debug port open for figma-mcp-bridge'",
    "$s.Save()",
  ].join("; ");
  const { status, stderr } = spawnSync(
    "powershell.exe",
    ["-NoProfile", "-NonInteractive", "-Command", script],
    {
      encoding: "utf8",
      windowsHide: true,
      env: {
        ...process.env,
        BRIDGE_LNK: shortcut,
        BRIDGE_EXE: exe,
        BRIDGE_ARGS: `--remote-debugging-port=${CDP_PORT}`,
      },
    }
  );
  if (status !== 0) throw new Error(`could not write ${shortcut}: ${stderr?.trim()}`);
}

/** Opens a shortcut or link through the shell, detached so Figma outlives this process. */
export function shellOpen(target: string): void {
  const [command, args] =
    process.platform === "win32" ? ["cmd", ["/c", "start", "", target]] : ["open", [target]];
  spawn(command, args, { detached: true, stdio: "ignore", windowsHide: true }).unref();
}
