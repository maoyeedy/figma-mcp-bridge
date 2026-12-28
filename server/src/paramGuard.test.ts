import { expect, test } from "bun:test";
import { unknownParamWarnings, validateRpc } from "./schema";

test("unknownParamWarnings flags switchTo for create_page and suggests setAsCurrent", () => {
  const warnings = unknownParamWarnings("create_page", { switchTo: true });
  expect(warnings).toHaveLength(1);
  expect(warnings[0]).toContain("switchTo");
  expect(warnings[0]).toContain("create_page");
  expect(warnings[0]).toContain("setAsCurrent");
});

test("unknownParamWarnings accepts valid params, unknown tools, and rpc-only params", () => {
  expect(unknownParamWarnings("create_page", { name: "P", setAsCurrent: true })).toEqual([]);
  expect(unknownParamWarnings("no_such_tool_xyz", { anything: 1 })).toEqual([]);
  expect(unknownParamWarnings("create_svg", { svgText: "<svg />" })).toEqual([]);
});

test("validateRpc stays non-breaking: strips unknown params and returns error null", () => {
  const result = validateRpc("create_page", undefined, { switchTo: true, name: "X" });
  expect(result.error).toBeNull();
  if (result.error !== null) throw new Error("expected valid request");
  const params = result.request.params as Record<string, unknown>;
  expect("switchTo" in params).toBe(false);
  expect(params.name).toBe("X");
});
