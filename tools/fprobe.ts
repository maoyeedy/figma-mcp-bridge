#!/usr/bin/env bun
/**
 * Unified live Figma probe CLI (Windows + Figma Desktop).
 * Run directly: `bun tools/fprobe.ts <subcommand> ...` -- never through a just `*args` wrapper.
 * Stdout is JSON only; progress/warnings go to stderr. Every CDP/WebSocket session is closed in `finally`.
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { activateTab, connectTab, listTargets, summarizeTab } from "./fprobe/cdp.ts";
import { clickElement, dumpAxTree, hoverElement, sendKey, treeSnapshot } from "./fprobe/dom.ts";
import { runMenuPath } from "./fprobe/menu.ts";
import {
  cleanSession,
  defaultSessionDeps,
  extractTrackedFromResult,
  readLedger,
  removeLedger,
  startSession,
  trackArtifacts,
} from "./fprobe/session.ts";
import type { SessionLedger } from "./fprobe/types.ts";
import { captureOsWindow } from "./fprobe/winshot.ts";

export const FPROBE_USAGE = `usage: bun tools/fprobe.ts <command> [options]

CDP & window inspection:
  tabs [--json]                         list CDP page targets with visibilityState, devicePixelRatio, isFigmaDoc
  shell-tabs                            Figma native tab strip via shell.html __figmaShell (tabId, path, activeWindow)
  activate --tab <ref>                  bring target forward and wait until visibilityState === "visible"
  eval --tab <ref> --file script.js [--no-await] [--timeout 10000]
                                        evaluate file contents verbatim via Runtime.evaluate (use an async IIFE
                                        for multi-statement scripts; promises awaited unless --no-await)
  ax --tab <ref> [--filter regex] [--depth N] [--bounds]
                                        accessibility tree via CDP Accessibility.getFullAXTree
  tree --tab <ref> [--selector css] [--text substring] [--depth N] [--all-targets]
                                        interactive DOM tree (with --all-targets also walks shell.html)
  shot --target <tab-ref|window> --out .shots/name.png [--activate] [--crop x,y,w,h]
                                        CDP viewport PNG (--target tab ref) or real OS window PNG (--target window)
  click --tab <ref> [--selector css | --ax-name "Plugins"] [--key Escape]
                                        visibility-guarded CDP click; hidden tabs refuse with a next: hint
  hover --tab <ref> [--selector css | --ax-name "Plugins"]
  key --tab <ref> --key Escape
  menu --tab <ref> --path "Main menu" --path "Plugins" --path "Development" --path "Figma MCP Bridge"
                                        [--activate] [--dry-run] [--snap-dir .shots]

Bridge calls & session ledger:
  call <tool> [json] [-f fileKey] [-n id1,id2] [--strict] [--session <name>]
                                        bridge tool call on 127.0.0.1:1994; unknown param warnings on stderr
  session start <name>                  snapshot baseline (targets, files, port 1994 pid) into .shots/sessions/<name>.json
  track --session <name> [--file-key k]... [--url u]... [--tab-id id]... [--node-id id]... [--server-pid p]...
  session clean <name> [--apply]        dry-run by default; --apply soft-trashes recorded file keys (trashed: true,
                                        never unsaved-/baseline keys), closes recorded tabs via Target.closeTarget
                                        (verified gone) and closes plugins in recorded files only
  session list                          list saved session ledgers
  watch --session <name> [--interval ms]   poll connected bridge files and record newly appeared fileKeys

Tab <ref> is a targetId, URL/title substring, or "active".
Set FIGMA_CDP_PORT to override 9222.`;

function out(value: unknown): void {
  process.stdout.write(JSON.stringify(value, null, 2) + "\n");
}

function progress(line: string): void {
  process.stderr.write(line + "\n");
}

function fail(message: string): never {
  throw new Error(message);
}

interface ParsedFlags {
  positionals: string[];
  values: Record<string, string | boolean | string[]>;
}

/** Tiny strict flag parser that never re-orders or drops JSON positionals (unlike util.parseArgs strict unknowns). */
export function parseFprobeArgs(
  args: string[],
  spec: Record<string, "string" | "boolean" | "string">
): ParsedFlags {
  const positionals: string[] = [];
  const values: Record<string, string | boolean | string[]> = {};
  for (let i = 0; i < args.length; i++) {
    const token = args[i];
    if (!token.startsWith("--")) {
      positionals.push(token);
      continue;
    }
    const eq = token.indexOf("=");
    const key = (eq >= 0 ? token.slice(2, eq) : token.slice(2)).replace(
      /-([a-z])/g,
      (_, c: string) => c.toUpperCase()
    );
    const kind = spec[key];
    if (!kind) fail(`unknown option "--${key}"`);
    if (kind === "boolean") {
      const v = eq >= 0 ? token.slice(eq + 1) !== "false" : true;
      values[key] = v;
      continue;
    }
    const val = eq >= 0 ? token.slice(eq + 1) : args[++i];
    if (val === undefined || val.startsWith("--")) fail(`option "--${key}" needs a value`);
    if (
      key === "path" ||
      key === "fileKey" ||
      key === "url" ||
      key === "tabId" ||
      key === "nodeId" ||
      key === "serverPid"
    ) {
      const arr = (values[key] as string[] | undefined) ?? [];
      arr.push(val);
      values[key] = arr;
    } else {
      values[key] = val;
    }
  }
  return { positionals, values };
}

