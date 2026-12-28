import { describe, expect, test } from "bun:test";
import { lintRunScript } from "./runScriptLint";

describe("lintRunScript", () => {
  test("flags synchronous figma.getNodeById( but not getNodeByIdAsync(", () => {
    const warnings = lintRunScript(
      "const a = figma.getNodeById('1:2');\nconst b = await figma.getNodeByIdAsync('1:3');"
    );
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatchObject({ line: 1, rule: "sync-get-node-by-id" });
  });

  test("flags deleting host-array entries and nested .value properties", () => {
    const code = ["delete tracks[i].value;", "delete grid.columnSizes[0];"].join("\n");
    const warnings = lintRunScript(code).filter((w) => w.rule === "delete-host-property");
    expect(warnings.map((w) => w.line)).toEqual([1, 2]);
  });

  test("flags page.children without loadAsync and skips it after await page.loadAsync()", () => {
    const warned = lintRunScript("const kids = otherPage.children;");
    expect(warned.some((w) => w.rule === "unload-page-children" && w.line === 1)).toBe(true);

    const loaded = lintRunScript("await page.loadAsync();\nconst kids = page.children;");
    expect(loaded.filter((w) => w.rule === "unload-page-children")).toEqual([]);

    const allLoaded = lintRunScript(
      "await figma.loadAllPagesAsync();\nconst kids = targetPage.children;"
    );
    expect(allLoaded.filter((w) => w.rule === "unload-page-children")).toEqual([]);
  });

  test("warns on .remove( only when allowRemove is not true", () => {
    const code = "node.remove();";
    expect(lintRunScript(code).filter((w) => w.rule === "remove-without-allow")).toHaveLength(1);
    expect(
      lintRunScript(code, { allowRemove: true }).filter((w) => w.rule === "remove-without-allow")
    ).toEqual([]);
  });

  test("ignores matches in comments and strings and reports accurate line numbers afterwards", () => {
    const code = [
      "// page.children.remove()",
      'const a = "figma.getNodeById(";',
      "/*",
      "figma.createPage();",
      "node.remove();",
      "*/",
      "const b = `page.children`;",
      "node.remove();",
    ].join("\n");
    const warnings = lintRunScript(code);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatchObject({ line: 8, rule: "remove-without-allow" });
  });

  test("flags figma.createPage() without setCurrentPageAsync nearby", () => {
    const warnings = lintRunScript("const p2 = figma.createPage();\nfigma.createFrame();");
    expect(warnings.some((w) => w.rule === "page-without-switch" && w.line === 1)).toBe(true);

    const switched = lintRunScript(
      "const p2 = figma.createPage();\nawait p2.setCurrentPageAsync();\nfigma.createFrame();"
    );
    expect(switched.filter((w) => w.rule === "page-without-switch")).toEqual([]);
  });
});
