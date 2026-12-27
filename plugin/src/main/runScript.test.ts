import { afterEach, expect, test } from "bun:test";
import { runScript } from "./runScript";
import { formatScriptError } from "./runScriptSupport";

interface FakeNode {
  id: string;
  type: string;
  name: string;
  removed: boolean;
  parent?: FakeNode;
  children: FakeNode[];
  appendChild: (child: FakeNode) => void;
  remove: () => void;
}

let counter = 0;
const detach = (node: FakeNode) => {
  const siblings = node.parent?.children;
  siblings?.splice(siblings.indexOf(node), 1);
};
const makeNode = (id: string, name: string, type = "FRAME"): FakeNode => {
  const node: FakeNode = {
    id,
    name,
    type,
    removed: false,
    children: [],
    appendChild: (child) => {
      detach(child);
      child.parent = node;
      node.children.push(child);
    },
    remove: () => {
      detach(node);
      node.removed = true;
    },
  };
  return node;
};

/** A document with one page holding `existing > inner`, made earlier in this same session. */
const install = () => {
  counter = 10;
  const page = makeNode("0:1", "Page 1", "PAGE");
  const other = makeNode("0:2", "Page 2", "PAGE");
  const existing = makeNode("7:8", "existing");
  existing.appendChild(makeNode("7:9", "inner"));
  page.appendChild(existing);
  const create = () => {
    const node = makeNode(`7:${++counter}`, "new");
    figma.currentPage.appendChild(node);
    return node;
  };
  const figma = {
    root: { children: [page, other] },
    currentPage: page,
    setCurrentPageAsync: async (next: FakeNode) => {
      figma.currentPage = next;
    },
    loadAllPagesAsync: async () => {},
    createRectangle: create,
    createFrame: create,
    makeForeign: () => page.appendChild(makeNode("99:500", "colleague's")),
  };
  Object.assign(globalThis, { figma });
  return { page, other };
};
afterEach(() => Reflect.deleteProperty(globalThis, "figma"));

const outline = (node: FakeNode): string =>
  node.children.map((c) => c.name + (c.children.length ? `(${outline(c)})` : "")).join(" ");

test.each([
  [
    "created nodes go",
    "figma.createFrame().appendChild(figma.createFrame());",
    "existing(inner)",
    1,
  ],
  [
    "a new frame around an older one stays",
    "figma.createFrame().appendChild(figma.root.children[0].children[0]);",
    "new(existing(inner))",
    0,
  ],
  [
    "an older layer moved to the page stays",
    "const p = figma.currentPage; p.appendChild(p.children[0].children[0]); figma.createFrame();",
    "existing inner",
    1,
  ],
  [
    "a new layer inside an older frame goes",
    "figma.currentPage.children[0].appendChild(figma.createFrame());",
    "existing(inner)",
    1,
  ],
  [
    "what a colleague adds meanwhile stays",
    "figma.makeForeign(); figma.createFrame();",
    "existing(inner) colleague's",
    1,
  ],
])("a failed transaction: %s", async (_rule, code, left, removed) => {
  const { page } = install();
  const run = runScript({
    nodeIds: [],
    params: { code: `${code} throw new Error("boom");`, transaction: true },
  });
  await expect(run).rejects.toThrow(`rolledBack: ${removed} created`);
  expect(outline(page)).toBe(left);
});

test("a transaction that succeeds keeps its nodes", async () => {
  const { page } = install();
  await runScript({ nodeIds: [], params: { code: "figma.createFrame();", transaction: true } });
  expect(outline(page)).toBe("existing(inner) new");
});

test("args reach the script and page is opened first", async () => {
  const { other } = install();
  const params = {
    code: "figma.createFrame(); return args.n + 1;",
    args: { n: 1 },
    page: "Page 2",
  };
  expect(await runScript({ nodeIds: [], params })).toEqual({ result: 2 });
  expect(outline(other)).toBe("new");
  const missing = runScript({ nodeIds: [], params: { ...params, page: "Page 9" } });
  await expect(missing).rejects.toThrow("page not found: Page 9");
});

test("error positions count from the first line of the script", () => {
  const error = new TypeError("no such thing");
  error.stack = "TypeError: no such thing\n    at <anonymous> (<input>:5:12)\n    at call (native)";
  expect(formatScriptError(error)).toBe(
    "TypeError: no such thing\nat <anonymous> (script line 3:12)"
  );
});
