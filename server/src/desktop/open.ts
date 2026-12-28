import { existsSync, readFileSync } from "node:fs";
import { connect, listPages, type Page } from "./cdp.js";
import { bridgeVersion, call, connectedFiles, type ConnectedFile } from "./client.js";
import {
  CDP_PORT,
  debugPortOwner,
  figmaRunning,
  findFigma,
  patchFigma,
  patchState,
  releaseDebugPort,
  shellOpen,
  shortcut,
} from "./figma.js";
import { installPlugin, PLUGIN_NAME, pluginOutdated } from "./plugin.js";
import { setMirrorDomForFile } from "./mirror.js";

export interface OpenOptions {
  /** figma.com link (design or FigJam board), key or part of the title; default: the visible tab. */
  file?: string;
  /** Create a brand-new Design file or FigJam board first, then run the plugin in it. */
  create?: "design" | "board";
  /** Menu name of the plugin to start. */
  plugin?: string;
  /** Restart the bridge plugin although it is connected. */
  restart?: boolean;
  /**
   * Turn on Figma's canvas Mirror DOM ('Adapt content for screen readers') in memory only
   * (`scope: "SESSION"`) on the target file's tab, so canvas layers appear in CDP accessibility trees.
   * Never persists to localStorage or the Figma account; resets on tab reload.
   */
  adaptForScreenReader?: boolean;
}

export type Log = (line: string) => void;

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** Polls until `probe` gives a truthy value; undefined after the timeout. */
async function until<T>(
  probe: () => Promise<T | undefined | false>,
  timeoutMs: number,
  everyMs = 500
): Promise<T | undefined> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await probe();
    if (value) return value;
    if (Date.now() >= deadline) return undefined;
    await sleep(everyMs);
  }
}

export interface Opened {
  /** One line for the reader. */
  summary: string;
  /** The connected file; undefined for another plugin, or while no server can confirm it. */
  file?: ConnectedFile;
  /** URL of the opened or newly created tab when known. */
  url?: string;
}

/**
 * Makes sure Figma runs with the debug port and the wanted plugin runs in the wanted file. Does
 * nothing when the bridge plugin is already connected there. Other files stay connected, except when
 * another plugin starts, because it cannot run beside the bridge.
 */
async function applyAdaptForScreenReader(
  file: ConnectedFile | undefined,
  url: string | undefined,
  enabled: boolean,
  log: Log
): Promise<void> {
  const res = await setMirrorDomForFile(file?.fileKey, url, enabled, listPages);
  if (!res.ok) {
    log(
      `warning: could not set Mirror DOM for screen readers (session-only): ${res.reason ?? "unknown"}`
    );
  } else {
    log(
      `Mirror DOM (Adapt content for screen readers) ${enabled ? "enabled" : "disabled"} for this tab session only`
    );
  }
}

export async function openFigma(
  { file = "", create, plugin = PLUGIN_NAME, restart = false, adaptForScreenReader }: OpenOptions,
  log: Log
): Promise<Opened> {
  if (create && file) {
    throw new Error("open: pass either a file link/title or create ('design'|'board'), not both");
  }
  if (create !== undefined && create !== "design" && create !== "board") {
    throw new Error(`open: create must be "design" or "board", got ${JSON.stringify(create)}`);
  }
  const isBridge = plugin === PLUGIN_NAME;
  const outdated = pluginOutdated();

  if (create) {
    const opened = await openNewFile(create, { plugin, isBridge, outdated }, log);
    if (adaptForScreenReader !== undefined) {
      await applyAdaptForScreenReader(opened.file, opened.url, adaptForScreenReader, log);
    }
    return opened;
  }
  const { key: linkKey, kind } = parseFigmaLink(file);
  if (!linkKey && file.includes("://")) {
    throw new Error(
      "only figma.com/design, figma.com/file or figma.com/board links can be opened; pass part of the title instead"
    );
  }
  const attached = await connectedFiles();
  // The plugin cannot always tell its real file key, so a link only matches by restarting there.
  const wanted = attached.find((f) => f.fileKey === (linkKey ?? file) || f.fileName.includes(file));
  if (isBridge && !restart && !outdated && wanted) {
    if (adaptForScreenReader !== undefined) {
      await applyAdaptForScreenReader(wanted, undefined, adaptForScreenReader, log);
    }
    return { summary: "already connected: " + name(wanted), file: wanted };
  }

  const started = await ensureFigma(log);
  const page = await findPage(linkKey ?? file, linkKey, started, kind === "board");
  if (outdated) {
    installPlugin();
    log("updated the installed plugin to this version");
  }
  // Close only what is in the way, and only now that the target is known to exist.
  await closeBridge(
    isBridge ? attached.filter((f) => shows(page, f)) : attached,
    log,
    isBridge,
    page
  );
  const others = new Set((await connectedFiles()).map((f) => f.fileKey));
  await startPlugin(page, plugin);
  if (!isBridge) return { summary: `started "${plugin}" in ${page.title}` };
  if (!(await bridgeVersion())) {
    return {
      summary: `started the plugin in ${page.title}; it connects once an MCP client runs the server`,
    };
  }
  const arrival = async (): Promise<ConnectedFile | undefined> =>
    (await connectedFiles()).find((f) => !others.has(f.fileKey));
  // A socket that is about to drop can look connected for a moment, so check twice.
  const connected = await until(async () => {
    if (!(await arrival())) return undefined;
    await sleep(1500);
    return arrival();
  }, 30_000);
  if (!connected) {
    throw new Error(`the plugin started in ${page.title} but did not connect within 30s`);
  }
  if (adaptForScreenReader !== undefined) {
    await applyAdaptForScreenReader(connected, page.url, adaptForScreenReader, log);
  }
  return { summary: "connected: " + name(connected), file: connected, url: page.url };
}

