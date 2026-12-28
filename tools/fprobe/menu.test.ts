import { describe, expect, it } from "bun:test";
import { buildFindMenuItemScript, runMenuPath, stripIconPrefix } from "./menu.ts";
import type { CdpSession } from "./types.ts";

interface FakeMenuItem {
  label: string;
  isSubmenu?: boolean;
}

function fakeMenuSession(
  visibleByCall: FakeMenuItem[][],
  opts?: { onMouse?: (params: Record<string, unknown>) => void; advanceOnNewStep?: boolean }
): CdpSession & {
  mouse: Array<Record<string, unknown>>;
  keys: Array<Record<string, unknown>>;
  evals: string[];
} {
  const mouse: Array<Record<string, unknown>> = [];
  const keys: Array<Record<string, unknown>> = [];
  const evals: string[] = [];
  let evalCount = 0;
  let lastWanted: string | undefined;
  return {
    mouse,
    keys,
    evals,
    send: async (method, params) => {
      if (method === "Input.dispatchMouseEvent") {
        mouse.push(params ?? {});
        opts?.onMouse?.(params ?? {});
      }
      if (method === "Input.dispatchKeyEvent") keys.push(params ?? {});
      return {};
    },
    evaluate: async (expr) => {
      evals.push(expr);
      // Non-menu expressions (treeSnapshot on failure path) return a small stub list.
      if (!expr.includes('role="menuitemcheckbox"')) {
        return [{ depth: 0, role: "menu", cleanText: "Open menu", visible: true }];
      }
      const labelMatch = expr.match(/\{\s*"target"\s*:\s*("(?:[^"\\]|\\.)*")\s*\}\)$/);
      const wanted = labelMatch ? String(JSON.parse(labelMatch[1])).toLowerCase() : "";
      // Advance the stage once per new top-level step lookup (not per lookahead probe).
      if (opts?.advanceOnNewStep && wanted !== lastWanted) {
        if (lastWanted !== undefined) evalCount++;
        lastWanted = wanted;
      }
      const items = visibleByCall[Math.min(evalCount, visibleByCall.length - 1)] ?? [];
      const strip = (s: string) =>
        s
          .replace(/^[^\p{L}\p{N}]+/u, "")
          .replace(/\s+/g, " ")
          .trim()
          .slice(0, 80);
      const candidates = items.map((it) => strip(it.label));
      const foundItem = items.find((it) => strip(it.label).toLowerCase() === wanted);
      if (!foundItem) return { found: false, isSubmenu: false, matchedLabel: "", candidates };
      return {
        found: true,
        selector: "#item-" + wanted,
        rect: { x: 100, y: 50, w: 160, h: 32 },
        isSubmenu: !!foundItem.isSubmenu,
        matchedLabel: strip(foundItem.label),
        candidates,
        inMenu: true,
      };
    },
    close: () => {},
  };
}

const noSleep = async () => {};

describe("stripIconPrefix", () => {
  it("strips leading non-letter/non-number glyphs, collapses whitespace, keeps CJK", () => {
    expect(stripIconPrefix("⚠  Figma MCP Bridge")).toBe("Figma MCP Bridge");
    expect(stripIconPrefix("  Plugins")).toBe("Plugins");
    expect(stripIconPrefix("→  插件 菜单")).toBe("插件 菜单");
  });
});

describe("runMenuPath", () => {
  it("dry-run matches icon-prefixed labels and dispatches zero input events", async () => {
    const s = fakeMenuSession([
      [
        { label: "≡ Main menu", isSubmenu: true },
        { label: "⚠  Plugins", isSubmenu: true },
        { label: "Development" },
        { label: "Figma MCP Bridge" },
      ],
    ]);
    const res = await runMenuPath({
      tabSession: s,
      path: ["Main menu", "Plugins", "Development", "Figma MCP Bridge"],
      dryRun: true,
      sleep: noSleep,
    });
    expect(res.ok).toBe(true);
    expect(res.steps).toEqual([
      { label: "Main menu", matched: "Main menu", action: "dry-run" },
      { label: "Plugins", matched: "Plugins", action: "dry-run" },
      { label: "Development", matched: "Development", action: "dry-run" },
      { label: "Figma MCP Bridge", matched: "Figma MCP Bridge", action: "dry-run" },
    ]);
    expect(s.mouse.length).toBe(0);
    expect(s.keys.length).toBe(0);
    expect(buildFindMenuItemScript("Plugins")).toContain('"target":"plugins"');
  });

  it("hovers submenus with mouseMoved and clicks the leaf with press/release only (no DOM .click())", async () => {
    const s = fakeMenuSession(
      [
        [
          { label: "Main menu", isSubmenu: true },
          { label: "Plugins", isSubmenu: true },
          { label: "Development", isSubmenu: true },
          { label: "Figma MCP Bridge" },
        ],
        [
          { label: "Plugins", isSubmenu: true },
          { label: "Development", isSubmenu: true },
          { label: "Figma MCP Bridge" },
        ],
        [{ label: "Development", isSubmenu: true }, { label: "Figma MCP Bridge" }],
      ],
      { advanceOnNewStep: true }
    );
    const res = await runMenuPath({
      tabSession: s,
      path: ["Main menu", "Plugins", "Development", "Figma MCP Bridge"],
      sleep: noSleep,
    });
    expect(res.ok).toBe(true);
    expect(res.steps.map((x) => x.action)).toEqual(["hover", "hover", "hover", "click"]);
    const types = s.mouse.map((m) => m.type);
    expect(types).toEqual([
      "mouseMoved",
      "mouseMoved",
      "mouseMoved",
      "mousePressed",
      "mouseReleased",
    ]);
    for (const expr of s.evals) {
      expect(expr.includes(".click(")).toBe(false);
    }
  });

  it("clicks a single leaf step directly with mousePressed + mouseReleased", async () => {
    const s = fakeMenuSession([[{ label: "Plugins" }]]);
    const res = await runMenuPath({
      tabSession: s,
      path: ["Plugins"],
      sleep: noSleep,
    });
    expect(res.steps).toEqual([{ label: "Plugins", matched: "Plugins", action: "click" }]);
    expect(s.mouse.map((m) => m.type)).toEqual(["mousePressed", "mouseReleased"]);
  });

  it("on submenu hover, sends ArrowRight if next item is not yet visible and proceeds once revealed", async () => {
    let developmentVisible = false;
    const s = fakeMenuSession([], {
      onMouse: (p) => {
        if (p.type === "mouseMoved") developmentVisible = false;
      },
    });
    // Replace evaluate with stateful scripted responses.
    let stage = 0;
    const origSend = s.send;
    let arrowSent = false;
    s.send = async (method, params) => {
      if (
        method === "Input.dispatchKeyEvent" &&
        params?.type === "keyDown" &&
        params?.key === "ArrowRight"
      ) {
        arrowSent = true;
        developmentVisible = true;
      }
      return origSend(method, params);
    };
    s.evaluate = async (expr) => {
      if (!expr.includes('role="menuitemcheckbox"')) return [];
      stage++;
      const items: Array<{ label: string; isSubmenu?: boolean }> =
        stage === 1
          ? [{ label: "Plugins", isSubmenu: true }]
          : developmentVisible
            ? [{ label: "Development" }]
            : [{ label: "Other item" }];
      const target = (JSON.parse(expr.slice(expr.lastIndexOf("({") + 1, -1)) as { target: string })
        .target;
      const found = items.find((i) => i.label.toLowerCase() === target.toLowerCase());
      return found
        ? {
            found: true,
            selector: "#x",
            rect: { x: 10, y: 10, w: 50, h: 20 },
            isSubmenu: !!found.isSubmenu,
            matchedLabel: found.label,
            candidates: [],
          }
        : {
            found: false,
            isSubmenu: false,
            matchedLabel: "",
            candidates: items.map((i) => i.label),
          };
    };
    const res = await runMenuPath({
      tabSession: s,
      path: ["Plugins", "Development"],
      sleep: noSleep,
    });
    expect(res.ok).toBe(true);
    expect(arrowSent).toBe(true);
  });

  it("calls onFailureSnapshot and includes visible candidates and tree context on failure", async () => {
    const reasons: string[] = [];
    const s = fakeMenuSession([[{ label: "Other" }]]);
    await expect(
      runMenuPath({
        tabSession: s,
        path: ["Missing Menu"],
        sleep: noSleep,
        onFailureSnapshot: async (r) => {
          reasons.push(r);
        },
      })
    ).rejects.toThrow(/Missing Menu/);
    expect(reasons.length).toBe(1);
    expect(s.mouse.length).toBe(0);
  });
});

describe("menubar trigger handling", () => {
  it("clicks a native <button> Main menu trigger instead of only hovering it", async () => {
    let menuOpen = false;
    const mouse: Array<Record<string, unknown>> = [];
    const s: CdpSession = {
      send: async (method, params) => {
        if (method === "Input.dispatchMouseEvent") {
          mouse.push(params ?? {});
          if (params?.type === "mouseReleased") menuOpen = true;
        }
        return {};
      },
      evaluate: async (expr) => {
        if (!expr.includes('role="menuitemcheckbox"')) return [];
        const target = (
          JSON.parse(expr.slice(expr.lastIndexOf("({") + 1, -1)) as { target: string }
        ).target;
        if (target === "main menu") {
          return {
            found: true,
            selector: "#mm",
            rect: { x: 10, y: 10, w: 30, h: 30 },
            isSubmenu: true,
            matchedLabel: "Main menu",
            candidates: [],
            inMenu: false,
            nativeButton: true,
          };
        }
        if (target === "file" && menuOpen) {
          return {
            found: true,
            selector: "#f",
            rect: { x: 10, y: 50, w: 200, h: 24 },
            isSubmenu: true,
            matchedLabel: "File",
            candidates: [],
            inMenu: true,
            nativeButton: false,
          };
        }
        if (target === "new design" && menuOpen) {
          return {
            found: true,
            selector: "#nd",
            rect: { x: 230, y: 50, w: 180, h: 24 },
            isSubmenu: false,
            matchedLabel: "New design",
            candidates: [],
            inMenu: true,
            nativeButton: false,
          };
        }
        return { found: false, isSubmenu: false, matchedLabel: "", candidates: [] };
      },
      close: () => {},
    };
    const res = await runMenuPath({
      tabSession: s,
      path: ["Main menu", "File", "New design"],
      sleep: noSleep,
    });
    expect(res.ok).toBe(true);
    expect(res.steps.map((x) => `${x.label}:${x.action}`)).toEqual([
      "Main menu:click",
      "File:hover",
      "New design:click",
    ]);
  });
});
