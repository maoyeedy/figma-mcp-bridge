/**
 * Post-action delta observation for Figma Desktop CDP targets (--observe).
 * Inspired by agent-browser's `--observe`: capture a baseline AX (or scoped DOM) snapshot,
 * run the action, wait briefly for DOM quiet and in-flight XHR/Fetch/Document requests,
 * then report a bounded multi-hunk line diff plus 4xx/5xx failures and uncaught page errors.
 *
 * Unlike agent-browser:
 * - refs and AX nodeIds are omitted from lines so Figma's nodeId recycling never fakes churn;
 * - volatile query params never force a "full" reset (baseline is per-invocation);
 * - settle is driven by AX/DOM snapshot convergence (Figma syncs over WebSockets, not XHR).
 */
import { connectTab } from "./cdp.ts";
import { dumpAxTree, treeSnapshot } from "./dom.ts";
import type { CdpSession } from "./types.ts";

const SEMANTIC_ROLES = new Set([
  "RootWebArea",
  "heading",
  "region",
  "dialog",
  "alertdialog",
  "menu",
  "menubar",
  "menuitem",
  "menuitemradio",
  "menuitemcheckbox",
  "tab",
  "tabpanel",
  "toolbar",
  "button",
  "link",
  "textbox",
  "searchbox",
  "combobox",
  "checkbox",
  "radio",
  "switch",
  "slider",
  "spinbutton",
  "listbox",
  "option",
  "gridcell",
  "row",
  "treeitem",
  "alert",
  "status",
  "tooltip",
  "log",
]);

const TRACKED_RESOURCE_TYPES = new Set(["XHR", "Fetch", "Document", "Script"]);

const MAX_HUNKS = 8;
const MAX_DIFF_LINES = 80;
const MAX_FIELD_CHARS = 120;
const MAX_ERRORS = 5;
const MAX_TRACKED_REQUESTS = 200;

export interface DiffHunk {
  /** Zero-based line index in the baseline lines array. */
  startLine: number;
  /** Number of baseline lines replaced starting at startLine. */
  deleteCount: number;
  /** Replacement lines (1 line of surrounding context is included on each side). */
  lines: string[];
}

export interface ObservationResult {
  status: "unchanged" | "delta";
  source: "ax" | "dom" | "canvas";
  waitedMs: number;
  settled: boolean;
  lineCount: number;
  summary: { added: number; removed: number };
  hunks?: DiffHunk[];
  truncated?: boolean;
  /** Present when `alsoShell` is set: status and tab-line changes on shell.html's tab strip. */
  shell?: { status: "unchanged" | "delta"; lines?: string[] };
  mirror?: { temporarilyEnabled: boolean; restored: boolean };
  failedHttp?: Array<{ method: string; url: string; status?: number; error?: string }>;
  pageErrors?: string[];
}

export interface ObserveOptions {
  /** CSS selector scope for DOM tree observation (default: semantic AX tree). */
  selector?: string;
  depth?: number;
  /** Max time to wait for DOM convergence + request quiet. Default 1200 ms. */
  settleCapMs?: number;
  /** Quiet window without DOM mutations before settling. Default 80 ms (120 ms for canvas). */
  quietMs?: number;
  /** 'canvas' captures Mirror DOM [data-nodeid] + inspector X/Y/W/H + aria-live regions. */
  mode?: "ax" | "canvas";
  /** Also capture shell.html tab-strip tabs in the observation (`shell` field). */
  alsoShell?: boolean;
}

/** Strip query, fragment and credentials from a URL so error reports stay compact and clean. */
export function sanitizeUrl(raw: string, maxChars = MAX_FIELD_CHARS): string {
  try {
    const u = new URL(raw);
    return (u.origin + u.pathname).slice(0, maxChars);
  } catch {
    return raw.split("#")[0].split("?")[0].slice(0, maxChars);
  }
}