function str(v: unknown, fallback?: string): string | undefined {
  return typeof v === "string" ? v : fallback;
}

function num(v: unknown, fallback: number): number {
  return typeof v === "string" && v !== "" && !Number.isNaN(Number(v)) ? Number(v) : fallback;
}

function requireString(v: unknown, name: string): string {
  const s = str(v);
  if (!s) fail(`--${name} is required`);
  return s;
}

async function withTab<T>(
  ref: string,
  fn: (session: Awaited<ReturnType<typeof connectTab>>["session"]) => Promise<T>
): Promise<T> {
  const { session } = await connectTab(ref);
  try {
    return await fn(session);
  } finally {
    session.close();
  }
}

async function listShellTabs(): Promise<unknown> {
  const targets = (await listTargets()).filter((t) => t.url.includes("shell.html"));
  const shell = targets[0];
  if (!shell)
    return { available: false, error: "shell.html CDP target not found", tabsByWindowId: {} };
  return withTab(shell.id, async (session) => {
    const res = await session.evaluate(
      `(() => { const s = window.__figmaShell; if (!s) return { available: false, error: "__figmaShell missing" }; try { const t = s.getOpenTabsByWindow(); return { available: true, ...JSON.parse(JSON.stringify(t)) }; } catch (e) { return { available: false, error: String(e) }; } })()`
    );
    return res;
  });
}

interface ShellTabEntry {
  tabId: string;
  path?: string;
}

async function closeFigmaTabsViaShell(
  targetIds: string[],
  urls: string[],
  onlyPaths?: string[]
): Promise<{
  closedTabIds: string[];
  failed: Array<{ targetId: string; error: string }>;
}> {
  const closedTabIds: string[] = [];
  const failed: Array<{ targetId: string; error: string }> = [];
  if (targetIds.length === 0 && urls.length === 0 && (!onlyPaths || onlyPaths.length === 0)) {
    return { closedTabIds, failed };
  }
  try {
    const shellRes = (await listShellTabs()) as {
      available?: boolean;
      activeWindow?: number;
      tabsByWindowId?: Record<string, ShellTabEntry[]>;
    };
    if (!shellRes.available) return { closedTabIds, failed };
    const targets = await listTargets();
    const candidateUrls = new Set<string>(urls);
    for (const id of targetIds) {
      const t = targets.find((x) => x.id === id);
      if (t) candidateUrls.add(t.url);
    }
    const pathKeys = (onlyPaths ?? []).filter(Boolean);
    const entries = Object.values(shellRes.tabsByWindowId ?? {}).flat();
    const matching = entries.filter((entry) => {
      const p = entry.path ?? "";
      if (pathKeys.some((k) => p.endsWith("/" + k) || p.includes("/" + k + "/") || p.includes(k))) {
        return true;
      }
      if (candidateUrls.has(p)) return true;
      // Match /design/<key> or /board/<key> path segment when query strings differ.
      const cleanPath = (entry.path ?? "").split("?")[0];
      for (const u of candidateUrls) {
        if (u && u.split("?")[0] === cleanPath) return true;
      }
      return false;
    });
    if (matching.length === 0) return { closedTabIds, failed };
    await withTab("shell.html", async (session) => {
      for (const entry of matching) {
        if (onlyPaths && !onlyPaths.some((p) => (entry.path ?? "").includes(p))) continue;
        try {
          await session.evaluate(
            `(() => { try { window.__figmaShell.closeTab(${JSON.stringify(entry.tabId)}, null, "options-menu"); return true; } catch (e) { throw new Error(String(e)); } })()`
          );
          closedTabIds.push(entry.tabId);
          await new Promise((r) => setTimeout(r, 150));
        } catch (e) {
          failed.push({ targetId: entry.tabId, error: e instanceof Error ? e.message : String(e) });
        }
      }
    });
  } catch (e) {
    progress(
      "warn: shell closeTab fallback failed: " + (e instanceof Error ? e.message : String(e))
    );
  }
  return { closedTabIds, failed };
}

