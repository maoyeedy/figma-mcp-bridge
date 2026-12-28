import { afterAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { listRecipes, parseRecipeArgs, runRecipe } from "./recipes.js";

const root = mkdtempSync(path.join(tmpdir(), "bridge-recipes-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));
const dir = path.join(root, "recipes");
mkdirSync(dir);
writeFileSync(
  path.join(dir, "alpha-one.js"),
  "// Find free space on the page.\nreturn args.x ?? 5;\n"
);
writeFileSync(path.join(dir, "beta-two.js"), "return 2;\n");

test("listRecipes lists sorted recipe names with their leading comment summary", () => {
  expect(listRecipes(dir)).toEqual([
    { name: "alpha-one", summary: "Find free space on the page." },
    { name: "beta-two", summary: "" },
  ]);
});

test("runRecipe sends recipe code and args over run_script and unwraps result", async () => {
  const calls: unknown[] = [];
  const fakeRpc = (async (req: unknown) => {
    calls.push(req);
    return { result: { ok: true } };
  }) as Parameters<typeof runRecipe>[2];
  const result = await runRecipe(
    "alpha-one",
    { args: { x: 9 }, page: "Test", transaction: true, allowRemove: true },
    fakeRpc,
    dir
  );
  expect(result).toEqual({ ok: true });
  expect(calls).toEqual([
    {
      tool: "run_script",
      params: {
        code: "// Find free space on the page.\nreturn args.x ?? 5;\n",
        args: { x: 9 },
        page: "Test",
        transaction: true,
        allowRemove: true,
      },
    },
  ]);
});

test("runRecipe rejects unknown names and path traversal without calling the bridge", async () => {
  let called = false;
  const fakeRpc = (async () => {
    called = true;
    return {};
  }) as Parameters<typeof runRecipe>[2];
  await expect(runRecipe("missing", {}, fakeRpc, dir)).rejects.toThrow("unknown recipe");
  await expect(runRecipe("../secret", {}, fakeRpc, dir)).rejects.toThrow("invalid recipe name");
  expect(called).toBe(false);
});

test("parseRecipeArgs parses list and flags and rejects malformed json", () => {
  expect(parseRecipeArgs(["list"])).toEqual({ name: "list", list: true, options: {} });
  expect(
    parseRecipeArgs(["tidy-canvas", "--args", '{"gap":40}', "--page", "Draft", "--transaction"])
  ).toEqual({
    name: "tidy-canvas",
    list: false,
    options: { args: { gap: 40 }, page: "Draft", transaction: true },
  });
  expect(() => parseRecipeArgs(["x", "--args", "[]"])).toThrow("--args must be a JSON object");
  expect(() => parseRecipeArgs(["x", "--args", "{"])).toThrow("--args must be valid JSON");
  expect(() => parseRecipeArgs([])).toThrow("usage: figma-mcp-bridge recipe");
});