function escapeLineText(s: string): string {
  const clean = s
    .replace(/[\r\n]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  const clipped =
    clean.length > MAX_FIELD_CHARS ? clean.slice(0, MAX_FIELD_CHARS - 1) + "..." : clean;
  return clipped.replace(/"/g, '\\"');
}

/**
 * Render semantic AX nodes as indented, id-free lines. Non-semantic unnamed wrappers are skipped
 * and their kept children re-indented so wrapper churn in Figma's layout divs never creates hunks.
 */
export function renderAxLines(
  nodes: Array<{
    role: string;
    name: string;
    value: string;
    depth: number;
    enabled: boolean;
    focused: boolean;
    expanded?: boolean;
  }>
): string[] {
  const lines: string[] = [];
  const keptDepths: number[] = [];
  for (const n of nodes) {
    const isSemantic = SEMANTIC_ROLES.has(n.role) || n.focused;
    if (!isSemantic) continue;
    if (!n.name && !n.value && n.role !== "dialog" && n.role !== "menu" && n.role !== "alert") {
      continue;
    }
    while (keptDepths.length && keptDepths[keptDepths.length - 1] >= n.depth) {
      keptDepths.pop();
    }
    const indent = "  ".repeat(keptDepths.length);
    keptDepths.push(n.depth);
    let line = `${indent}- ${n.role}`;
    if (n.name) line += ` "${escapeLineText(n.name)}"`;
    if (n.value) line += ` value="${escapeLineText(n.value)}"`;
    const flags: string[] = [];
    if (n.focused) flags.push("focused");
    if (!n.enabled) flags.push("disabled");
    if (n.expanded !== undefined) flags.push(`expanded=${n.expanded}`);
    if (flags.length) line += ` [${flags.join(", ")}]`;
    lines.push(line);
  }
  return lines;
}

/** Browser-side snapshot of Mirror DOM layers, inspector geometry fields and live regions. */
export function buildCanvasSnapshotScript(): string {
  return String.raw`(() => {
    function clean(s) {
      return String(s || '').replace(/[\r\n]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 100).replace(/"/g, '\\"');
    }
    var out = [];
    var nodes = Array.prototype.slice.call(document.querySelectorAll('[data-nodeid]'));
    var depths = [];
    nodes.forEach(function (el) {
      // Skip nested mirror descendants when flattening? Keep DOM nesting depth via parent mirror ancestors.
      var d = 0, p = el.parentElement;
      while (p) { if (p.hasAttribute && p.hasAttribute('data-nodeid')) d++; p = p.parentElement; }
      var indent = '  '.repeat(Math.min(d, 6));
      var id = el.getAttribute('data-nodeid') || '';
      var parentId = el.getAttribute('data-parentid') || '';
      var role = el.getAttribute('role') || el.tagName.toLowerCase();
      var aria = el.getAttribute('aria-label') || '';
      var line = indent + '- mirror "' + clean(aria) + '"' + (id ? ' id=' + id : '') + (parentId ? ' parent=' + parentId : '');
      var st = el.style || {};
      var geo = [];
      if (st.left) geo.push('x=' + st.left);
      if (st.top) geo.push('y=' + st.top);
      if (st.width) geo.push('w=' + st.width);
      if (st.height) geo.push('h=' + st.height);
      if (st.transform && st.transform !== 'rotate(0deg)') geo.push('t=' + st.transform.replace(/\s+/g, ''));
      if (geo.length) line += ' [' + geo.join(', ') + ']';
      if (el.tabIndex === 0 || el.getAttribute('tabindex') === '0') line += ' [focusable]';
      var clone = el.cloneNode(true);
      Array.prototype.slice.call(clone.querySelectorAll('dl, [data-nodeid], style')).forEach(function (c) { c.remove(); });
      var txt = clean(clone.textContent || '');
      if (txt) line += ' text="' + txt.slice(0, 80) + '"';
      out.push(line);
    });

    // Inspector geometry fields (Right sidebar X/Y/W/H/Rotation/Layer name)
    var labels = ['X-position', 'Y-position', 'Width', 'Height', 'Rotation'];
    var fields = [];
    labels.forEach(function (lab) {
      var el = document.querySelector('input[aria-label="' + lab + '"], [role="spinbutton"][aria-label="' + lab + '"], input[aria-label="' + lab + ' (multiple)"]');
      if (el) {
        var v = 'value' in el && el.value !== undefined && el.value !== '' ? String(el.value) : (el.getAttribute('aria-valuenow') || '');
        if (v !== '') fields.push(lab + '=' + clean(v));
      }
    });
    if (fields.length) out.push('- inspector: ' + fields.join(', '));

    // Active tool in Application toolbar (aria-pressed=true)
    var tools = Array.prototype.slice.call(document.querySelectorAll('button[aria-pressed="true"]'))
      .map(function (b) { return clean(b.getAttribute('aria-label') || b.textContent || ''); })
      .filter(function (t, i, arr) { return t && arr.indexOf(t) === i; });
    if (tools.length) out.push('- active-tool: ' + tools.join(', '));

    // ARIA live region announcements (tool switching, nudges, edits announced by Figma)
    var live = Array.prototype.slice.call(document.querySelectorAll('[aria-live]'))
      .map(function (el) { return clean(el.textContent || ''); })
      .filter(function (t) { return t.length > 0; });
    live.slice(0, 4).forEach(function (t) { out.push('- live: "' + t.slice(0, 140) + '"'); });
    return out;
  })()`;
}

/** Browser-side MutationObserver quiet-window waiter: resolves ms after the last DOM mutation. */
export function buildWaitForQuietScript(quietMs: number, capMs: number): string {
  return `new Promise(function(resolve) {
    var done = false;
    var lastChange = performance.now();
    var timer = null;
    function finish(quiet) {
      if (done) return;
      done = true;
      try { obs.disconnect(); } catch (e) {}
      clearTimeout(timer);
      clearTimeout(capTimer);
      resolve({ quiet: quiet, elapsedMs: Math.round(performance.now() - start) });
    }
    var start = performance.now();
    var obs = new MutationObserver(function() { lastChange = performance.now(); });
    obs.observe(document.body || document.documentElement, { childList: true, subtree: true, attributes: true, characterData: true });
    var capTimer = setTimeout(function() { finish(false); }, ${capMs});
    function tick() {
      if (done) return;
      var since = performance.now() - lastChange;
      if (since >= ${quietMs} && performance.now() - start >= ${quietMs}) { finish(true); return; }
      timer = setTimeout(tick, Math.max(16, Math.min(40, ${quietMs} - since + 2)));
    }
    timer = setTimeout(tick, ${Math.max(20, Math.round(quietMs / 2))});
  })`;
}

export async function captureObservationLines(
  session: CdpSession,
  opts?: ObserveOptions
): Promise<{ source: "ax" | "dom" | "canvas"; lines: string[] }> {
  if (opts?.mode === "canvas") {
    const res = await session.evaluate(buildCanvasSnapshotScript());
    return { source: "canvas", lines: Array.isArray(res) ? (res as string[]) : [] };
  }
  if (opts?.selector) {
    const nodes = await treeSnapshot(session, {
      selector: opts.selector,
      depth: opts.depth ?? 6,
    });
    const visible = nodes.filter((n) => n.visible);
    return {
      source: "dom",
      lines: visible.map((n) => {
        let line = `${"  ".repeat(n.depth)}- ${n.role} "${escapeLineText(n.cleanText)}"`;
        if (n.expanded !== null) line += ` [expanded=${n.expanded === "true"}]`;
        if (n.disabled) line += " [disabled]";
        return line;
      }),
    };
  }
  const ax = await dumpAxTree(session);
  return { source: "ax", lines: renderAxLines(ax) };
}

interface RawHunk {
  start: number; // index in old lines
  end: number; // exclusive index in old lines
  newStart: number;
  newEnd: number; // exclusive index in new lines
}

/**
 * Compute line-level edit ranges using common prefix/suffix trimming plus a bounded LCS table
 * for the middle section. For large divergent middles it degrades to a single middle hunk rather
 * than an O(n*m) blow-up.
 */
export function diffLineRanges(
  oldLines: string[],
  newLines: string[]
): { hunks: RawHunk[]; added: number; removed: number } {
  let prefix = 0;
  while (
    prefix < oldLines.length &&
    prefix < newLines.length &&
    oldLines[prefix] === newLines[prefix]
  ) {
    prefix++;
  }
  let suffix = 0;
  while (
    suffix < oldLines.length - prefix &&
    suffix < newLines.length - prefix &&
    oldLines[oldLines.length - 1 - suffix] === newLines[newLines.length - 1 - suffix]
  ) {
    suffix++;
  }

  const oldMid = oldLines.slice(prefix, oldLines.length - suffix);
  const newMid = newLines.slice(prefix, newLines.length - suffix);
  const raw: RawHunk[] = [];

  if (oldMid.length === 0 && newMid.length === 0) {
    return { hunks: [], added: 0, removed: 0 };
  }

  const n = oldMid.length;
  const m = newMid.length;
  const MAX_DP_CELLS = 120_000;
  if (n * m > MAX_DP_CELLS) {
    raw.push({ start: prefix, end: prefix + n, newStart: prefix, newEnd: prefix + m });
    return { hunks: raw, added: m, removed: n };
  }

  // LCS lengths (Uint32Array rows)
  const width = m + 1;
  const dp = new Uint32Array((n + 1) * width);
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i * width + j] =
        oldMid[i] === newMid[j]
          ? dp[(i + 1) * width + (j + 1)] + 1
          : Math.max(dp[(i + 1) * width + j], dp[i * width + (j + 1)]);
    }
  }

  let i = 0;
  let j = 0;
  let cur: RawHunk | null = null;
  const flush = () => {
    if (cur) raw.push(cur);
    cur = null;
  };
  while (i < n || j < m) {
    if (i < n && j < m && oldMid[i] === newMid[j]) {
      flush();
      i++;
      j++;
      continue;
    }
    if (!cur)
      cur = { start: prefix + i, end: prefix + i, newStart: prefix + j, newEnd: prefix + j };
    if (j < m && (i === n || dp[i * width + (j + 1)] >= dp[(i + 1) * width + j])) {
      j++;
      cur.newEnd = prefix + j;
    } else {
      i++;
      cur.end = prefix + i;
    }
  }
  flush();

  // Merge hunks separated by <= 2 unchanged lines (keeps context readable and avoids hunk soup).
  const merged: RawHunk[] = [];
  for (const h of raw) {
    const prev = merged[merged.length - 1];
    if (prev && h.start - prev.end <= 2) {
      prev.end = h.end;
      prev.newEnd = h.newEnd;
    } else {
      merged.push({ ...h });
    }
  }

  let added = 0;
  let removed = 0;
  for (const h of merged) {
    removed += h.end - h.start;
    added += h.newEnd - h.newStart;
  }
  return { hunks: merged, added, removed };
}

