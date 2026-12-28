/* eslint-disable @typescript-eslint/no-explicit-any */
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";

// Same constructor plugin/src/main/runScript.ts uses for run_script bodies.
const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor as new (
  figmaArg: string,
  argsArg: string,
  code: string
) => (figma: unknown, args: Record<string, unknown>) => Promise<unknown>;

const RECIPE_DIR = path.resolve(import.meta.dir, "../../skills/figma-bridge/recipes");
const RECIPE_FILES = [
  "free-space.js",
  "audit-tokens.js",
  "a11y-contrast.js",
  "tidy-canvas.js",
  "find-repeated.js",
  "set-text-ranges.js",
  "boolean-shapes.js",
];

const loadRecipe = (file: string) => readFileSync(path.join(RECIPE_DIR, file), "utf8");

const runRecipe = async (
  file: string,
  figma: FakeFigma,
  args: Record<string, unknown> = {}
): Promise<Record<string, any>> => {
  const code = loadRecipe(file);
  // None of these recipes deletes nodes, so none may trip run_script's .remove guard.
  expect(/\.remove\s*(?:\?\.)?\s*\(/.test(code)).toBe(false);
  const result = await new AsyncFunction("figma", "args", code)(figma, args);
  const serialized = JSON.stringify(result, (_k, value: unknown) => {
    if (typeof value === "symbol") throw new TypeError("symbol leaked into result");
    return value;
  });
  expect(serialized).toBeDefined();
  return JSON.parse(serialized as string);
};

type FNode = Record<string, any> & { id: string; type: string; children: FNode[]; parent?: FNode };

interface FakeFigma {
  editorType: string;
  mixed: symbol;
  root: { children: FNode[] };
  currentPage: FNode;
  getNodeByIdAsync: (id: string) => Promise<FNode | null>;
  loadFontAsync: (font: unknown) => Promise<void>;
  union?: (nodes: FNode[], parent: FNode) => FNode;
  subtract?: (nodes: FNode[], parent: FNode) => FNode;
  intersect?: (nodes: FNode[], parent: FNode) => FNode;
  exclude?: (nodes: FNode[], parent: FNode) => FNode;
  loadedFonts?: unknown[];
}

const makeNode = (id: string, type: string, props: Record<string, unknown> = {}): FNode => {
  const { children: childList, ...rest } = props;
  const node: FNode = {
    name: type,
    visible: true,
    x: 0,
    y: 0,
    width: 100,
    height: 100,
    ...rest,
    id,
    type,
    children: [],
  };
  node.appendChild = (child: FNode) => {
    if (child.parent) {
      child.parent.children = child.parent.children.filter((c) => c !== child);
    }
    child.parent = node;
    node.children.push(child);
  };
  for (const child of (childList as FNode[]) ?? []) node.appendChild(child);
  return node;
};

const makeFigma = (pages: FNode[], current = pages[0]): FakeFigma => {
  const byId = new Map<string, FNode>();
  const index = (n: FNode) => {
    byId.set(n.id, n);
    for (const c of n.children) index(c);
  };
  for (const p of pages) index(p);

  const figma: FakeFigma = {
    editorType: "figma",
    mixed: Symbol("mixed"),
    root: { children: pages },
    currentPage: current,
    getNodeByIdAsync: async (id: string) => byId.get(id) ?? null,
    loadFontAsync: async (font: unknown) => {
      figma.loadedFonts?.push(font);
    },
    loadedFonts: [],
  };
  return figma;
};

const solid = (hex: string, opacity?: number) => {
  const v = parseInt(hex.replace("#", ""), 16);
  return {
    type: "SOLID",
    color: { r: ((v >> 16) & 255) / 255, g: ((v >> 8) & 255) / 255, b: (v & 255) / 255 },
    ...(opacity !== undefined ? { opacity } : {}),
  };
};

test("all 7 recipe files run under both AsyncFunction and new Function, never trip .remove guard", async () => {
  const figma = makeFigma([makeNode("0:1", "PAGE", { name: "P" })]);
  for (const file of RECIPE_FILES) {
    const code = loadRecipe(file);
    expect(code.length).toBeGreaterThan(100);
    expect(/\.remove\s*(?:\?\.)?\s*\(/.test(code)).toBe(false);
    // Wrapper form `return (async () => { ... })();` also runs under plain new Function:
    // its Promise return resolves to the recipe result (rejects on expected missing-arg throws).
    const out = await Promise.resolve(new Function("figma", "args", code)(figma, {})).catch(
      (e: unknown) => e
    );
    if (
      ["free-space.js", "audit-tokens.js", "a11y-contrast.js", "find-repeated.js"].includes(file)
    ) {
      expect(out).not.toBeInstanceOf(Error);
    } else {
      expect(out).toBeInstanceOf(Error);
    }
  }
});

// ---------------------------------------------------------------------------
// free-space.js
// ---------------------------------------------------------------------------

test("free-space: empty page returns 0,0 and bounds 0", async () => {
  const page = makeNode("0:1", "PAGE", { name: "Start" });
  const res = await runRecipe("free-space.js", makeFigma([page]));
  expect(res).toEqual({
    x: 0,
    y: 0,
    width: 1200,
    height: 800,
    pageBounds: { x: 0, y: 0, width: 0, height: 0 },
    pageId: "0:1",
    pageName: "Start",
  });
});

test("free-space: places right of maximum right edge at min top y", async () => {
  const page = makeNode("0:1", "PAGE", {
    name: "P",
    children: [
      makeNode("1:1", "FRAME", { x: 100, y: 200, width: 400, height: 300 }),
      makeNode("1:2", "FRAME", { x: -50, y: -100, width: 600, height: 250 }),
      makeNode("1:3", "FRAME", { x: 800, y: 500, width: 300, height: 100 }),
    ],
  });
  const res = await runRecipe("free-space.js", makeFigma([page]), { width: 1000, gap: 150 });
  expect(res.x).toBe(1250);
  expect(res.y).toBe(-100);
  expect(res.pageBounds).toEqual({ x: -50, y: -100, width: 1150, height: 700 });
});

test("free-space: anchorId places right or below anchor and resolves page by name", async () => {
  const p1 = makeNode("0:1", "PAGE", { name: "First" });
  const anchor = makeNode("2:2", "FRAME", { x: 500, y: 120, width: 640, height: 480 });
  const p2 = makeNode("0:2", "PAGE", { name: "Second", children: [anchor] });
  const figma = makeFigma([p1, p2]);

  const right = await runRecipe("free-space.js", figma, { anchorId: "2:2", gap: 100 });
  expect(right).toMatchObject({ x: 1240, y: 120, pageId: "0:2", direction: "right" });

  const below = await runRecipe("free-space.js", figma, {
    anchorId: "2:2",
    gap: 60,
    direction: "below",
    page: "Second",
  });
  expect(below).toMatchObject({ x: 500, y: 660, pageId: "0:2", direction: "below" });

  await expect(runRecipe("free-space.js", figma, { anchorId: "9:9" })).rejects.toThrow(
    /anchor node not found/
  );
  await expect(runRecipe("free-space.js", figma, { page: "Nope" })).rejects.toThrow(
    /page not found/
  );
});

// ---------------------------------------------------------------------------
// audit-tokens.js
// ---------------------------------------------------------------------------

test("audit-tokens: ignores variable-bound and style-bound paints, flags hardcoded, defaults, grid, detached", async () => {
  const varAlias = { type: "VARIABLE_ALIAS", id: "var:1" };
  const detached = makeNode("1:5", "INSTANCE", { name: "Detached" });
  Object.defineProperty(detached, "mainComponent", { get: () => null });
  const unknown = makeNode("1:6", "INSTANCE", { name: "Stale" });
  Object.defineProperty(unknown, "mainComponent", {
    get() {
      throw new Error("not loaded");
    },
  });
  const inner = makeNode("1:2", "FRAME", {
    name: "Bound card",
    layoutMode: "HORIZONTAL",
    itemSpacing: 8,
    fills: [{ ...solid("000000"), boundVariables: { color: varAlias } }],
    boundVariables: { fills: [varAlias] },
    children: [
      makeNode("1:3", "RECTANGLE", {
        name: "Style rect",
        fillStyleId: "S:abc",
        fills: [solid("123456")],
      }),
      makeNode("1:4", "RECTANGLE", {
        name: "Paint-bound rect",
        fills: [{ ...solid("ABCDEF"), boundVariables: { color: varAlias } }],
      }),
    ],
  });
  const frame = makeNode("1:1", "FRAME", {
    name: "Frame 12",
    layoutMode: "VERTICAL",
    itemSpacing: 13,
    paddingLeft: 16,
    paddingTop: 5,
    fills: [solid("FFFFFF")],
    strokes: [{ ...solid("FF0000"), visible: false }],
    children: [
      inner,
      detached,
      unknown,
      makeNode("1:7", "FRAME", {
        name: "Hidden",
        visible: false,
        layoutMode: "HORIZONTAL",
        itemSpacing: 3,
      }),
      // Subtree inside an INSTANCE must not be scanned for component tokens.
      makeNode("1:8", "INSTANCE", {
        name: "Clean instance",
        mainComponent: { id: "comp:1" },
        fills: [],
        children: [
          makeNode("1:9", "RECTANGLE", { name: "Rectangle 99", fills: [solid("FF00FF")] }),
        ],
      }),
    ],
  });
  const rootFrame = makeNode("10:1", "FRAME", { name: "Wrapper", fills: [], children: [frame] });
  const page = makeNode("0:1", "PAGE", { children: [rootFrame] });

  const res = await runRecipe("audit-tokens.js", makeFigma([page]), { rootId: "10:1" });
  expect(res.scannedCount).toBe(8);
  expect(res.hardcodedFills.count).toBe(1);
  expect(res.hardcodedFills.examples[0].id).toBe("1:1");
  expect(res.hardcodedStrokes.count).toBe(0);
  expect(res.defaultNames.count).toBe(1);
  expect(res.defaultNames.examples[0].id).toBe("1:1");
  expect(res.offGridSpacing.count).toBe(1);
  expect(res.offGridSpacing.examples[0].detail).toContain("itemSpacing=13");
  expect(res.offGridSpacing.examples[0].detail).not.toContain("paddingLeft");
  expect(res.detachedInstances.count).toBe(1);
  expect(res.unknownMainComponent.count).toBe(1);
  expect(res.unknownMainComponent.examples[0].detail).toContain("not loaded");

  const withHidden = await runRecipe("audit-tokens.js", makeFigma([page]), {
    rootId: "10:1",
    includeHidden: true,
  });
  expect(withHidden.scannedCount).toBe(9);
  expect(withHidden.offGridSpacing.count).toBe(2);

  await expect(
    runRecipe("audit-tokens.js", makeFigma([page]), { rootId: "404:1" })
  ).rejects.toThrow(/root node not found/);
});

// ---------------------------------------------------------------------------
// a11y-contrast.js
// ---------------------------------------------------------------------------

test("a11y-contrast: computes WCAG ratios, large-text threshold, alpha compositing and unverified cases", async () => {
  const frame = makeNode("2:1", "FRAME", {
    name: "Card",
    fills: [solid("FFFFFF")],
    children: [
      makeNode("3:1", "TEXT", {
        name: "Dark text",
        characters: "Hello contrast world",
        fontSize: 14,
        fontName: { family: "Inter", style: "Regular" },
        fills: [solid("000000")],
      }),
      makeNode("3:2", "TEXT", {
        name: "Grey small",
        characters: "Secondary",
        fontSize: 16,
        fills: [solid("777777")],
      }),
      makeNode("3:3", "TEXT", {
        name: "Grey large",
        characters: "Big title",
        fontSize: 24,
        fills: [solid("777777")],
      }),
      makeNode("3:4", "TEXT", {
        name: "Bold 19",
        characters: "SemiBold",
        fontSize: 19,
        fontName: { family: "Inter", style: "Bold" },
        fills: [solid("777777")],
      }),
      makeNode("3:5", "TEXT", {
        name: "Transparent fill",
        characters: "Alpha text",
        fontSize: 14,
        fills: [solid("FFFFFF", 0.5)],
      }),
      makeNode("3:6", "TEXT", {
        name: "Gradient text",
        characters: "Gradient",
        fontSize: 14,
        fills: [{ type: "GRADIENT_LINEAR" }],
      }),
      makeNode("3:7", "TEXT", {
        name: "Mixed size",
        characters: "Mixed",
        fontSize: Symbol("mixed"),
        fills: [solid("000000")],
      }),
    ],
  });
  const gradBg = makeNode("2:2", "FRAME", {
    name: "Gradient bg",
    fills: [{ type: "GRADIENT_LINEAR" }],
    children: [
      makeNode("3:8", "TEXT", {
        name: "On gradient",
        characters: "Bg",
        fontSize: 14,
        fills: [solid("000000")],
      }),
    ],
  });
  const page = makeNode("0:1", "PAGE", { children: [frame, gradBg] });

  const res = await runRecipe("a11y-contrast.js", makeFigma([page]), { rootId: "0:1" });
  expect(res.checkedCount).toBe(8);
  // Black on white passes (21:1); #777 on white is 4.48 -> fails normal (4.5) but passes large (3.0) and bold 19px.
  expect(res.passCount).toBe(3);
  expect(res.failCount).toBe(2); // Grey small and Transparent fill
  expect(res.failures.map((f: any) => f.id)).toEqual(["3:2", "3:5"]);
  expect(res.failures[0]).toMatchObject({
    id: "3:2",
    ratio: 4.48,
    minRatio: 4.5,
    foregroundHex: "#777777",
    backgroundHex: "#FFFFFF",
  });
  expect(res.failures[0].text).toHaveLength(9);
  expect(res.unverifiedCount).toBe(3);
  expect(Object.keys(res.unverifiedReasons).length).toBeGreaterThanOrEqual(3);
});

test("a11y-contrast: caps failures at 30 and composites translucent background paints over white", async () => {
  const many = Array.from({ length: 45 }, (_, i) =>
    makeNode("t:" + i, "TEXT", { characters: "Text " + i, fontSize: 12, fills: [solid("FFFFFF")] })
  );
  const bg = makeNode("2:1", "FRAME", {
    fills: [solid("000000", 0.2)], // 0.2 black over white = 0.8 grey (#CCCCCC)
    children: many,
  });
  const page = makeNode("0:1", "PAGE", { children: [bg] });
  const res = await runRecipe("a11y-contrast.js", makeFigma([page]), { maxDepth: 1 });
  // maxDepth 1: children of rootFrame are visited; here root is page so bg's children at depth 2 are cut off.
  expect(res.checkedCount).toBe(0);
  const full = await runRecipe("a11y-contrast.js", makeFigma([page]), { maxDepth: 2 });
  expect(full.checkedCount).toBe(45);
  expect(full.failCount).toBe(45);
  expect(full.failures).toHaveLength(30);
  expect(full.failures[0].backgroundHex).toBe("#CCCCCC");
});

// ---------------------------------------------------------------------------
// tidy-canvas.js
// ---------------------------------------------------------------------------

test("tidy-canvas: arranges given ids into non-overlapping grid rows respecting columnWidth and skips locked", async () => {
  const nodes = [
    makeNode("1", "FRAME", { width: 600, height: 100, x: 5, y: 40 }),
    makeNode("2", "FRAME", { width: 600, height: 120, x: 5, y: 400 }),
    makeNode("3", "FRAME", { width: 600, height: 80, x: 5, y: 900 }),
    makeNode("4", "FRAME", { width: 600, height: 50, locked: true, x: 999, y: 999 }),
  ];
  const page = makeNode("0:1", "PAGE", {
    children: [...nodes, makeNode("s", "SECTION", { name: "Keep me" })],
  });
  const figma = makeFigma([page]);

  const res = await runRecipe("tidy-canvas.js", figma, {
    ids: ["1", "2", "3", "4"],
    mode: "grid",
    gap: 20,
    columnWidth: 1300, // fits one 600px card plus start of next? 600+20+600 = 1220 <= 1300 -> 2 per row
  });
  expect(res.movedCount).toBe(3);
  expect(res.skippedLocked).toEqual(["4"]);
  expect(res.placements).toEqual([
    { id: "1", x: 5, y: 40 },
    { id: "2", x: 625, y: 40 },
    { id: "3", x: 5, y: 180 }, // row 0 height 120 + gap 20
  ]);
  expect(nodes[3].x).toBe(999);
  expect(res.bounds).toEqual({ x: 5, y: 40, width: 1220, height: 220 });

  await runRecipe("tidy-canvas.js", figma, {
    ids: ["1", "2"],
    mode: "column",
    gap: 30,
  });
  expect(nodes[0].y).toBe(40);
  expect(nodes[1].y).toBe(40 + 100 + 30);
});

test("tidy-canvas: default page mode excludes SECTION nodes, supports originId, refuses unscoped runs", async () => {
  const a = makeNode("1", "FRAME", { width: 200, height: 100, x: 300, y: 500 });
  const b = makeNode("2", "FRAME", { width: 200, height: 100, x: 800, y: 900 });
  const sec = makeNode("s", "SECTION", { x: 0, y: 0, width: 1000, height: 1000 });
  const page = makeNode("0:1", "PAGE", { name: "Board", children: [a, b, sec] });
  const figma = makeFigma([page]);

  await expect(runRecipe("tidy-canvas.js", figma, {})).rejects.toThrow(/pass `ids`/);
  const res = await runRecipe("tidy-canvas.js", figma, {
    page: "Board",
    mode: "row",
    gap: 50,
    originId: "1",
  });
  expect(res.movedCount).toBe(2);
  expect(b.x).toBe(300 + 200 + 50);
  expect(sec.x).toBe(0);
  expect(res.bounds.width).toBe(450);

  await expect(runRecipe("tidy-canvas.js", figma, { ids: ["missing"] })).rejects.toThrow(
    /node not found: missing/
  );
});

// ---------------------------------------------------------------------------
// find-repeated.js
// ---------------------------------------------------------------------------

const makeCard = (id: string, label: string) =>
  makeNode(id, "FRAME", {
    name: "Card " + id,
    width: 320,
    height: 180,
    children: [
      makeNode(id + ":a", "TEXT", { characters: label, fontSize: 20 }),
      makeNode(id + ":b", "RECTANGLE", { width: 40, height: 40 }),
    ],
  });

test("find-repeated: groups structurally similar FRAME/GROUP subtrees ignoring text, caps output and respects minCount", async () => {
  const cards = Array.from({ length: 25 }, (_, i) => makeCard("c" + i, "Label " + i));
  const uniques = [
    makeNode("u1", "FRAME", { width: 100, height: 100, children: [makeNode("u1a", "RECTANGLE")] }),
    makeNode("u2", "FRAME", { width: 700, height: 300, children: [makeNode("u2a", "ELLIPSE")] }),
  ];
  const page = makeNode("0:1", "PAGE", { children: [...cards, ...uniques] });
  const res = await runRecipe("find-repeated.js", makeFigma([page]), { minCount: 3 });

  expect(res.totalGroups).toBe(1);
  expect(res.truncated).toBe(false);
  expect(res.groups).toHaveLength(1);
  expect(res.groups[0].count).toBe(25);
  expect(res.groups[0].nodeIds).toHaveLength(5);
  expect(res.groups[0].sampleSizes[0]).toBe("320x180");
  expect(res.groups[0].signatureSummary).not.toContain("Label");

  const minThirty = await runRecipe("find-repeated.js", makeFigma([page]), { minCount: 30 });
  expect(minThirty.totalGroups).toBe(0);
});

// ---------------------------------------------------------------------------
// set-text-ranges.js
// ---------------------------------------------------------------------------

test("set-text-ranges: loads existing and target fonts, applies font/size/fills/lineHeight per range", async () => {
  const calls: Array<{ method: string; args: unknown[] }> = [];
  const text = makeNode("5:1", "TEXT", {
    characters: "Hello world",
    getRangeAllFontNames: (s: number, e: number) =>
      [
        { family: "Inter", style: "Regular" },
        { family: "Inter", style: "Bold" },
        { family: "Inter", style: "Regular" },
      ].filter((_f, i) => (i < 2 ? s === 0 && e === 11 : false)),
    getRangeFontName: (_s: number, _e: number) => ({ family: "Inter", style: "Regular" }),
    setRangeFontName: (...a: unknown[]) => calls.push({ method: "fontName", args: a }),
    setRangeFontSize: (...a: unknown[]) => calls.push({ method: "fontSize", args: a }),
    setRangeFills: (...a: unknown[]) => calls.push({ method: "fills", args: a }),
    setRangeLineHeight: (...a: unknown[]) => calls.push({ method: "lineHeight", args: a }),
  });
  const figma = makeFigma([makeNode("0:1", "PAGE", { children: [text] })]);

  const res = await runRecipe("set-text-ranges.js", figma, {
    nodeId: "5:1",
    ranges: [
      {
        start: 0,
        end: 5,
        fontFamily: "Roboto",
        fontStyle: "Bold",
        fontSize: 20,
        hex: "#FF8000",
        lineHeightPx: 28,
      },
      { start: 6, fontStyle: "Bold" },
    ],
  });

  expect(res).toEqual({ nodeId: "5:1", updatedRanges: 2, characters: 11 });
  const loaded = figma.loadedFonts as Array<{ family: string; style: string }>;
  expect(loaded.map((f) => f.family + " " + f.style)).toContain("Inter Regular");
  expect(loaded.map((f) => f.family + " " + f.style)).toContain("Inter Bold");
  expect(loaded.map((f) => f.family + " " + f.style)).toContain("Roboto Bold");

  const fillsCall = calls.find((c) => c.method === "fills");
  expect((fillsCall?.args[2] as any)[0].color).toEqual({ r: 1, g: 128 / 255, b: 0 });
  expect(calls.find((c) => c.method === "lineHeight")?.args).toEqual([
    0,
    5,
    { unit: "PIXELS", value: 28 },
  ]);
  expect(calls.filter((c) => c.method === "fontSize")).toHaveLength(1);
});

test("set-text-ranges: rejects missing node, non-text node, out-of-bounds ranges and bad hex", async () => {
  const text = makeNode("5:1", "TEXT", {
    characters: "abc",
    getRangeAllFontNames: () => [{ family: "Inter", style: "Regular" }],
  });
  const rect = makeNode("5:2", "RECTANGLE");
  const figma = makeFigma([makeNode("0:1", "PAGE", { children: [text, rect] })]);

  await expect(
    runRecipe("set-text-ranges.js", figma, { nodeId: "x", ranges: [{ start: 0 }] })
  ).rejects.toThrow(/node not found/);
  await expect(
    runRecipe("set-text-ranges.js", figma, { nodeId: "5:2", ranges: [{ start: 0 }] })
  ).rejects.toThrow(/expected TEXT/);
  await expect(
    runRecipe("set-text-ranges.js", figma, { nodeId: "5:1", ranges: [{ start: 2, end: 9 }] })
  ).rejects.toThrow(/out of bounds/);
  await expect(
    runRecipe("set-text-ranges.js", figma, {
      nodeId: "5:1",
      ranges: [{ start: 0, end: 1, hex: "bad" }],
    })
  ).rejects.toThrow(/invalid hex/);
});

// ---------------------------------------------------------------------------
// boolean-shapes.js
// ---------------------------------------------------------------------------

const setupBooleanFigma = () => {
  const page = makeNode("0:1", "PAGE");
  const frame = makeNode("10:1", "FRAME", { width: 500, height: 500 });
  page.appendChild(frame);
  const r1 = makeNode("1:1", "RECTANGLE", { x: 10, y: 20, width: 100, height: 100 });
  const r2 = makeNode("1:2", "RECTANGLE", { x: 60, y: 50, width: 100, height: 100 });
  frame.appendChild(r1);
  frame.appendChild(r2);
  const other = makeNode("20:1", "FRAME", { width: 800, height: 800 });
  page.appendChild(other);
  const figma = makeFigma([page]);

  const runBool = (op: string) => (nodes: FNode[], parent: FNode) => {
    const group = makeNode("30:" + op, "BOOLEAN_OPERATION", {
      name: "Boolean",
      operation: op,
      width: nodes[0].width,
      height: nodes[0].height,
    });
    parent.appendChild(group);
    for (const n of nodes) group.appendChild(n);
    return group;
  };
  figma.union = runBool("UNION");
  figma.subtract = runBool("SUBTRACT");
  figma.intersect = runBool("INTERSECT");
  figma.exclude = runBool("EXCLUDE");
  return { figma, frame, other, r1, r2 };
};

test("boolean-shapes: runs union and reparents shapes into parentId target when given", async () => {
  const { figma, other } = setupBooleanFigma();
  const res = await runRecipe("boolean-shapes.js", figma, {
    nodeIds: ["1:1", "1:2"],
    operation: "UNION",
    parentId: "20:1",
    name: "Merged",
  });
  expect(res).toEqual({
    id: "30:UNION",
    name: "Merged",
    type: "BOOLEAN_OPERATION",
    width: 100,
    height: 100,
    childCount: 2,
  });
  expect(other.children).toHaveLength(1);
  expect(other.children[0].id).toBe("30:UNION");
  expect(other.children[0].children.map((n) => n.id)).toEqual(["1:1", "1:2"]);
});

test("boolean-shapes: validates node count, duplicates, unknown ids, missing parent and bad operation", async () => {
  const { figma, other } = setupBooleanFigma();
  await expect(
    runRecipe("boolean-shapes.js", figma, { nodeIds: ["1:1"], operation: "UNION" })
  ).rejects.toThrow(/at least 2/);
  await expect(
    runRecipe("boolean-shapes.js", figma, { nodeIds: ["1:1", "1:1"], operation: "UNION" })
  ).rejects.toThrow(/duplicates/);
  await expect(
    runRecipe("boolean-shapes.js", figma, { nodeIds: ["1:1", "9:9"], operation: "UNION" })
  ).rejects.toThrow(/node not found/);
  await expect(
    runRecipe("boolean-shapes.js", figma, { nodeIds: ["1:1", "1:2"], operation: "MERGE" })
  ).rejects.toThrow(/operation must be/);
  await expect(
    runRecipe("boolean-shapes.js", figma, {
      nodeIds: ["1:1", "1:2"],
      operation: "SUBTRACT",
      parentId: other.id + "9",
    })
  ).rejects.toThrow(/parentId not found/);
});
