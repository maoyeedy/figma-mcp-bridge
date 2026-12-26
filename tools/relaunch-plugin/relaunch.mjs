// Restarts the figma-bridge plugin: closes any running instance via the bridge,
// then launches it from Figma's Plugins menu (CDP).
// Figma must be running with --remote-debugging-port; see ./CLAUDE.md for setup.
// Usage: node relaunch.mjs [--port 9222] [--name "Figma MCP Bridge"] [--file <link, file key or title part>]
// Requires Node 22+ (global fetch/WebSocket) and a running bridge leader. No dependencies, any OS.

import { spawnSync } from "node:child_process";

const args = process.argv.slice(2);
const arg = (flag, fallback) => {
  const i = args.indexOf(flag);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};
const PORT = Number(arg("--port", process.env.FIGMA_PORT ?? 9222));
const PLUGIN = arg("--name", "Figma MCP Bridge");
const TARGET = arg("--file", "");
const LINK_KEY = TARGET.match(/^https:\/\/(?:www\.)?figma\.com\/(?:design|file)\/(\w+)/)?.[1];
const FILE = LINK_KEY ?? TARGET;
const BRIDGE_PORT = Number(process.env.FIGMA_BRIDGE_PORT ?? 1994);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const rpc = async (body, timeout = 2000) => {
  const res = await fetch(`http://127.0.0.1:${BRIDGE_PORT}/rpc`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeout),
  });
  return res.json();
};

// Ask the bridge leader which files have a plugin attached. Counting ESTABLISHED
// sockets on the port is wrong: follower MCP servers (a second Claude Code or
// OpenCode session) hold keep-alive connections to it too.
const connectedFiles = async () => {
  try {
    const { data } = await rpc({ tool: "list_files" });
    return Array.isArray(data) ? data : [];
  } catch {
    return [];
  }
};
const pluginConnected = async () => (await connectedFiles()).length > 0;

// Restart, not just launch: close every running instance first. There is no
// close API from outside, so the plugin closes itself through run_script. The
// close is deferred so the run_script reply leaves before the UI (and its
// WebSocket) is torn down; closePlugin cancels nothing that matters after that.
const running = await connectedFiles();
const closing = [];
for (const { fileKey, fileName } of running) {
  try {
    const { error } = await rpc(
      {
        tool: "run_script",
        params: { code: "setTimeout(() => figma.closePlugin(), 300); return 'closing';" },
        fileKey,
      },
      5000
    );
    if (error) console.error(`could not close plugin in ${fileName}: ${error}`);
    else closing.push(fileName);
  } catch (err) {
    console.error(`could not close plugin in ${fileName}: ${err.message}`);
  }
}
if (closing.length > 0) {
  const closeStart = Date.now();
  while ((await pluginConnected()) && Date.now() - closeStart < 10000) await sleep(250);
  if (await pluginConnected()) {
    console.error("plugin did not close within 10s; launching anyway");
  } else {
    console.log(`closed plugin in ${closing.join(", ")}`);
  }
}

// A Figma that just started restores its tabs over a few seconds, so give the design tab time.
let page;
for (let i = 0; i < 40 && !page; i++) {
  // Figma's own link scheme opens the file as a tab in the running app.
  if (i === 1 && LINK_KEY) {
    const link = `figma://design/${LINK_KEY}`;
    if (process.platform === "win32") spawnSync("cmd", ["/c", "start", "", link]);
    else spawnSync("open", [link]);
  }
  if (i) await sleep(500);
  let targets;
  try {
    targets = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json();
  } catch {
    console.error(
      `cannot reach Figma on port ${PORT}; close it and start "Figma (bridge)" (see setup.mjs)`
    );
    process.exit(2);
  }
  page = targets.find(
    (t) =>
      t.type === "page" &&
      t.url.includes("figma.com/design") &&
      (t.url.includes(FILE) || t.title.includes(FILE))
  );
}
if (!page) {
  console.error(`no design page${FILE && ` matching "${FILE}"`} open in Figma; open it and retry`);
  process.exit(3);
}

const ws = new WebSocket(page.webSocketDebuggerUrl);
let id = 0;
const pending = new Map();
const send = (method, params) =>
  new Promise((resolve) => {
    const mid = ++id;
    pending.set(mid, resolve);
    ws.send(JSON.stringify({ id: mid, method, params }));
  });
ws.addEventListener("message", (e) => {
  const m = JSON.parse(e.data);
  pending.get(m.id)?.(m.result ?? m.error);
  pending.delete(m.id);
});
await new Promise((r) => ws.addEventListener("open", r));

const evaluate = async (expression) => {
  const r = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails).slice(0, 300));
  return r.result.value;
};

// Launch from Main menu > Plugins (> Development). Not Quick Actions: an unmatched
// query there goes to Figma's AI agent. CDP keys do not reach browser-level
// accelerators, so click the DOM.
const menuItem = (name) => `[...document.querySelectorAll('[role^=menuitem]')].find(
  (e) => e.getClientRects().length && e.innerText.trim().split("\\n")[0] === ${JSON.stringify(name)})`;
const mainMenu = `document.querySelector('button[aria-label="Main menu"]')`;

// Poll instead of sleeping a guessed amount: menus render at different speeds per machine and build.
const click = async (target, timeout = 3000) => {
  const deadline = Date.now() + timeout;
  do {
    if (await evaluate(`(() => { const e = ${target}; e?.click(); return !!e; })()`)) return true;
    await sleep(100);
  } while (Date.now() < deadline);
  return false;
};

// Close any menu a previous attempt left open (Escape is a page-level key, so CDP reaches it).
const escape = async () => {
  for (const type of ["keyDown", "keyUp"])
    await send("Input.dispatchKeyEvent", {
      type,
      key: "Escape",
      code: "Escape",
      windowsVirtualKeyCode: 27,
    });
};

const launch = async () => {
  await send("Page.bringToFront", {});
  for (let i = 0; i < 3; i++) await escape();
  if (!(await click(mainMenu, 20000))) return "main menu not found";
  if (!(await click(menuItem("Plugins")))) return "Plugins menu not found";
  if (await click(menuItem(PLUGIN), 1000)) return "";
  if (!(await click(menuItem("Development")))) return "Development menu not found";
  if (await click(menuItem(PLUGIN))) return "";
  return `plugin "${PLUGIN}" not in the Plugins menu; import its manifest.json (a warning sign there means the path is stale)`;
};
let error = "";
for (let attempt = 1; attempt <= 3; attempt++) if (!(error = await launch())) break;
if (error) {
  console.error(error + " (after 3 attempts)");
  await escape();
  process.exit(4);
}

const start = Date.now();
while (Date.now() - start < 30000) {
  // require a stable connection: a stale or reloading socket can report connected for a moment
  if ((await pluginConnected()) && (await sleep(1500), await pluginConnected())) {
    console.log("plugin connected after", ((Date.now() - start) / 1000).toFixed(1) + "s");
    ws.close();
    process.exit(0);
  }
  await sleep(500);
}
console.error("plugin did not connect within 30s");
ws.close();
process.exit(1);