export function buildObservationDelta(
  before: string[],
  after: string[]
): Pick<ObservationResult, "status" | "lineCount" | "summary" | "hunks" | "truncated"> {
  if (before.length === after.length && before.every((l, idx) => l === after[idx])) {
    return { status: "unchanged", lineCount: after.length, summary: { added: 0, removed: 0 } };
  }
  const { hunks, added, removed } = diffLineRanges(before, after);
  const out: DiffHunk[] = [];
  let budget = MAX_DIFF_LINES;
  let truncated = hunks.length > MAX_HUNKS;

  for (const h of hunks.slice(0, MAX_HUNKS)) {
    const start = Math.max(0, h.start - 1);
    const del = Math.max(0, h.end - h.start);
    const contextBefore = start < h.start ? [before[start]] : [];
    const contextAfter = h.end < before.length ? [before[h.end]] : [];
    const body = after.slice(h.newStart, h.newEnd);
    const allLines = [...contextBefore, ...body, ...contextAfter];
    const maxDeleteFromContext = contextBefore.length + contextAfter.length;
    const effectiveDelete = del + maxDeleteFromContext;
    const taken = allLines.slice(0, Math.max(0, budget));
    if (taken.length < allLines.length) truncated = true;
    budget -= taken.length;
    out.push({
      startLine: start,
      deleteCount: effectiveDelete,
      lines: taken,
    });
    if (budget <= 0) {
      if (hunks.indexOf(h) < hunks.slice(0, MAX_HUNKS).length - 1) truncated = true;
      break;
    }
  }

  return {
    status: "delta",
    lineCount: after.length,
    summary: { added, removed },
    hunks: out,
    ...(truncated ? { truncated: true } : {}),
  };
}

