import { afterEach, beforeEach, expect, test } from "bun:test";
import { setAutoLayout } from "./autoLayout";

type FakeTrack = { type: "FLEX" | "FIXED" | "HUG"; value?: number };

type FakeNode = {
  id: string;
  type: string;
  name: string;
  layoutMode: "NONE" | "HORIZONTAL" | "VERTICAL" | "GRID";
  itemSpacing: number;
  counterAxisSpacing: number;
  gridRowCount: number;
  gridColumnCount: number;
  gridRowGap: number;
  gridColumnGap: number;
  gridAutoTracks: "NONE" | "ROWS";
  gridRowSizes: FakeTrack[];
  gridColumnSizes: FakeTrack[];
};

let node: FakeNode;
const writes: string[] = [];

function trackedTrack(t: FakeTrack): FakeTrack {
  // Figma's GridTrackSize properties are non-configurable host accessors: `delete` throws.
  const obj: FakeTrack = { ...t };
  Object.defineProperties(obj, {
    type: { value: t.type, writable: true, configurable: false, enumerable: true },
    ...(t.value !== undefined
      ? { value: { value: t.value, writable: true, configurable: false, enumerable: true } }
      : {}),
  });
  return new Proxy(obj, {
    set(obj, prop, value) {
      writes.push(`track.${String(prop)}=${JSON.stringify(value)}`);
      (obj as Record<string, unknown>)[String(prop)] = value;
      return true;
    },
  });
}

function makeNode(overrides: Partial<FakeNode> = {}): FakeNode {
  const base: FakeNode = {
    id: "1:1",
    type: "FRAME",
    name: "Frame",
    layoutMode: "NONE",
    itemSpacing: 7,
    counterAxisSpacing: 9,
    gridRowCount: 1,
    gridColumnCount: 1,
    gridRowGap: 0,
    gridColumnGap: 0,
    gridAutoTracks: "NONE",
    gridRowSizes: [trackedTrack({ type: "FLEX", value: 1 })],
    gridColumnSizes: [trackedTrack({ type: "FLEX", value: 1 })],
  };
  const target = { ...base, ...overrides };
  return new Proxy(target, {
    set(obj, prop, value) {
      const key = String(prop);
      if (key === "gridRowCount" && obj.gridAutoTracks === "ROWS") {
        throw new Error("Cannot set gridRowCount when gridAutoTracks is ROWS");
      }
      if (key === "gridRowSizes" && obj.gridAutoTracks === "ROWS") {
        throw new Error("Cannot set gridRowSizes when gridAutoTracks is ROWS");
      }
      if (key === "gridRowCount") {
        const count = value as number;
        while (obj.gridRowSizes.length < count)
          obj.gridRowSizes.push(trackedTrack({ type: "FLEX", value: 1 }));
        obj.gridRowSizes.length = count;
      }
      if (key === "gridColumnCount") {
        const count = value as number;
        while (obj.gridColumnSizes.length < count)
          obj.gridColumnSizes.push(trackedTrack({ type: "FLEX", value: 1 }));
        obj.gridColumnSizes.length = count;
      }
      writes.push(`${key}=${JSON.stringify(value)}`);
      (obj as Record<string, unknown>)[key] = value;
      return true;
    },
  });
}

beforeEach(() => {
  writes.length = 0;
  node = makeNode();
  Object.assign(globalThis, {
    figma: { editorType: "figma", getNodeByIdAsync: async () => node },
  });
});

afterEach(() => {
  Reflect.deleteProperty(globalThis, "figma");
});

test("HORIZONTAL flex behavior is unchanged and touches no grid fields", async () => {
  const result = await setAutoLayout({
    nodeIds: ["1:1"],
    params: { layoutMode: "HORIZONTAL", itemSpacing: 16, counterAxisSpacing: 8 },
  });
  expect(result.applied).toEqual({
    layoutMode: "HORIZONTAL",
    itemSpacing: 16,
    counterAxisSpacing: 8,
  });
  expect(node.itemSpacing).toBe(16);
  expect(node.gridRowGap).toBe(0);
  expect(writes.some((w) => w.startsWith("grid"))).toBe(false);
});

test("GRID sets counts, gaps, sizes and autoTracks without touching itemSpacing", async () => {
  const result = await setAutoLayout({
    nodeIds: ["1:1"],
    params: {
      layoutMode: "GRID",
      gridColumnCount: 2,
      gridRowCount: 2,
      gridColumnGap: 12,
      gridRowGap: 24,
      gridColumnSizes: [
        { type: "FIXED", value: 120 },
        { type: "FLEX", value: 2 },
      ],
      gridRowSizes: [{ type: "HUG" }, { type: "FLEX", value: 1 }],
    },
  });
  expect(node.itemSpacing).toBe(7);
  expect(node.gridAutoTracks).toBe("NONE");
  expect(node.gridColumnCount).toBe(2);
  expect(node.gridRowCount).toBe(2);
  expect(node.gridColumnGap).toBe(12);
  expect(node.gridRowGap).toBe(24);
  expect(node.gridColumnSizes).toEqual([
    { type: "FIXED", value: 120 },
    { type: "FLEX", value: 2 },
  ]);
  expect(node.gridRowSizes).toEqual([
    { type: "HUG", value: 1 }, // Figma keeps value: 1 on HUG tracks
    { type: "FLEX", value: 1 },
  ]);
  expect(result.applied).toMatchObject({
    layoutMode: "GRID",
    gridColumnCount: 2,
    gridRowCount: 2,
    gridColumnGap: 12,
    gridRowGap: 24,
    gridAutoTracks: "NONE",
    gridColumnSizes: node.gridColumnSizes,
    gridRowSizes: node.gridRowSizes,
  });
});

test("sets gridAutoTracks='NONE' before gridRowCount when frame was in ROWS mode", async () => {
  node = makeNode({ layoutMode: "GRID", gridAutoTracks: "ROWS" });
  await setAutoLayout({
    nodeIds: ["1:1"],
    params: { gridRowCount: 3 },
  });
  const autoTracksIdx = writes.findIndex((w) => w === 'gridAutoTracks="NONE"');
  const rowCountIdx = writes.findIndex((w) => w === "gridRowCount=3");
  expect(autoTracksIdx).toBeGreaterThanOrEqual(0);
  expect(rowCountIdx).toBeGreaterThan(autoTracksIdx);
  expect(node.gridRowCount).toBe(3);
});

test("sets gridColumnCount before gridColumnSizes", async () => {
  await setAutoLayout({
    nodeIds: ["1:1"],
    params: {
      layoutMode: "GRID",
      gridColumnSizes: [
        { type: "FIXED", value: 10 },
        { type: "FIXED", value: 20 },
        { type: "FIXED", value: 30 },
      ],
      gridColumnCount: 3,
    },
  });
  const countIdx = writes.indexOf("gridColumnCount=3");
  const firstTrackIdx = writes.findIndex((w) => w.startsWith("track.type="));
  expect(countIdx).toBeGreaterThanOrEqual(0);
  expect(countIdx).toBeLessThan(firstTrackIdx);
});

test("rejects section nodes", async () => {
  node.type = "SECTION";
  await expect(setAutoLayout({ nodeIds: ["1:1"], params: { layoutMode: "GRID" } })).rejects.toThrow(
    "Auto-layout is not supported on sections"
  );
});

test("is not available in FigJam", async () => {
  Object.assign(globalThis, { figma: { editorType: "figjam" } });
  await expect(setAutoLayout({ nodeIds: ["1:1"], params: { layoutMode: "GRID" } })).rejects.toThrow(
    "set_auto_layout is not available in FigJam"
  );
});
