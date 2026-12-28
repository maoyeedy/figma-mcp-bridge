import type { CdpSession, DomTreeNode } from "./types.ts";

export interface AxNode {
  id: string;
  role: string;
  name: string;
  value: string;
  enabled: boolean;
  focused: boolean;
  expanded?: boolean;
  valuetext?: string;
  depth: number;
  backendDOMNodeId?: number;
  bounds?: { x: number; y: number; w: number; h: number } | null;
}

interface RawAxNode {
  nodeId?: string;
  id?: string;
  ignored?: boolean;
  parentId?: string;
  childIds?: string[];
  backendDOMNodeId?: number;
  role?: { value?: unknown };
  name?: { value?: unknown };
  value?: { value?: unknown };
  properties?: Array<{ name?: string; value?: { value?: unknown } }>;
}

export interface ElementTarget {
  selector?: string;
  axName?: string;
}

export interface ResolvedElement {
  rect: { x: number; y: number; w: number; h: number };
  cleanText: string;
  visibilityState: string;
}

export type ResolveResult = ResolvedElement | { error: string; candidates?: string[] };

export const VISIBILITY_EXPR = "document.visibilityState";

export async function assertTabVisible(session: CdpSession): Promise<void> {
  const vis = await session.evaluate(VISIBILITY_EXPR);
  const state = typeof vis === "string" ? vis : String(vis);
  if (state !== "visible") {
    throw new Error(
      `tab is hidden (visibilityState=${state}); next: run 'bun tools/fprobe.ts activate --tab <ref>'`
    );
  }
}

/**
 * Best-effort screen bounds for an AX backend node. Never throws: vanished nodes return null.
 */
export async function resolveAxBounds(
  session: CdpSession,
  backendDOMNodeId: number
): Promise<{ x: number; y: number; w: number; h: number } | null> {
  try {
    await session.send("DOM.getDocument", { depth: 0 });
    const described = (await session.send("DOM.describeNode", {
      backendNodeId: backendDOMNodeId,
    })) as { node?: { nodeId?: number } };
    const nodeId = described?.node?.nodeId;
    if (!nodeId) return null;
    const quadsRes = (await session.send("DOM.getContentQuads", { nodeId })) as {
      quads?: number[][];
    };
    const quad = quadsRes?.quads?.[0];
    if (!quad || quad.length < 8) return null;
    const xs = [quad[0], quad[2], quad[4], quad[6]];
    const ys = [quad[1], quad[3], quad[5], quad[7]];
    const minX = Math.min(...xs);
    const minY = Math.min(...ys);
    return {
      x: Math.round(minX * 10) / 10,
      y: Math.round(minY * 10) / 10,
      w: Math.round((Math.max(...xs) - minX) * 10) / 10,
      h: Math.round((Math.max(...ys) - minY) * 10) / 10,
    };
  } catch {
    return null;
  }
}

/**
 * Dumps Chrome's accessibility tree via CDP Accessibility.getFullAXTree, skipping ignored
 * nodes. `depth` is measured from the tree root (root = 0); `filter` is a case-insensitive
 * regex applied to role, name and value. Throws a clear error on an invalid regex.
 */
