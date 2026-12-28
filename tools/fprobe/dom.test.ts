import { describe, expect, it } from "bun:test";
import {
  buildTreeSnapshotScript,
  clickElement,
  dumpAxTree,
  hoverElement,
  resolveElementCenter,
  sendKey,
  treeSnapshot,
} from "./dom.ts";
import type { CdpSession } from "./types.ts";

class FakeEl {
  tagName: string;
  id = "";
  nodeType = 1;
  parentElement: FakeEl | null = null;
  children: FakeEl[] = [];
  attrs: Record<string, string> = {};
  text = "";
  disabled?: boolean;
  x = 10;
  y = 20;
  w = 100;
  h = 30;
  hidden = false;

  constructor(tag: string, text = "", attrs: Record<string, string> = {}) {
    this.tagName = tag.toUpperCase();
    this.text = text;
    this.attrs = { ...attrs };
    if (attrs.id) this.id = attrs.id;
  }
  get innerText(): string {
    const kids: string[] = this.children.map((c) => c.innerText).filter(Boolean);
    return [this.text, ...kids].filter(Boolean).join(" ");
  }
  get classList() {
    const arr = (this.attrs.class || "").split(/\s+/).filter(Boolean);
    return Object.assign(arr, {
      item: (i: number) => arr[i],
    });
  }
  getAttribute(k: string) {
    return this.attrs[k] ?? null;
  }
  append(...kids: FakeEl[]) {
    for (const k of kids) {
      k.parentElement = this;
      this.children.push(k);
    }
    return this;
  }
  getBoundingClientRect() {
    return { x: this.x, y: this.y, width: this.w, height: this.h };
  }
}