/**
 * Strips volatile query params (`t` multiplayer token, `viewport`, `node-id`, `p`, `view`) that Figma
 * rewrites via same-document `history.replaceState` on pan, zoom, selection and panel changes.
 */
export function canonicalTabUrl(raw: string): string {
  try {
    const u = new URL(raw);
    for (const p of ["t", "viewport", "node-id", "p", "view"]) u.searchParams.delete(p);
    u.hash = "";
    u.searchParams.sort();
    const q = u.searchParams.toString();
    return u.origin + u.pathname + (q ? `?${q}` : "");
  } catch {
    return raw.split("#")[0].split("?")[0];
  }
}

/** Picks the settled tab opened by `figma://<kind>/new`: a CDP page URL with a real file key. */
export function findNewPage(
  beforeUrls: ReadonlySet<string>,
  pages: Page[],
  kind: "design" | "board"
): Page | undefined {
  const pattern =
    kind === "design"
      ? /figma\.com\/(design|file)\/[0-9a-zA-Z]{12,}\//
      : /figma\.com\/board\/[0-9a-zA-Z]{12,}\//;
  const beforeCanonical = new Set([...beforeUrls].map(canonicalTabUrl));
  return pages.find(
    ({ url }) =>
      !beforeUrls.has(url) && !beforeCanonical.has(canonicalTabUrl(url)) && pattern.test(url)
  );
}

/** Extracts localFileKey (preserved across /board/new -> /board/<key>/ navigation) if present. */
function localDraftId(url: string): string | undefined {
  return new URLSearchParams(url.split("?")[1] ?? "").get("localFileKey") ?? undefined;
}

/**
 * Creates a new Design file or FigJam board via Figma's official `figma://<kind>/new` deep link,
 * then identifies the new tab by CDP target diff (never by title, since new files are all "Untitled"
 * and unsaved local drafts have no figma.fileKey), runs the plugin and waits for its socket.
 */