export async function dumpAxTree(
  session: CdpSession,
  opts?: { filter?: string; depth?: number; withBounds?: boolean }
): Promise<AxNode[]> {
  let regex: RegExp | null = null;
  if (opts?.filter) {
    try {
      regex = new RegExp(opts.filter, "i");
    } catch (err) {
      throw new Error(
        `Invalid AX filter regex ${JSON.stringify(opts.filter)}: ${(err as Error).message}`,
        { cause: err }
      );
    }
  }
  const res = (await session.send("Accessibility.getFullAXTree", {})) as {
    nodes?: RawAxNode[];
  };
  const raw = res?.nodes ?? [];
  const byId = new Map<string, RawAxNode>();
  const childToParent = new Map<string, string>();
  for (const n of raw) {
    const id = String(n.nodeId ?? n.id ?? "");
    if (!id) continue;
    byId.set(id, n);
    for (const c of n.childIds ?? []) childToParent.set(String(c), id);
  }
  const roots = raw.filter((n) => {
    const id = String(n.nodeId ?? n.id ?? "");
    return id && !childToParent.has(id) && !n.parentId;
  });
  const startNodes = roots.length ? roots : raw.slice(0, 1);

  const out: AxNode[] = [];
  const visited = new Set<string>();
  const walk = (node: RawAxNode, depth: number) => {
    const id = String(node.nodeId ?? node.id ?? "");
    if (!id || visited.has(id)) return;
    visited.add(id);
    const nextDepth = node.ignored ? depth : depth + 1;
    if (node.ignored) {
      for (const c of node.childIds ?? []) {
        const child = byId.get(String(c));
        if (child) walk(child, depth);
      }
      return;
    }
    // Root (top-level WebArea) sits at depth 0; children increment from there.
    const relDepth = roots.includes(node) ? 0 : nextDepth - 1;
    const props = new Map<string, unknown>();
    for (const p of node.properties ?? []) {
      if (p?.name) props.set(p.name, p.value?.value);
    }
    const role = String(node.role?.value ?? "");
    const name = String(node.name?.value ?? "");
    const valText = props.get("valuetext");
    const value = String(node.value?.value ?? valText ?? "");
    const disabledRaw = props.get("disabled");
    const enabled = !(disabledRaw === true || disabledRaw === "true");
    const focusedRaw = props.get("focused");
    const focused = focusedRaw === true || focusedRaw === "true";
    const expandedRaw = props.get("expanded");
    const nodeFilterText = `${role} ${name} ${value}`;
    if (
      (!regex || regex.test(nodeFilterText)) &&
      (opts?.depth === undefined || relDepth <= opts.depth)
    ) {
      out.push({
        id,
        role,
        name,
        value,
        enabled,
        focused,
        ...(expandedRaw !== undefined
          ? { expanded: expandedRaw === true || expandedRaw === "true" }
          : {}),
        ...(valText !== undefined ? { valuetext: String(valText) } : {}),
        depth: relDepth,
        ...(node.backendDOMNodeId !== undefined ? { backendDOMNodeId: node.backendDOMNodeId } : {}),
      });
    }
    for (const c of node.childIds ?? []) {
      const child = byId.get(String(c));
      if (child) walk(child, relDepth + 1);
    }
  };
  for (const r of startNodes) walk(r, 0);

  if (opts?.withBounds) {
    for (const item of out) {
      if (item.backendDOMNodeId !== undefined) {
        item.bounds = await resolveAxBounds(session, item.backendDOMNodeId);
      }
    }
  }
  return out;
}

