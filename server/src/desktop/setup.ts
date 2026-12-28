import { existsSync, readFileSync } from "node:fs";
import { VERSION } from "../version.js";
import { bridgeInfo, connectedFiles } from "./client.js";
import {
  debugPortOwner,
  figmaRunning,
  findFigma,
  patchFigma,
  patchState,
  shortcut,
  writeShortcut,
} from "./figma.js";
import type { Log } from "./open.js";
import {
  installPlugin,
  pluginCurrent,
  pluginDir,
  readSettings,
  registerPlugin,
  saveSettings,
} from "./plugin.js";

interface Step {
  what: string;
  done: boolean;
  /** Figma holds or rewrites the file while it runs. */
  needsFigmaClosed: boolean;
  run: () => void;
}

/**
 * Reports what Figma desktop still needs for the bridge, and does it with `apply`.
 * @returns Exit code: 0 all in place, 1 a step could not run, 2 changes wait for --apply.
 */
export async function setup(apply: boolean, log: Log): Promise<number> {
  if (process.platform !== "win32") throw new Error("setup supports Windows only");
  const figma = findFigma();
  if (!figma) throw new Error("Figma desktop is not installed; set FIGMA_BIN if it is elsewhere");

  const running = figmaRunning();
  const port = running && (await debugPortOwner()) ? "with" : "without";
  log(`figma   ${figma.version}, ${running ? `running ${port} the debug port` : "closed"}`);
  const info = await bridgeInfo();
  const server = info ? (info.version ?? "unknown") : undefined;
  const files = (await connectedFiles()).map((f) => f.fileName).join(", ") || "no file";
  const runScript = !info
    ? ""
    : info.runScriptEnabled === undefined
      ? ", run_script unknown (old server, restart client)"
      : info.runScriptEnabled
        ? ", run_script enabled"
        : ", run_script DISABLED (set FIGMA_BRIDGE_ENABLE_RUN_SCRIPT=1 and restart MCP clients)";
  log(
    `bridge  ${VERSION}, ${server ? `server ${server} connected to ${files}${runScript}` : "no server running"}`
  );

  const settings = readSettings();
  const steps: Step[] = [
    {
      what: `debug-port patch in ${figma.asar}`,
      done: patchState(readFileSync(figma.asar)) === "patched",
      needsFigmaClosed: true,
      run: () => patchFigma(figma),
    },
    {
      what: `shortcut ${shortcut}`,
      done: existsSync(shortcut),
      needsFigmaClosed: false,
      run: () => writeShortcut(figma),
    },
    {
      what: `plugin files in ${pluginDir}`,
      done: pluginCurrent(),
      needsFigmaClosed: false,
      run: installPlugin,
    },
    {
      what: "plugin import in Figma's settings",
      done: !registerPlugin(settings, pluginDir),
      needsFigmaClosed: true,
      run: () => saveSettings(settings),
    },
  ];

  let left = 0;
  for (const { what, done, needsFigmaClosed, run } of steps) {
    if (done) {
      log(`ok      ${what}`);
    } else if (!apply) {
      left++;
      log(`update  ${what}`);
    } else if (needsFigmaClosed && running) {
      left++;
      log(`blocked ${what}: quit Figma first, from the tray icon too`);
    } else {
      // One step that fails, such as a patch that no longer fits, must not stop the others.
      try {
        run();
        log(`updated ${what}`);
      } catch (error) {
        left++;
        log(`failed  ${what}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
  }
  if (left === 0) log("ok: Figma is set up; next: figma-mcp-bridge open");
  else if (apply)
    log(
      `FAIL: ${left} not done; next: fix what is named above, then figma-mcp-bridge setup --apply`
    );
  else log(`dry run: ${left} changes; next: figma-mcp-bridge setup --apply`);
  return left === 0 ? 0 : apply ? 1 : 2;
}