async function openNewFile(
  kind: "design" | "board",
  { plugin, isBridge, outdated }: { plugin: string; isBridge: boolean; outdated: boolean },
  log: Log
): Promise<Opened> {
  await ensureFigma(log);
  if (outdated) {
    installPlugin();
    log("updated the installed plugin to this version");
  }
  const beforeUrls = new Set((await listPages()).map((p) => p.url));
  shellOpen(`figma://${kind}/new`);
  log(`asked Figma for a new ${kind === "board" ? "FigJam board" : "Design file"}`);

  // The new tab starts at /board/new?localFileKey=LOCAL_... then navigates to /<kind>/<key>/;
  // its CDP target id can change during that navigation, so track the stable localFileKey.
  const firstUrl = await until(async () => {
    const found = (await listPages()).find(
      ({ url }) => !beforeUrls.has(url) && localDraftId(url) !== undefined
    );
    return found && (await isVisible(found)) ? found : undefined;
  }, 60_000);
  if (!firstUrl) {
    throw new Error(
      `Figma did not open a visible new ${kind} tab within 60s (sign in to Figma desktop and check the window)`
    );
  }
  const draftId = localDraftId(firstUrl.url)!;
  log(`opening new ${kind} tab (local draft ${draftId})`);

  const page = await until(async () => {
    const match = findNewPage(beforeUrls, await listPages(), kind);
    const byDraft = (await listPages()).find((t) => localDraftId(t.url) === draftId);
    const settled =
      byDraft && !byDraft.url.includes(`/${kind === "board" ? "board" : "design"}/new`)
        ? byDraft
        : match;
    return settled && (await isVisible(settled)) ? settled : undefined;
  }, 30_000);
  if (!page) {
    throw new Error(`the new ${kind} tab did not finish loading its URL within 30s`);
  }
  log(`opened ${page.url}`);

  await closeBridge(isBridge ? [] : await connectedFiles(), log, isBridge, page);
  const others = new Set((await connectedFiles()).map((f) => f.fileKey));
  await startPlugin(page, plugin);
  if (!isBridge) {
    return { summary: `started "${plugin}" in new ${kind} tab ${page.title}`, url: page.url };
  }
  if (!(await bridgeVersion())) {
    return {
      summary: `started the plugin in new ${kind} tab; it connects once an MCP client runs the server (url: ${page.url})`,
      url: page.url,
    };
  }
  const connected = await until(async () => {
    const fresh = (await connectedFiles()).filter((f) => !others.has(f.fileKey));
    if (fresh.length === 0) return undefined;
    await sleep(1500);
    const again = (await connectedFiles()).filter((f) => !others.has(f.fileKey));
    return again.length === 1 ? again[0] : fresh.length === 1 ? fresh[0] : undefined;
  }, 30_000);
  if (!connected) {
    throw new Error(`the plugin started in ${page.title} but did not connect within 30s`);
  }
  const saved = !connected.fileKey.startsWith("unsaved-");
  return {
    summary: `connected: ${name(connected)}${saved ? "" : " (unsaved local draft; save with Ctrl+S in Figma to persist)"} [url: ${page.url}]`,
    file: connected,
    url: page.url,
  };
}

const name = ({ fileName, fileKey }: ConnectedFile): string => `${fileName} (${fileKey})`;

/** Parses a Figma URL into its key and kind (design, file or board); empty when it is not a link. */
export function parseFigmaLink(link: string): {
  key?: string;
  kind?: "design" | "file" | "board";
} {
  const match = link.match(/^https:\/\/(?:www\.)?figma\.com\/(design|file|board)\/(\w+)/);
  return match ? { key: match[2], kind: match[1] as "design" | "file" | "board" } : {};
}

/** Whether a tab shows a connected file. Tab titles read "<file name> - Figma", with an en dash. */
export const shows = (page: Pick<Page, "url" | "title">, file: ConnectedFile): boolean =>
  page.url.includes(`/${file.fileKey}/`) || page.title.startsWith(`${file.fileName} \u2013 `);

/** @returns Whether Figma had to be started. */
async function ensureFigma(log: Log): Promise<boolean> {
  const owner = await debugPortOwner();
  if (owner) {
    if (/figma/i.test(owner)) return false;
    throw new Error(`port ${CDP_PORT} belongs to another program (${owner}); close it and retry`);
  }
  if (figmaRunning()) {
    throw new Error(
      "Figma is running without the debug port. Ask the user to quit it, from the tray icon too, then retry"
    );
  }
  const figma = findFigma();
  if (!figma) throw new Error("Figma desktop is not installed; set FIGMA_BIN if it is elsewhere");
  if (!existsSync(shortcut)) {
    throw new Error(
      "Figma is not set up for the bridge; run `figma-mcp-bridge setup --apply` once"
    );
  }
  // A Figma update brings a new, unpatched app folder. The user agreed to the patch in setup.
  if (patchState(readFileSync(figma.asar)) !== "patched") {
    patchFigma(figma);
    log(`patched Figma ${figma.version} after its update`);
  }
  if (releaseDebugPort()) log("ended a leftover figma_agent.exe that held the debug port");
  shellOpen(shortcut);
  log(`started Figma ${figma.version}`);
  if (!(await until(debugPortOwner, 90_000))) {
    throw new Error(
      `Figma did not open port ${CDP_PORT} within 90s; see "When it fails" in https://github.com/maoyeedy/figma-mcp-bridge/blob/main/docs/figma-desktop.md`
    );
  }
  return true;
}

/**
 * Figma has no outside API to close a plugin, so each one closes itself. The delay lets the
 * run_script reply leave before the socket goes down. Throws when closing fails or files stay open.
 */