const PAGE_HELPERS_BODY = String.raw`
function stripIcons(s) {
  return String(s || "").split("\n")[0].replace(/^[^\p{L}\p{N}]+/u, "").replace(/\s+/g, " ").trim().slice(0, 80);
}
function isVis(el) {
  var r = el.getBoundingClientRect();
  var st = window.getComputedStyle ? window.getComputedStyle(el) : el.style || {};
  return !!(r.width > 0 && r.height > 0 && st.visibility !== "hidden" && st.display !== "none");
}
function cleanId(id) {
  return typeof id === "string" && /^[A-Za-z][A-Za-z0-9_-]*$/.test(id);
}
function cleanLabel(el) {
  var txt = stripIcons(el.innerText || el.textContent || "");
  if (txt) return txt;
  return stripIcons(el.getAttribute("aria-label") || el.getAttribute("title") || "");
}
function cssAttr(v) {
  return String(v).replace(/\\/g, "\\\\").replace(/"/g, '\\"');
}
function uniqSel(el) {
  if (el.id && cleanId(el.id)) {
    var byId = "#" + el.id;
    try { if (document.querySelectorAll(byId).length === 1 && document.querySelector(byId) === el) return byId; } catch (e) {}
  }
  var parts = [];
  var cur = el;
  while (cur && cur.nodeType === 1 && parts.length < 8) {
    if (cur.id && cleanId(cur.id)) {
      parts.unshift("#" + cur.id);
      break;
    }
    var tag = cur.tagName.toLowerCase();
    var al = cur.getAttribute && cur.getAttribute("aria-label");
    var piece;
    if (al) {
      piece = tag + '[aria-label="' + cssAttr(al) + '"]';
    } else {
      var cls = [];
      if (cur.classList) {
        for (var i = 0; i < cur.classList.length && cls.length < 2; i++) {
          var c = cur.classList[i];
          if (/^[A-Za-z_-][A-Za-z0-9_-]*$/.test(c)) cls.push(c);
        }
      }
      piece = tag + (cls.length ? "." + cls.join(".") : "");
    }
    var parent = cur.parentElement;
    if (parent) {
      var same = [];
      for (var j = 0; j < parent.children.length; j++) {
        if (parent.children[j].tagName === cur.tagName) same.push(parent.children[j]);
      }
      if (same.length > 1) piece += ":nth-of-type(" + (same.indexOf(cur) + 1) + ")";
    }
    parts.unshift(piece);
    var cand = parts.join(" > ");
    try { if (document.querySelectorAll(cand).length === 1) return cand; } catch (e) {}
    cur = parent;
  }
  return parts.join(" > ");
}
`;

const INTERACTIVE_SELECTOR =
  'button,[role="menuitem"],[role="button"],[role="menuitemradio"],[role="tab"],a,li[aria-haspopup]';

function pageScript(body: string, cfg: unknown): string {
  return (
    "(function(cfg){\n" + PAGE_HELPERS_BODY + "\n" + body + "\n})(" + JSON.stringify(cfg) + ")"
  );
}

export function buildTreeSnapshotScript(opts?: {
  selector?: string;
  text?: string;
  depth?: number;
}): string {
  return pageScript(
    String.raw`
var all = Array.prototype.slice.call(document.querySelectorAll(cfg.selector || "button,[role],input,a,li,[aria-haspopup]"));
var matchSet = new Set(all);
var nearestParent = new Map();
all.forEach(function (el) {
  var p = el.parentElement;
  while (p) {
    if (matchSet.has(p)) { nearestParent.set(el, p); break; }
    p = p.parentElement;
  }
});
var keep = all;
if (cfg.text) {
  var keepSet = new Set();
  all.forEach(function (el) {
    var t = String(el.innerText || el.textContent || "").toLowerCase();
    if (t.indexOf(cfg.text) === -1) return;
    var cur = el;
    while (cur && matchSet.has(cur)) {
      if (keepSet.has(cur)) break;
      keepSet.add(cur);
      cur = nearestParent.get(cur) || null;
    }
  });
  keep = all.filter(function (el) { return keepSet.has(el); });
}
var keptSet = new Set(keep);
var depthCache = new Map();
function depthOf(el) {
  if (depthCache.has(el)) return depthCache.get(el);
  var q = nearestParent.get(el) || null;
  while (q && !keptSet.has(q)) q = nearestParent.get(q) || null;
  var d = q ? depthOf(q) + 1 : 0;
  depthCache.set(el, d);
  return d;
}
var out = [];
keep.forEach(function (el) {
  var d = depthOf(el);
  if (d > cfg.maxDepth) return;
  var r = el.getBoundingClientRect();
  var st = window.getComputedStyle ? window.getComputedStyle(el) : el.style || {};
  var tag = el.tagName.toLowerCase();
  var raw = String(el.innerText || el.textContent || "");
  out.push({
    depth: d,
    role: el.getAttribute("role") || tag,
    cleanText: cleanLabel(el),
    rawText: raw.slice(0, 120),
    tag: tag,
    id: el.id || "",
    selector: uniqSel(el),
    ariaHaspopup: el.getAttribute("aria-haspopup"),
    expanded: el.getAttribute("aria-expanded"),
    disabled: el.disabled === true || el.getAttribute("aria-disabled") === "true",
    rect: { x: Math.round(r.x * 10) / 10, y: Math.round(r.y * 10) / 10, w: Math.round(r.width * 10) / 10, h: Math.round(r.height * 10) / 10 },
    visible: !!(r.width > 0 && r.height > 0 && st.visibility !== "hidden" && st.display !== "none")
  });
});
return out;
`,
    {
      selector: opts?.selector || "",
      text: (opts?.text || "").toLowerCase(),
      maxDepth: opts?.depth ?? 8,
    }
  );
}

