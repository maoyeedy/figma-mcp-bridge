import { afterEach, expect, mock, spyOn, test } from "bun:test";
import { parseCall } from "./client";

afterEach(() => {
  mock.restore();
});

test("parseCall keeps unknown params unchanged and leaves strict absent by default", () => {
  const errorSpy = spyOn(console, "error").mockImplementation(() => {});
  const request = parseCall(["create_page", '{"name":"P","switchTo":true}']);
  expect(request).toEqual({
    tool: "create_page",
    params: { name: "P", switchTo: true },
  });
  expect("strict" in request).toBe(false);
  expect(errorSpy).toHaveBeenCalled();
});

test("parseCall --strict rejects unknown params naming switchTo and setAsCurrent", () => {
  expect(() => parseCall(["create_page", '{"switchTo":true}', "--strict"])).toThrow(/switchTo/);
  expect(() => parseCall(["create_page", '{"switchTo":true}', "--strict"])).toThrow(/setAsCurrent/);
});

test("parseCall --strict succeeds for valid params with strict: true", () => {
  const request = parseCall(["create_page", '{"setAsCurrent":true}', "--strict"]);
  expect(request.strict).toBe(true);
  expect(request.params).toEqual({ setAsCurrent: true });
});

test("parseCall throws for non-object JSON params", () => {
  expect(() => parseCall(["create_page", "null"])).toThrow();
  expect(() => parseCall(["create_page", "[1]"])).toThrow();
});