async function closeBridge(
  files: ConnectedFile[],
  log: Log,
  mustClose: boolean,
  page: Pick<Page, "url" | "title">
): Promise<void> {
  const failures: string[] = [];
  let disabled = false;
  for (const { fileKey, fileName } of files) {
    const code = "setTimeout(() => figma.closePlugin(), 300); return 'closing';";
    try {
      await call({ tool: "run_script", params: { code }, fileKey }, 5000);
      log(`closed the plugin in ${fileName}`);
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      if (/run_script is (?:disabled|not enabled)/i.test(detail)) disabled = true;
      failures.push(`${fileName} (${fileKey}): ${detail}`);
      log(`could not close the plugin in ${fileName}: ${detail}`);
    }
  }
  if (failures.length > 0 && (mustClose || disabled)) {
    const reason = disabled
      ? "run_script is disabled on the bridge server that owns port 1994: it was started without FIGMA_BRIDGE_ENABLE_RUN_SCRIPT=1. Set FIGMA_BRIDGE_ENABLE_RUN_SCRIPT=1 in every MCP client's config and restart those clients, or run `figma-mcp-bridge status` to inspect the running server."
      : "the bridge plugin could not close itself via run_script.";
    throw new Error(
      `could not close the old plugin before restarting it, so it was left running: ${reason}\n` +
        failures.join("\n")
    );
  }
  if (files.length > 0) {
    // Another file's bridge instance may stay connected, so only the files in `files` must go.
    const stillAttached = async (): Promise<ConnectedFile[]> =>
      (await connectedFiles()).filter((f) =>
        mustClose ? shows(page, f) : files.some((wanted) => wanted.fileKey === f.fileKey)
      );
    await until(async () => ((await stillAttached()).length === 0 ? true : undefined), 10_000, 250);
    const left = await stillAttached();
    if (left.length > 0) {
      throw new Error(
        `the old plugin did not close within 10s; still connected: ${left.map(name).join(", ")}`
      );
    }
  }
}

async function isVisible(page: Page): Promise<boolean> {
  const session = await connect(page);
  try {
    return (await session.evaluate("document.visibilityState")) === "visible";
  } finally {
    session.close();
  }
}

/** Finds the wanted design or FigJam tab and brings it forward: background tabs lack Plugins. */
async function findPage(
  match: string,
  linkKey: string | undefined,
  started: boolean,
  boardLink = false
): Promise<Page> {
  // A restored tab keeps a /file/ link and an empty title until it is first shown.
  // If the caller passed a full figma.com URL with query params, match by file key/path rather than
  // exact query string, because `t`, `viewport` and `node-id` change constantly via replaceState.
  const matchKey = linkKey ?? (match.includes("?") ? parseFigmaLink(match).key : undefined);
  const candidates = async (): Promise<Page[]> =>
    (await listPages()).filter(
      ({ url, title }) =>
        /figma\.com\/(design|file|board)\//.test(url) &&
        (matchKey
          ? new RegExp(`/(${boardLink ? "board" : "design|file"})/${matchKey}([/?]|$)`).test(url)
          : url.includes(match) || title.includes(match))
    );
  // After a start the last active tab comes back by itself, so do not switch away from it early.
  const showAfter = Date.now() + (linkKey || !started ? 0 : 10_000);
  let shown = false;
  const page = await until(
    async () => {
      const pages = await candidates();
      for (const candidate of pages) {
        if (
          (candidate.url.includes("/design/") || candidate.url.includes("/board/")) &&
          (await isVisible(candidate))
        )
          return candidate;
      }
      const found = pages[0]?.url.match(/\/(design|file|board)\/(\w+)/);
      const key = linkKey ?? found?.[2];
      const kind = boardLink || found?.[1] === "board" ? "board" : "design";
      if (key && !shown && Date.now() >= showAfter) {
        shown = true;
        shellOpen(`figma://${kind}/${key}`);
      }
      return undefined;
    },
    started ? 60_000 : 20_000
  );
  if (page) return page;
  throw new Error(
    `no design file or FigJam board${match && ` matching "${match}"`} is open in Figma; pass its figma.com link`
  );
}

/**
 * Clicks Main menu > Plugins (> Development) > plugin over the debug port. There is no launch API,
 * injected OS keys are ignored, and Quick Actions would send an unmatched name to Figma's AI.
 */