function extractExceptionMessage(params: Record<string, unknown>): string | null {
  const details = params.exceptionDetails as
    | {
        text?: string;
        url?: string;
        lineNumber?: number;
        exception?: { description?: string; value?: unknown };
      }
    | undefined;
  if (!details) return null;
  const raw =
    details.exception?.description ||
    (details.exception?.value !== undefined ? String(details.exception.value) : "") ||
    details.text ||
    "Uncaught exception";
  const firstLine = String(raw).split("\n")[0].slice(0, 200);
  const urlPart = details.url ? ` (${sanitizeUrl(details.url, 80)})` : "";
  return (firstLine + urlPart).slice(0, 220);
}

interface InFlightReq {
  method: string;
  url: string;
}

/** Attaches CDP event listeners to record uncaught page errors and failed/in-flight HTTP requests. */
export class PageEventMonitor {
  private inFlight = new Map<string, InFlightReq>();
  readonly failed: Array<{ method: string; url: string; status?: number; error?: string }> = [];
  readonly pageErrors: string[] = [];
  private unsubscribe?: () => void;
  private enabled = false;
  private closed = false;

  constructor(private readonly session: CdpSession) {}

  async start(): Promise<void> {
    if (!this.session.onEvent) return;
    this.unsubscribe = this.session.onEvent((method, params) => this.ingest(method, params));
    const enables = await Promise.allSettled([
      this.session.send("Runtime.enable"),
      this.session.send("Network.enable"),
      this.session.send("Page.enable"),
    ]);
    this.enabled = enables.some((r) => r.status === "fulfilled");
  }