function matchesCompound(el: FakeEl, compound: string): boolean {
  // Handle tag, #id, .cls, :nth-of-type(n), [attr], [attr="val"]
  const nthMatch = compound.match(/:nth-of-type\((\d+)\)$/);
  let rest = compound.replace(/:nth-of-type\(\d+\)$/, "");
  if (nthMatch && el.parentElement) {
    const same = el.parentElement.children.filter((c) => c.tagName === el.tagName);
    if (same[Number(nthMatch[1]) - 1] !== el) return false;
  }
  const attrs = [...rest.matchAll(/\[([^\]="]+)(?:="([^"]*)")?\]/g)];
  rest = rest.replace(/\[[^\]]+\]/g, "");
  for (const a of attrs) {
    const v = el.getAttribute(a[1]);
    if (a[2] !== undefined ? v !== a[2] : v === null) return false;
  }
  const idMatch = rest.match(/#([A-Za-z0-9_-]+)/);
  if (idMatch && el.id !== idMatch[1]) return false;
  rest = rest.replace(/#[A-Za-z0-9_-]+/, "");
  const classes = [...rest.matchAll(/\.([A-Za-z0-9_-]+)/g)].map((m) => m[1]);
  rest = rest.replace(/\.[A-Za-z0-9_-]+/g, "");
  const clsArr = thisClassList(el);
  for (const c of classes) if (!clsArr.includes(c)) return false;
  if (rest && rest !== "*" && el.tagName.toLowerCase() !== rest.toLowerCase()) return false;
  return true;
}
function thisClassList(el: FakeEl): string[] {
  return (el.attrs.class || "").split(/\s+/).filter(Boolean);
}
function matchesChain(el: FakeEl, chain: string): boolean {
  const parts = chain.trim().split(/\s*>\s*/);
  let cur: FakeEl | null = el;
  for (let i = parts.length - 1; i >= 0; i--) {
    while (cur && !matchesCompound(cur, parts[i])) {
      cur = cur.parentElement;
    }
    if (!cur) return false;
    cur = cur.parentElement;
  }
  return true;
}

function makeDocument(roots: FakeEl[]) {
  const all: FakeEl[] = [];
  const collect = (n: FakeEl) => {
    all.push(n);
    n.children.forEach(collect);
  };
  roots.forEach(collect);
  const qsa = (selector: string): FakeEl[] => {
    const groups = selector
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    return all.filter((el) => groups.some((g) => matchesChain(el, g)));
  };
  const doc = {
    visibilityState: "visible",
    body: roots[0],
    querySelectorAll: qsa,
    querySelector: (s: string) => qsa(s)[0] ?? null,
  };
  (globalThis as Record<string, unknown>).document = doc;
  (globalThis as Record<string, unknown>).window = {
    innerWidth: 1280,
    innerHeight: 800,
    getComputedStyle: (el: FakeEl) => ({
      visibility: el.hidden ? "hidden" : "visible",
      display: el.hidden ? "none" : "block",
    }),
  };
  return doc;
}

function runInDom(expr: string): unknown {
  return new Function(`return (${expr});`)();
}

function fakeSession(overrides?: Partial<CdpSession>): CdpSession & {
  sends: Array<{ method: string; params?: Record<string, unknown> }>;
  evals: string[];
} {
  const sends: Array<{ method: string; params?: Record<string, unknown> }> = [];
  const evals: string[] = [];
  return {
    sends,
    evals,
    send: async (method, params) => {
      sends.push({ method, params });
      return {};
    },
    evaluate: async (expression) => {
      evals.push(expression);
      return runInDom(expression);
    },
    close: () => {},
    ...overrides,
  };
}

describe("treeSnapshot", () => {
  it("walks DOM, strips icon glyphs, computes relative depth and unique selectors", async () => {
    const plugins = new FakeEl("button", "⚠  Plugins", {
      "aria-haspopup": "menu",
      class: "menu-btn",
    });
    plugins.id = "plugins-btn";
    const sub = new FakeEl("div", "Figma MCP Bridge", { role: "menuitem" });
    const subList = new FakeEl("ul", "", { role: "menu" }).append(sub);
    plugins.append(subList);
    const menuBar = new FakeEl("div", "", { role: "menubar" }).append(plugins);
    makeDocument([menuBar]);

    const s = fakeSession();
    const snap = await treeSnapshot(s);
    expect(snap.length).toBe(4);
    expect(snap[0].role).toBe("menubar");
    const top = snap[1];
    expect(top.cleanText.startsWith("Plugins")).toBe(true);
    expect(top.depth).toBe(1);
    expect(top.ariaHaspopup).toBe("menu");
    expect(top.selector).toBe("#plugins-btn");
    // Selector round-trips via document.querySelector
    const doc = (globalThis as unknown as { document: { querySelector: (s: string) => unknown } })
      .document;
    expect(doc.querySelector(top.selector)).toBe(plugins);
    expect(snap[2].role).toBe("menu");
    expect(snap[2].depth).toBe(2);
    expect(snap[3].role).toBe("menuitem");
    expect(snap[3].depth).toBe(3);
    expect(doc.querySelector(snap[3].selector)).toBe(sub);
    expect(snap[3].rect).toEqual({ x: 10, y: 20, w: 100, h: 30 });
  });

  it("filters by text case-insensitively keeping matching ancestors", async () => {
    const a = new FakeEl("button", "Alpha");
    const b = new FakeEl("button", "⚠ Beta Tool");
    const wrap = new FakeEl("div", "", { role: "menu" }).append(a, b);
    makeDocument([wrap]);
    const snap = await treeSnapshot(fakeSession(), { text: "beta tool" });
    expect(snap.map((n) => n.cleanText)).toEqual(["Alpha ⚠ Beta Tool", "Beta Tool"]);
    expect(snap[1].depth).toBe(1);
    expect(buildTreeSnapshotScript({ depth: 2 })).toContain('"maxDepth":2');
  });
});

describe("resolveElementCenter & clickElement & hoverElement", () => {
  it("finds element by axName and returns error with candidates on multiple matches", async () => {
    const a = new FakeEl("button", "⚠ Run");
    const b = new FakeEl("button", "Run");
    const other = new FakeEl("button", "Cancel");
    makeDocument([new FakeEl("div").append(a, b, other)]);
    const multi = await resolveElementCenter(fakeSession(), { axName: "run" });
    expect("error" in multi && multi.candidates).toEqual(["Run", "Run"]);

    const byName = await resolveElementCenter(fakeSession(), { axName: "cancel" });
    expect("rect" in byName && byName.cleanText).toBe("Cancel");

    const missing = await resolveElementCenter(fakeSession(), { selector: "#nope" });
    expect("error" in missing && missing.candidates).toContain("Run");
  });

  it("refuses click and hover on a hidden tab with exact guidance message", async () => {
    const s = fakeSession({ evaluate: async () => "hidden" });
    await expect(clickElement(s, { axName: "Plugins" })).rejects.toThrow(
      "tab is hidden (visibilityState=hidden)"
    );
    await expect(clickElement(s, { axName: "Plugins" })).rejects.toThrow(
      "next: run 'bun tools/fprobe.ts activate --tab <ref>'"
    );
    await expect(hoverElement(s, { axName: "Plugins" })).rejects.toThrow("tab is hidden");
    expect(s.sends.length).toBe(0);
  });

  it("dispatches CDP mouseMoved/mousePressed/mouseReleased at center and optional key", async () => {
    const s = fakeSession({
      evaluate: async (expr) => {
        if (expr === "document.visibilityState") return "visible";
        if (expr.startsWith("({ w:")) return { w: 1280, h: 800 };
        return {
          rect: { x: 10, y: 20, w: 100, h: 30 },
          cleanText: "Plugins",
          visibilityState: "visible",
        };
      },
    });
    const res = await clickElement(s, { axName: "Plugins", key: "Enter" });
    expect(res.ok).toBe(true);
    const types = s.sends.map((c) => `${c.method}:${c.params?.type ?? ""}`);
    expect(types).toEqual([
      "Input.dispatchMouseEvent:mouseMoved",
      "Input.dispatchMouseEvent:mousePressed",
      "Input.dispatchMouseEvent:mouseReleased",
      "Input.dispatchKeyEvent:keyDown",
      "Input.dispatchKeyEvent:keyUp",
    ]);
    expect(s.sends[1].params).toMatchObject({ x: 60, y: 35, button: "left", clickCount: 1 });
    expect(s.sends[3].params).toMatchObject({ windowsVirtualKeyCode: 13 });
  });

  it("hoverElement sends two mouseMoved events and sendKey maps Escape to 27", async () => {
    const hs = fakeSession({
      evaluate: async (expr) =>
        expr === "document.visibilityState"
          ? "visible"
          : {
              rect: { x: 0, y: 0, w: 20, h: 20 },
              cleanText: "Main menu",
              visibilityState: "visible",
            },
    });
    await hoverElement(hs, { axName: "Main menu" });
    expect(hs.sends.map((m) => m.params?.type)).toEqual(["mouseMoved", "mouseMoved"]);
    await sendKey(hs, "Escape");
    const kd = hs.sends[hs.sends.length - 2];
    expect(kd.params?.windowsVirtualKeyCode).toBe(27);
  });
});

describe("dumpAxTree", () => {
  it("skips ignored nodes, extracts props, filters by regex, enforces depth and bounds best-effort", async () => {
    const calls: string[] = [];
    const s = fakeSession({
      send: async (method, params) => {
        calls.push(`${method}:${JSON.stringify(params)}`);
        if (method === "Accessibility.getFullAXTree") {
          return {
            nodes: [
              {
                nodeId: "1",
                role: { value: "RootWebArea" },
                name: { value: "Figma" },
                childIds: ["2", "3"],
              },
              {
                nodeId: "2",
                ignored: true,
                childIds: ["4"],
              },
              {
                nodeId: "3",
                role: { value: "button" },
                name: { value: "⚠ Plugins" },
                parentId: "1",
                backendDOMNodeId: 42,
                properties: [{ name: "disabled", value: { value: true } }],
              },
              {
                nodeId: "4",
                role: { value: "menuitem" },
                name: { value: "Development" },
                parentId: "2",
                properties: [{ name: "focused", value: { value: true } }],
              },
            ],
          };
        }
        if (method === "DOM.describeNode") return { node: { nodeId: 99 } };
        if (method === "DOM.getContentQuads") {
          return { quads: [[0, 0, 100, 0, 100, 40, 0, 40]] };
        }
        return {};
      },
    });
    const all = await dumpAxTree(s, { withBounds: true });
    expect(all.map((n) => n.name)).toEqual(["Figma", "Development", "⚠ Plugins"]);
    const plugins = all.find((n) => n.role === "button")!;
    expect(plugins.enabled).toBe(false);
    expect(plugins.bounds).toEqual({ x: 0, y: 0, w: 100, h: 40 });
    const dev = all.find((n) => n.role === "menuitem")!;
    expect(dev.focused).toBe(true);

    const filtered = await dumpAxTree(s, { filter: "menuitem", depth: 5 });
    expect(filtered.map((n) => n.role)).toEqual(["menuitem"]);
    await expect(dumpAxTree(s, { filter: "[" })).rejects.toThrow("Invalid AX filter regex");
  });
});

describe("resolveKeyStroke & modifier sendKey", () => {
  it("resolves Ctrl+z, Shift+1 and plain 'r' with correct VK/code/modifier bits", async () => {
    const { resolveKeyStroke } = await import("./dom.ts");
    expect(resolveKeyStroke("Control+z")).toMatchObject({
      main: { key: "z", code: "KeyZ", windowsVirtualKeyCode: 90 },
      modifiers: 2,
    });
    expect(resolveKeyStroke("Shift+1")).toMatchObject({
      main: { key: "!", code: "Digit1", windowsVirtualKeyCode: 49 },
      modifiers: 8,
    });
    expect(resolveKeyStroke("r")).toMatchObject({ main: { key: "r", code: "KeyR" }, modifiers: 0 });

    const s = fakeSession();
    await sendKey(s, "Control+z");
    const types = s.sends.map(
      (c) => `${c.params?.type}:${c.params?.key}:${c.params?.modifiers ?? 0}`
    );
    expect(types).toEqual(["keyDown:Control:2", "keyDown:z:2", "keyUp:z:2", "keyUp:Control:0"]);
  });
});