export async function startPlugin(page: Page, plugin: string): Promise<void> {
  const session = await connect(page);
  // Figma's FPL submenus ignore .click(); CDP mouse hover / ArrowRight opens them and a CDP mouse
  // click activates leaf items. innerText includes icon glyphs (warning signs, chevrons), so
  // labels are compared after stripping non-alphanumeric prefixes.
  const findRect = (name: string): string => `(() => {
    const clean = (s) => s.replace(/^[^\\p{L}\\p{N}]+/u, '').split('\\n')[0].trim();
    const e = [...document.querySelectorAll('[role^=menuitem]')].find((el) => {
      const r = el.getClientRects();
      return r.length && r[0].width > 0 && clean(el.innerText) === ${JSON.stringify(name)};
    });
    if (!e) return null;
    const r = e.getBoundingClientRect();
    return { x: r.x + Math.min(r.width / 2, 40), y: r.y + r.height / 2, popup: e.getAttribute('aria-haspopup') === 'menu' };
  })()`;

  const rectOf = async (name: string, timeoutMs: number) =>
    until(
      async () => {
        const r = (await session.evaluate(findRect(name))) as {
          x: number;
          y: number;
          popup: boolean;
        } | null;
        return r || undefined;
      },
      timeoutMs,
      100
    );

  const point = async (r: { x: number; y: number }, kind: "hover" | "click"): Promise<void> => {
    await session.send("Input.dispatchMouseEvent", {
      type: "mouseMoved",
      x: r.x,
      y: r.y,
      button: "none",
    });
    if (kind === "click") {
      await session.send("Input.dispatchMouseEvent", {
        type: "mousePressed",
        x: r.x,
        y: r.y,
        button: "left",
        buttons: 1,
        clickCount: 1,
      });
      await session.send("Input.dispatchMouseEvent", {
        type: "mouseReleased",
        x: r.x,
        y: r.y,
        button: "left",
        buttons: 0,
        clickCount: 1,
      });
    }
  };

  const openSubmenu = async (name: string, timeoutMs: number): Promise<boolean> => {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const r = await rectOf(name, 1000);
      if (r) {
        await point(r, "hover");
        await sleep(250);
        // Return whether a later item is now visible or submenu opened via hover
        if (!r.popup) return true;
        const expanded = await session.evaluate(
          `!!document.querySelector('[id$="-trigger"][aria-expanded="true"]')`
        );
        if (expanded) return true;
        await point(r, "click");
        await sleep(250);
        const stillOpen = await rectOf(name, 200);
        if (stillOpen) return true;
      }
      await sleep(150);
    }
    return false;
  };

  const clickLeaf = async (name: string, timeoutMs: number): Promise<boolean> => {
    const r = await rectOf(name, timeoutMs);
    if (!r) return false;
    await point(r, "click");
    return true;
  };

  const closeMenus = async (): Promise<void> => {
    const key = { key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 };
    for (let i = 0; i < 3; i++) {
      for (const type of ["keyDown", "keyUp"]) {
        await session.send("Input.dispatchKeyEvent", { type, ...key });
      }
    }
    await sleep(100);
  };

  const attempt = async (): Promise<string> => {
    await session.send("Page.bringToFront");
    await closeMenus();
    const mainMenu = await rectOfMainMenu();
    if (!mainMenu) return "Figma's main menu was not found";
    await point(mainMenu, "click");
    await sleep(200);
    if (!(await openSubmenu("Plugins", 3000))) {
      return "the Plugins menu was not found (view-only files have no Plugins menu; open a file you can edit)";
    }
    if (await clickLeaf(plugin, 800)) return "";
    if (!(await openSubmenu("Development", 3000))) return "the Development menu was not found";
    if (await clickLeaf(plugin, 3000)) return "";
    return `"${plugin}" is not in the Plugins menu; run \`figma-mcp-bridge setup\` to check the bridge plugin`;
  };

  const rectOfMainMenu = async (): Promise<{ x: number; y: number } | undefined> =>
    until(
      async () => {
        const r = (await session.evaluate(
          `(() => { const b = document.querySelector('button[aria-label="Main menu"]'); if (!b) return null; const r = b.getBoundingClientRect(); return { x: r.x + r.width/2, y: r.y + r.height/2 }; })()`
        )) as { x: number; y: number } | null;
        return r || undefined;
      },
      20_000,
      200
    );

  try {
    let problem = "";
    for (let i = 0; i < 3; i++) if (!(problem = await attempt())) return;
    await closeMenus();
    throw new Error(problem);
  } finally {
    session.close();
  }
}