  get active(): boolean {
    return this.enabled && !this.closed;
  }

  get pendingCount(): number {
    return this.inFlight.size;
  }

  private ingest(method: string, params: Record<string, unknown>): void {
    if (method === "Runtime.exceptionThrown") {
      if (this.pageErrors.length < MAX_ERRORS) {
        const msg = extractExceptionMessage(params);
        if (msg && !this.pageErrors.includes(msg)) this.pageErrors.push(msg);
      }
      return;
    }
    if (method === "Network.requestWillBeSent") {
      const type = String(params.type ?? "");
      if (!TRACKED_RESOURCE_TYPES.has(type)) return;
      const requestId = String(params.requestId ?? "");
      if (!requestId) return;
      const req = (params.request ?? {}) as { url?: string; method?: string };
      if (this.inFlight.size >= MAX_TRACKED_REQUESTS && !this.inFlight.has(requestId)) return;
      // Redirects reuse requestId: overwrite rather than count twice.
      this.inFlight.set(requestId, {
        method: String(req.method ?? "GET"),
        url: sanitizeUrl(String(req.url ?? "")),
      });
      return;
    }
    if (method === "Network.responseReceived") {
      const requestId = String(params.requestId ?? "");
      const tracked = this.inFlight.get(requestId);
      if (!tracked) return;
      const res = (params.response ?? {}) as { status?: number };
      if (typeof res.status === "number" && res.status >= 400 && this.failed.length < MAX_ERRORS) {
        const entry = { method: tracked.method, url: tracked.url, status: res.status };
        if (!this.failed.some((f) => f.url === entry.url && f.status === entry.status)) {
          this.failed.push(entry);
        }
      }
      return;
    }
    if (method === "Network.loadingFailed") {
      const requestId = String(params.requestId ?? "");
      const tracked = this.inFlight.get(requestId);
      if (tracked) {
        this.inFlight.delete(requestId);
        const errText = String(params.errorText ?? "failed");
        if (params.canceled !== true && this.failed.length < MAX_ERRORS) {
          const entry = { method: tracked.method, url: tracked.url, error: errText };
          if (!this.failed.some((f) => f.url === entry.url && f.error === entry.error)) {
            this.failed.push(entry);
          }
        }
      }
      return;
    }
    if (method === "Network.loadingFinished") {
      const requestId = String(params.requestId ?? "");
      this.inFlight.delete(requestId);
    }
  }