export async function treeSnapshot(
  session: CdpSession,
  opts?: { selector?: string; text?: string; depth?: number }
): Promise<DomTreeNode[]> {
  const res = await session.evaluate(buildTreeSnapshotScript(opts));
  return Array.isArray(res) ? (res as DomTreeNode[]) : [];
}

export function buildResolveElementScript(target: ElementTarget): string {
  return pageScript(
    String.raw`
var vis = document.visibilityState || "unknown";
function outRect(el) {
  var r = el.getBoundingClientRect();
  return {
    rect: { x: Math.round(r.x * 10) / 10, y: Math.round(r.y * 10) / 10, w: Math.round(r.width * 10) / 10, h: Math.round(r.height * 10) / 10 },
    cleanText: cleanLabel(el),
    visibilityState: vis
  };
}
if (vis !== "visible") {
  return { error: "tab is hidden (visibilityState=" + vis + ")" };
}
if (cfg.selector) {
  var el = null;
  try { el = document.querySelector(cfg.selector); } catch (e) { return { error: "Invalid selector: " + e.message }; }
  if (!el) {
    var labels = Array.prototype.slice.call(document.querySelectorAll(cfg.interactive)).filter(isVis).slice(0, 30).map(function (n) { return stripIcons(n.innerText || n.textContent || ""); });
    return { error: "Element not found for selector " + cfg.selector, candidates: labels };
  }
  return outRect(el);
}
var candidates = Array.prototype.slice.call(document.querySelectorAll(cfg.interactive)).filter(isVis);
var matched = candidates.filter(function (el) { return cleanLabel(el).toLowerCase() === cfg.axName; });
var exactLabel = matched.length;
if (!matched.length) {
  var allLabels = candidates.slice(0, 30).map(function (n) { return cleanLabel(n); });
  return { error: "Element not found for axName " + cfg.axName, candidates: allLabels };
}
if (matched.length > 1) {
  return { error: "Multiple elements match axName " + cfg.axName, candidates: matched.map(function (n) { return stripIcons(n.innerText || n.textContent || ""); }) };
}
return outRect(matched[0]);
`,
    {
      selector: target.selector || "",
      axName: (target.axName || "").trim().toLowerCase(),
      interactive: INTERACTIVE_SELECTOR,
    }
  );
}

export function buildScrollIntoViewScript(target: ElementTarget): string {
  return pageScript(
    String.raw`
var el = null;
if (cfg.selector) el = document.querySelector(cfg.selector);
else {
  var list = Array.prototype.slice.call(document.querySelectorAll(cfg.interactive)).filter(isVis);
  var matches = list.filter(function (n) { return cleanLabel(n).toLowerCase() === cfg.axName; });
  el = matches.filter(function (n) { return !!n.getAttribute("aria-label"); })[0] || matches[0] || null;
}
if (!el) return null;
el.scrollIntoView({ block: "center", inline: "center" });
var r = el.getBoundingClientRect();
return { x: Math.round(r.x * 10) / 10, y: Math.round(r.y * 10) / 10, w: Math.round(r.width * 10) / 10, h: Math.round(r.height * 10) / 10 };
`,
    {
      selector: target.selector || "",
      axName: (target.axName || "").trim().toLowerCase(),
      interactive: INTERACTIVE_SELECTOR,
    }
  );
}

