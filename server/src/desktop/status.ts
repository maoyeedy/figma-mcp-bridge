import { existsSync, readFileSync } from "node:fs";
import { VERSION } from "../version.js";
import { bridgeInfo, connectedFiles, type BridgeInfo, type ConnectedFile } from "./client.js";
import {
  CDP_PORT,
  debugPortOwner,
  figmaRunning,
  findFigma,
  type FigmaInstall,
  patchState,
  type PatchState,
  shortcut,
} from "./figma.js";
import {
  pluginCurrent,
  pluginDir,
  pluginStamp,
  readSettings,
  registerPlugin,
  settingsFile,
} from "./plugin.js";

export interface StatusDeps {
  version: string;
  platform: NodeJS.Platform;
  findFigma: () => FigmaInstall | undefined;
  readAsar: (asarPath: string) => Buffer;
  figmaRunning: () => boolean;
  debugPortOwner: () => Promise<string | undefined>;
  shortcutExists: () => boolean;
  pluginCurrent: () => boolean;
  pluginStamp: () => string | undefined;
  pluginImported: () => boolean;
  bridgeInfo: () => Promise<BridgeInfo | undefined>;
  connectedFiles: () => Promise<ConnectedFile[]>;
}

export interface StatusReport {
  ok: boolean;
  exitCode: 0 | 1 | 2;
  error?: string;
  next: string;
  lines: string[];
}

/** Gathers real state; read-only (never patches, starts Figma or writes settings). */
export const defaultStatusDeps = (): StatusDeps => ({
  version: VERSION,
  platform: process.platform,
  findFigma,
  readAsar: (asarPath) => readFileSync(asarPath),
  figmaRunning,
  debugPortOwner,
  shortcutExists: () => existsSync(shortcut),
  pluginCurrent,
  pluginStamp: () => pluginStamp(),
  pluginImported: () => {
    try {
      return !registerPlugin(readSettings(), pluginDir);
    } catch {
      return false;
    }
  },
  bridgeInfo,
  connectedFiles,
});

export async function buildStatusReport(deps: StatusDeps): Promise<StatusReport> {
  const lines: string[] = [];
  const runNext = "run `figma-mcp-bridge open` (or `setup --apply` if setup items are missing)";
  const figma = deps.findFigma();
  if (!figma) {
    return {
      ok: false,
      exitCode: 1,
      error: "Figma desktop is not installed; set FIGMA_BIN if it is elsewhere",
      next: "install Figma desktop or set FIGMA_BIN",
      lines: [],
    };
  }

  const patch: PatchState | "unreadable" = (() => {
    try {
      return patchState(deps.readAsar(figma.asar));
    } catch {
      return "unreadable";
    }
  })();
  const running = deps.figmaRunning();
  const portOwner = await deps.debugPortOwner();
  const portState = portOwner
    ? /figma/i.test(portOwner)
      ? `open (${portOwner})`
      : `another program (${portOwner})`
    : "none";
  const runState = !running
    ? "closed"
    : portOwner && /figma/i.test(portOwner)
      ? `running with debug port ${CDP_PORT}`
      : `running WITHOUT debug port`;
  lines.push(`figma:      ${figma.version} at ${figma.exe}`);
  lines.push(`state:      ${runState}; app.asar ${patch}`);
  lines.push(`port ${CDP_PORT}:   ${portState}`);

  const shortOk = deps.shortcutExists();
  const pluginOk = deps.pluginCurrent();
  const stamp = deps.pluginStamp();
  lines.push(
    `shortcut:   ${shortOk ? `present (${shortcut})` : "missing"} (needed when Figma is closed)`
  );
  lines.push(
    `plugin:     ${pluginOk ? "files current" : "files outdated or missing"}; stamp ${stamp ?? "none"}`
  );

  const importOk = deps.pluginImported();
  lines.push(
    importOk
      ? `settings:   plugin import registered (${settingsFile})`
      : `settings:   plugin import MISSING, pointing elsewhere or unreadable (${settingsFile})`
  );

  const server: BridgeInfo | undefined = await deps.bridgeInfo();
  const files = server ? await deps.connectedFiles() : [];
  if (!server) {
    lines.push(`bridge:     no server on port 1994 (runs while an MCP client session is open)`);
  } else {
    const mismatch = server.version !== deps.version;
    lines.push(
      `bridge:     server ${server.version}${mismatch ? ` (package is ${deps.version} -- an older/running client owns port 1994; restart MCP clients to load ${deps.version})` : ""}`
    );
    const rs = server.runScriptEnabled;
    lines.push(
      `run_script: ${rs === undefined ? "unknown (old server, restart client)" : rs ? "yes" : "no (set FIGMA_BRIDGE_ENABLE_RUN_SCRIPT=1 and restart MCP clients)"}`
    );
  }
  lines.push(
    `connected:  ${files.length ? files.map((f) => `${f.fileName} (${f.fileKey})`).join(", ") : "none"}`
  );

  const problems: string[] = [];
  if (patch !== "patched") problems.push("app.asar patch missing");
  if (!shortOk) problems.push("shortcut missing");
  if (!importOk) problems.push("plugin import missing");
  if (running && !portOwner)
    problems.push("Figma runs without the debug port (quit from tray, then open)");
  if (portOwner && !/figma/i.test(portOwner))
    problems.push(`port ${CDP_PORT} belongs to another program`);
  if (!pluginOk) problems.push("plugin files outdated");
  if (!server) problems.push("no bridge server running");
  else {
    if (server.version !== deps.version)
      problems.push(`server version ${server.version} != ${deps.version}`);
    if (server.runScriptEnabled !== true)
      problems.push(
        server.runScriptEnabled === false
          ? "run_script disabled on server (set FIGMA_BRIDGE_ENABLE_RUN_SCRIPT=1 in every MCP client config and restart)"
          : "run_script state unknown (restart MCP clients to update the server)"
      );
  }
  if (files.length === 0) problems.push("no plugin file connected");

  const ready =
    patch === "patched" &&
    running &&
    !!portOwner &&
    /figma/i.test(portOwner) &&
    pluginOk &&
    importOk &&
    server?.runScriptEnabled === true &&
    files.length > 0;

  let next = "ready";
  if (!ready) {
    if (!running) next = "start Figma for the bridge: run `figma-mcp-bridge open`";
    else if (patch !== "patched" || !shortOk || !importOk || !pluginOk)
      next = "run `figma-mcp-bridge setup --apply` (quit Figma from the tray first), then `open`";
    else next = runNext;
  }

  return { ok: ready, exitCode: ready ? 0 : 2, next, lines };
}

export function formatStatus(report: StatusReport, json: boolean): string {
  if (json) {
    return JSON.stringify(
      {
        ok: report.ok,
        exitCode: report.exitCode,
        ...(report.error && { error: report.error }),
        next: report.next,
        lines: report.lines,
      },
      null,
      2
    );
  }
  if (report.error) return `error: ${report.error}\nnext: ${report.next}`;
  return [...report.lines, `${report.ok ? "ok" : "next"}: ${report.next}`].join("\n");
}