  drain(): { failedHttp?: ObservationResult["failedHttp"]; pageErrors?: string[] } {
    const out: { failedHttp?: ObservationResult["failedHttp"]; pageErrors?: string[] } = {};
    if (this.failed.length) out.failedHttp = this.failed.slice(0, MAX_ERRORS);
    if (this.pageErrors.length) out.pageErrors = this.pageErrors.slice(0, MAX_ERRORS);
    return out;
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.unsubscribe?.();
    this.inFlight.clear();
  }
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/**
 * Waits using a browser-side MutationObserver until DOM mutations have been quiet for `quietMs`
 * and no tracked XHR/Fetch/Document requests remain (bounded by `settleCapMs`), then captures the
 * final lines. Avoids repeated full AX walks during settle.
 */
export async function settleObservation(
  session: CdpSession,
  monitor: PageEventMonitor,
  opts?: ObserveOptions,
  sleepFn: (ms: number) => Promise<void> = sleep
): Promise<{
  lines: string[];
  source: "ax" | "dom" | "canvas";
  waitedMs: number;
  settled: boolean;
}> {
  const capMs = Math.max(150, opts?.settleCapMs ?? 1200);
  const quietMs = Math.max(30, opts?.quietMs ?? (opts?.mode === "canvas" ? 120 : 80));
  const start = Date.now();
  let settled = false;

  while (Date.now() - start < capMs) {
    const remaining = Math.max(80, capMs - (Date.now() - start));
    const res = (await session.evaluate(buildWaitForQuietScript(quietMs, remaining), {
      timeoutMs: remaining + 3000,
    })) as { quiet?: boolean } | null;
    if (monitor.pendingCount === 0 && res?.quiet !== false) {
      settled = true;
      break;
    }
    await sleepFn(Math.min(100, quietMs));
  }

  const snap = await captureObservationLines(session, opts);
  return {
    lines: snap.lines,
    source: snap.source,
    waitedMs: Date.now() - start,
    settled,
  };
}

async function captureShellTabLines(): Promise<string[]> {
  const { session, target } = await connectTab("shell.html");
  try {
    if (!target.url.includes("shell.html")) return [];
    const ax = await dumpAxTree(session);
    return ax
      .filter(
        (n) => n.role === "tab" || (n.role === "button" && /New file|Close tab/i.test(n.name))
      )
      .map((n) => {
        let line = `- ${n.role} "${escapeLineText(n.name)}"`;
        if (n.focused) line += " [focused]";
        return line;
      });
  } catch {
    return [];
  } finally {
    session.close();
  }
}

/** Runs `action` bracketed by an observation baseline and post-action settle + delta. */
export async function withObservation<T>(
  session: CdpSession,
  opts: ObserveOptions | undefined,
  action: () => Promise<T>
): Promise<{ result: T; observation: ObservationResult }> {
  const monitor = new PageEventMonitor(session);
  await monitor.start();
  try {
    const shellBefore = opts?.alsoShell ? await captureShellTabLines() : [];
    const before = await captureObservationLines(session, opts);
    monitor.pageErrors.length = 0;
    monitor.failed.length = 0;

    const result = await action();
    // Focus/cursor-driven canvas changes can lag one frame after input dispatch; give one short beat
    // for mirror DOM / inspector updates before opening the MutationObserver quiet window.
    await sleep(opts?.mode === "canvas" ? 80 : 30);
    const settled = await settleObservation(session, monitor, opts);
    const delta = buildObservationDelta(before.lines, settled.lines);
    const observation: ObservationResult = {
      ...delta,
      source: settled.source,
      waitedMs: settled.waitedMs,
      settled: settled.settled,
      ...monitor.drain(),
    };
    if (opts?.alsoShell) {
      const shellAfter = await captureShellTabLines();
      const same =
        shellBefore.length === shellAfter.length &&
        shellBefore.every((l, idx) => l === shellAfter[idx]);
      observation.shell = same ? { status: "unchanged" } : { status: "delta", lines: shellAfter };
    }
    return { result, observation };
  } finally {
    monitor.close();
  }
}