export async function resolveElementCenter(
  session: CdpSession,
  target: ElementTarget
): Promise<ResolveResult> {
  return (await session.evaluate(buildResolveElementScript(target))) as ResolveResult;
}

const KEY_MAP: Record<string, { windowsVirtualKeyCode: number; key: string; code: string }> = {
  Escape: { windowsVirtualKeyCode: 27, key: "Escape", code: "Escape" },
  Enter: { windowsVirtualKeyCode: 13, key: "Enter", code: "Enter" },
  ArrowUp: { windowsVirtualKeyCode: 38, key: "ArrowUp", code: "ArrowUp" },
  ArrowDown: { windowsVirtualKeyCode: 40, key: "ArrowDown", code: "ArrowDown" },
  ArrowLeft: { windowsVirtualKeyCode: 37, key: "ArrowLeft", code: "ArrowLeft" },
  ArrowRight: { windowsVirtualKeyCode: 39, key: "ArrowRight", code: "ArrowRight" },
  Tab: { windowsVirtualKeyCode: 9, key: "Tab", code: "Tab" },
};

export async function sendKey(session: CdpSession, key: string): Promise<Record<string, unknown>> {
  const k = KEY_MAP[key] || { windowsVirtualKeyCode: 0, key, code: key };
  await session.send("Input.dispatchKeyEvent", { type: "keyDown", ...k });
  await session.send("Input.dispatchKeyEvent", { type: "keyUp", ...k });
  return { ok: true, key: k.key };
}

async function resolveOrThrow(
  session: CdpSession,
  target: ElementTarget
): Promise<ResolvedElement> {
  const found = await resolveElementCenter(session, target);
  if ("error" in found) {
    const extra = found.candidates?.length
      ? ` Visible candidates: ${found.candidates.join(", ")}`
      : "";
    throw new Error(
      `${found.error} (selector=${target.selector || ""}, axName=${target.axName || ""}).${extra}`
    );
  }
  return found;
}

export async function clickElement(
  session: CdpSession,
  opts: { selector?: string; axName?: string; key?: string }
): Promise<Record<string, unknown>> {
  await assertTabVisible(session);
  const resolved = await resolveOrThrow(session, opts);
  let rect = resolved.rect;
  const vp = (await session.evaluate("({ w: window.innerWidth, h: window.innerHeight })")) as {
    w?: number;
    h?: number;
  };
  const vw = vp?.w ?? 0;
  const vh = vp?.h ?? 0;
  if (vw && vh && (rect.x < 0 || rect.y < 0 || rect.x + rect.w > vw || rect.y + rect.h > vh)) {
    const remeasured = (await session.evaluate(buildScrollIntoViewScript(opts))) as
      typeof rect | null;
    if (remeasured) rect = remeasured;
  }
  const x = rect.x + rect.w / 2;
  const y = rect.y + rect.h / 2;
  await session.send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
  await session.send("Input.dispatchMouseEvent", {
    type: "mousePressed",
    x,
    y,
    button: "left",
    buttons: 1,
    clickCount: 1,
  });
  await session.send("Input.dispatchMouseEvent", {
    type: "mouseReleased",
    x,
    y,
    button: "left",
    buttons: 0,
    clickCount: 1,
  });
  if (opts.key) await sendKey(session, opts.key);
  return { ok: true, x, y, cleanText: resolved.cleanText };
}

export async function hoverElement(
  session: CdpSession,
  opts: { selector?: string; axName?: string }
): Promise<Record<string, unknown>> {
  await assertTabVisible(session);
  const resolved = await resolveOrThrow(session, opts);
  const x = resolved.rect.x + resolved.rect.w / 2;
  const y = resolved.rect.y + resolved.rect.h / 2;
  await session.send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
  await new Promise((r) => setTimeout(r, 50));
  await session.send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
  return { ok: true, x, y, cleanText: resolved.cleanText };
}