async function bridgeRpc(
  body: Record<string, unknown>,
  timeoutMs = 200_000
): Promise<{
  status: number;
  json: { data?: unknown; error?: string; warnings?: string[] };
}> {
  const res = await fetch(`http://127.0.0.1:${process.env.FIGMA_BRIDGE_PORT ?? 1994}/rpc`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const json = (await res.json()) as { data?: unknown; error?: string; warnings?: string[] };
  return { status: res.status, json };
}

/** Poll connected bridge files and record keys that are new since the baseline or last poll. */
async function watchOnce(name: string): Promise<string[]> {
  const ledger = readLedger(name);
  const known = new Set([...ledger.baseline.fileKeys, ...ledger.tracked.fileKeys]);
  const files = await defaultSessionDeps().listConnectedFiles();
  const fresh = files.map((f) => f.fileKey).filter((k) => !known.has(k));
  if (fresh.length > 0) trackArtifacts(name, { fileKeys: fresh });
  return fresh;
}

async function runShot(values: Record<string, unknown>): Promise<unknown> {
  const target = requireString(values.target, "target");
  const outPath = requireString(values.out, "out");
  mkdirSync(path.dirname(path.resolve(outPath)), { recursive: true });
  if (target === "window") {
    return captureOsWindow({ out: outPath, activate: Boolean(values.activate) });
  }
  return withTab(target, async (session) => {
    if (values.activate) {
      await session.send("Page.bringToFront");
      await new Promise((r) => setTimeout(r, 250));
    }
    await session.send("Page.enable").catch(() => undefined);
    const params: Record<string, unknown> = { format: "png", captureBeyondViewport: false };
    if (typeof values.crop === "string") {
      const parts = values.crop.split(",").map(Number);
      if (parts.length !== 4 || parts.some((n) => !Number.isFinite(n))) {
        fail("--crop must be x,y,w,h in CSS px");
      }
      const [x, y, width, height] = parts;
      params.clip = { x, y, width, height, scale: 1 };
    }
    const reply = (await session.send("Page.captureScreenshot", params, 20_000)) as {
      data?: string;
    };
    if (!reply?.data) fail("Page.captureScreenshot returned no data");
    const abs = path.resolve(outPath);
    writeFileSync(abs, Buffer.from(reply.data, "base64"));
    const dpr = (await session.evaluate("window.devicePixelRatio").catch(() => null)) as
      number | null;
    return { path: abs, mode: "tab", devicePixelRatio: dpr };
  });
}

async function runEval(values: Record<string, unknown>): Promise<unknown> {
  const ref = requireString(values.tab, "tab");
  const file = requireString(values.file, "file");
  if (!existsSync(file)) fail(`eval --file not found: ${file}`);
  const code = readFileSync(file, "utf8");
  const timeoutMs = num(values.timeout, 10_000);
  const awaitPromise = values.await !== false;
  return withTab(ref, async (session) => {
    return session.evaluate(code, { awaitPromise, timeoutMs });
  });
}

async function runTree(values: Record<string, unknown>): Promise<unknown> {
  const ref = requireString(values.tab, "tab");
  const opts = {
    ...(str(values.selector) ? { selector: str(values.selector)! } : {}),
    ...(str(values.text) ? { text: str(values.text)! } : {}),
    ...(values.depth !== undefined ? { depth: num(values.depth, 8) } : {}),
  };
  const main = await withTab(ref, (session) => treeSnapshot(session, opts));
  if (!values.allTargets) return main;
  const shellTargets = (await listTargets()).filter((t) => t.url.includes("shell.html"));
  const extra: Array<{
    target: string;
    title?: string;
    url?: string;
    nodes?: unknown;
    error?: string;
  }> = [];
  for (const shell of shellTargets) {
    try {
      const nodes = await withTab(shell.id, (s) => treeSnapshot(s, opts));
      extra.push({ target: shell.id, title: shell.title, url: shell.url, nodes });
    } catch (e) {
      extra.push({ target: shell.id, error: e instanceof Error ? e.message : String(e) });
    }
  }
  return { tab: ref, nodes: main, otherTargets: extra };
}

async function runSession(pos: string[], values: Record<string, unknown>): Promise<unknown> {
  const sub = pos[0];
  if (sub === "start") {
    const name = pos[1] ?? fail("session start <name> requires a name");
    const ledger = await startSession(name);
    progress(
      `session "${name}" baseline recorded: ${ledger.baseline.targetIds.length} targets, ${ledger.baseline.fileKeys.length} bridge file keys`
    );
    return ledger;
  }
  if (sub === "clean") {
    const name = pos[1] ?? fail("session clean <name> requires a name");
    const summary = await cleanSession(name, Boolean(values.apply));
    if (values.apply) {
      // Prefer Figma's native shell closeTab for recorded tabs (handles Figma's tab strip state),
      // never touching baseline targetIds/urls.
      const ledger = readLedger(name);
      const trackedOnlyTargets = summary.plan.targetIds.filter(
        (id) => !ledger.baseline.targetIds.includes(id)
      );
      const closedNative = await closeFigmaTabsViaShell(
        trackedOnlyTargets,
        summary.plan.urls,
        summary.plan.fileKeys
      );
      if (closedNative.closedTabIds.length > 0) {
        progress(
          `closed ${closedNative.closedTabIds.length} native Figma tab(s) via __figmaShell.closeTab`
        );
        // Re-verify target IDs recorded for this session are gone now.
        const remainingTargets = await defaultSessionDeps().verifyTargetsGone(trackedOnlyTargets);
        summary.tabsClosed = trackedOnlyTargets.length - remainingTargets.remaining.length;
        summary.tabsRemaining = remainingTargets.remaining;
        summary.summary =
          summary.summary.split("; verified ")[0] +
          `; verified ${summary.tabsClosed}/${trackedOnlyTargets.length} recorded tab(s) closed (native shell closeTab)` +
          (summary.tabsRemaining.length ? ` (${summary.tabsRemaining.length} remaining)` : "") +
          `; closed ${summary.pluginsClosed?.length ?? 0} plugin(s); baselineUnchanged=${String(summary.baselineUnchanged)}.`;
      }
    }
    if (values.remove === true) removeLedger(name);
    return summary;
  }
  if (sub === "list") {
    const dir = path.join(process.cwd(), ".shots", "sessions");
    if (!existsSync(dir)) return [];
    return readdirSync(dir)
      .filter((f) => f.endsWith(".json"))
      .map((f) => {
        const l = JSON.parse(readFileSync(path.join(dir, f), "utf8")) as SessionLedger;
        return {
          name: l.name,
          createdAt: l.createdAt,
          trackedFileKeys: l.tracked.fileKeys,
          trackedTargetIds: l.tracked.targetIds.length,
          trackedUrls: l.tracked.urls.length,
        };
      });
  }
  fail(`unknown session subcommand "${sub ?? ""}" (expected start | clean | list)`);
}

export async function runFprobe(argv: string[]): Promise<number> {
  const [command, ...rest] = argv;
  if (!command || command === "help" || command === "--help" || command === "-h") {
    process.stdout.write(FPROBE_USAGE + "\n");
    return command ? 0 : 2;
  }

  switch (command) {
    case "tabs": {
      const { values } = parseFprobeArgs(rest, { json: "boolean" });
      const targets = await listTargets();
      const pages = targets.filter((t) => t.type === "page");
      const summaries = await Promise.all(pages.map((t) => summarizeTab(t)));
      if (values.json !== false) out(summaries);
      return 0;
    }
    case "shell-tabs": {
      out(await listShellTabs());
      return 0;
    }
    case "activate": {
      const { values } = parseFprobeArgs(rest, { tab: "string" });
      out(await activateTab(requireString(values.tab, "tab")));
      return 0;
    }
    case "eval": {
      const { values } = parseFprobeArgs(rest, {
        tab: "string",
        file: "string",
        await: "boolean",
        timeout: "string",
      });
      out(await runEval(values));
      return 0;
    }
    case "ax": {
      const { values } = parseFprobeArgs(rest, {
        tab: "string",
        filter: "string",
        depth: "string",
        bounds: "boolean",
      });
      const filterStr = str(values.filter);
      out(
        await withTab(requireString(values.tab, "tab"), (s) =>
          dumpAxTree(s, {
            ...(filterStr ? { filter: filterStr } : {}),
            ...(values.depth !== undefined ? { depth: num(values.depth, 100) } : {}),
            ...(values.bounds ? { withBounds: true } : {}),
          })
        )
      );
      return 0;
    }
    case "tree": {
      const { values } = parseFprobeArgs(rest, {
        tab: "string",
        selector: "string",
        text: "string",
        depth: "string",
        allTargets: "boolean",
      });
      out(await runTree(values));
      return 0;
    }
    case "shot": {
      const { values } = parseFprobeArgs(rest, {
        target: "string",
        out: "string",
        activate: "boolean",
        crop: "string",
      });
      out(await runShot(values));
      return 0;
    }
    case "click":
    case "hover": {
      const { values } = parseFprobeArgs(rest, {
        tab: "string",
        selector: "string",
        axName: "string",
        key: "string",
      });
      const target = {
        ...(str(values.selector) ? { selector: str(values.selector)! } : {}),
        ...(str(values.axName) ? { axName: str(values.axName)! } : {}),
      };
      if (!target.selector && !target.axName) fail(`--selector or --ax-name is required`);
      const result = await withTab(requireString(values.tab, "tab"), (s) =>
        command === "click"
          ? clickElement(s, { ...target, ...(str(values.key) ? { key: str(values.key)! } : {}) })
          : hoverElement(s, target)
      );
      out(result);
      return 0;
    }
    case "key": {
      const { values } = parseFprobeArgs(rest, { tab: "string", key: "string" });
      out(
        await withTab(requireString(values.tab, "tab"), (s) =>
          sendKey(s, requireString(values.key, "key"))
        )
      );
      return 0;
    }
    case "menu": {
      const { values } = parseFprobeArgs(rest, {
        tab: "string",
        path: "string",
        activate: "boolean",
        dryRun: "boolean",
        snapDir: "string",
      });
      const paths = (values.path as string[] | undefined) ?? [];
      if (paths.length === 0) fail('pass at least one --path "<label>"');
      const ref = requireString(values.tab, "tab");
      if (values.activate) await activateTab(ref);
      const { session, target } = await connectTab(ref);
      try {
        await session.evaluate("document.visibilityState").then((v) => {
          if (v !== "visible") {
            fail(
              `tab is hidden (visibilityState=${v}). next: run 'bun tools/fprobe.ts activate --tab ${ref}' or pass --activate`
            );
          }
        });
        const result = await runMenuPath({
          tabSession: session,
          path: paths,
          dryRun: Boolean(values.dryRun),
          onFailureSnapshot: async (reason) => {
            const dir = str(values.snapDir, ".shots")!;
            mkdirSync(dir, { recursive: true });
            const pngPath = path.resolve(dir, "menu-fail.png");
            const jsonPath = path.resolve(dir, "menu-fail.json");
            try {
              await session.send("Page.captureScreenshot", { format: "png" }).then((r) => {
                writeFileSync(pngPath, Buffer.from((r as { data: string }).data, "base64"));
              });
            } catch {
              // best-effort
            }
            writeFileSync(jsonPath, JSON.stringify({ reason, steps: paths }, null, 2));
            await captureOsWindow({ out: path.resolve(dir, "menu-fail-window.png") }).catch(
              () => undefined
            );
          },
        });
        out({ targetId: target.id, ...result });
      } catch (e) {
        progress("menu failed; failure artifacts (if written) are in .shots/menu-fail.*");
        throw e;
      } finally {
        session.close();
      }
      return 0;
    }
    case "call": {
      const { positionals, values } = parseFprobeArgs(rest, {
        fileKey: "string",
        nodeIds: "string",
        n: "string",
        f: "string",
        session: "string",
        strict: "boolean",
      });
      const tool = positionals[0] ?? fail("call <tool> [json]");
      const params = positionals[1] ? JSON.parse(positionals[1]) : {};
      if (!params || typeof params !== "object" || Array.isArray(params)) {
        fail("call params must be a JSON object");
      }
      const nodeIdsStr = str(values.nodeIds ?? values.n);
      const nodeIds = nodeIdsStr ? nodeIdsStr.split(",") : undefined;
      const fileKey = str(values.fileKey ?? values.f);
      const sessionName = str(values.session);
      if (sessionName) readLedger(sessionName); // fail early before side effects if session missing
      const { status, json } = await bridgeRpc({
        tool,
        params,
        ...(nodeIds ? { nodeIds } : {}),
        ...(fileKey ? { fileKey } : {}),
        ...(values.strict ? { strict: true } : {}),
      });
      for (const w of json.warnings ?? []) progress("warning: " + w);
      const dataWarnings = (json.data as { warnings?: unknown } | undefined)?.warnings;
      if (Array.isArray(dataWarnings)) {
        for (const w of dataWarnings) progress("warning: run_script preflight: " + String(w));
      }
      if (sessionName) {
        const extracted = extractTrackedFromResult(tool, json.data ?? json);
        const artifacts: Parameters<typeof trackArtifacts>[1] = { ...extracted };
        if (fileKey) {
          artifacts.fileKeys = [...new Set([...(artifacts.fileKeys ?? []), fileKey])];
        }
        if (tool === "create_page" && extracted.pages === undefined) {
          const d = json.data as { pageId?: string } | undefined;
          if (d?.pageId) artifacts.pages = [d.pageId];
        }
        // Also record any non-baseline tabs that appeared since baseline so URL-derived keys
        // and targetIds are tracked even for tools whose result omits file/url info.
        const ledgerNow = readLedger(sessionName);
        const baselineT = new Set(ledgerNow.baseline.targetIds);
        const currentTargets = await listTargets();
        artifacts.targetIds = [
          ...new Set([
            ...(artifacts.targetIds ?? []),
            ...currentTargets
              .filter((t) => t.type === "page" && !baselineT.has(t.id))
              .map((t) => t.id),
          ]),
        ];
        artifacts.urls = [
          ...new Set([
            ...(artifacts.urls ?? []),
            ...currentTargets
              .filter((t) => !baselineT.has(t.id) && t.url.startsWith("https://www.figma.com/"))
              .map((t) => t.url),
          ]),
        ];
        trackArtifacts(sessionName, artifacts);
      }
      if (json.error || status >= 400) {
        out({ ok: false, status, error: json.error ?? `HTTP ${status}` });
        return 1;
      }
      out(json.data);
      return 0;
    }
    case "track": {
      const { values } = parseFprobeArgs(rest, {
        session: "string",
        fileKey: "string",
        url: "string",
        tabId: "string",
        nodeId: "string",
        serverPid: "string",
      });
      const name = requireString(values.session, "session");
      const ledger = trackArtifacts(name, {
        fileKeys: values.fileKey as string[] | undefined,
        urls: values.url as string[] | undefined,
        targetIds: values.tabId as string[] | undefined,
        nodeIds: values.nodeId as string[] | undefined,
        bridgeServerPids: ((values.serverPid as string[] | undefined) ?? []).map(Number),
      });
      out(ledger.tracked);
      return 0;
    }
    case "session": {
      const { positionals, values } = parseFprobeArgs(rest, {
        apply: "boolean",
        remove: "boolean",
      });
      out(await runSession(positionals, values));
      return 0;
    }
    case "watch": {
      const { values } = parseFprobeArgs(rest, {
        session: "string",
        interval: "string",
        once: "boolean",
      });
      const name = requireString(values.session, "session");
      readLedger(name);
      if (values.once) {
        out({ trackedNew: await watchOnce(name) });
        return 0;
      }
      const intervalMs = num(values.interval, 3000);
      progress(
        `watching bridge fileKeys for session "${name}" every ${intervalMs}ms (Ctrl+C to stop)`
      );
      for (;;) {
        await new Promise((r) => setTimeout(r, intervalMs));
        const fresh = await watchOnce(name);
        if (fresh.length > 0) progress("tracked new fileKeys: " + fresh.join(", "));
      }
    }
    default:
      fail(`unknown command "${command}"\n\n${FPROBE_USAGE}`);
  }
}

const isMain = (() => {
  const arg1 = process.argv[1];
  if (!arg1) return false;
  const norm = (p: string) => path.resolve(p).replace(/\//g, "\\").toLowerCase();
  return norm(arg1) === norm(import.meta.path);
})();

if (isMain) {
  const timer = setTimeout(() => {
    process.stderr.write("error: fprobe global hard timeout (120s) exceeded\n");
    process.exit(1);
  }, 120_000);
  timer.unref?.();
  runFprobe(process.argv.slice(2))
    .then((code) => {
      process.exit(code);
    })
    .catch((err: unknown) => {
      process.stderr.write("error: " + (err instanceof Error ? err.message : String(err)) + "\n");
      process.exit(1);
    });
}
