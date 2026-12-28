import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
// @ts-expect-error pure JS helper module
import { isStale, needsBuild, newestMtime, parseRunCliArgs } from "./run-cli.mjs";

function setMtime(file: string, ms: number): void {
  const d = new Date(ms);
  utimesSync(file, d, d);
}

describe("parseRunCliArgs", () => {
  test("passes normal args through and strips separator", () => {
    expect(parseRunCliArgs(["status", "--", "--json"])).toEqual({
      noBuild: false,
      args: ["status", "--json"],
    });
  });

  test("recognises --no-build and --skip-build anywhere", () => {
    expect(parseRunCliArgs(["--no-build", "status"])).toEqual({ noBuild: true, args: ["status"] });
    expect(parseRunCliArgs(["call", "ping", "--skip-build"])).toEqual({
      noBuild: true,
      args: ["call", "ping"],
    });
  });
});

test("needsBuild is true only when dist is missing or strictly older than sources", () => {
  expect(needsBuild({ srcNewest: 100, distMtime: null })).toBe(true);
  expect(needsBuild({ srcNewest: 100, distMtime: 99 })).toBe(true);
  expect(needsBuild({ srcNewest: 100, distMtime: 100 })).toBe(false);
  expect(needsBuild({ srcNewest: 100, distMtime: 200 })).toBe(false);
});

test("newestMtime and isStale walk nested files and honour explicit mtimes", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "run-cli-test-"));
  try {
    const src = path.join(dir, "src");
    mkdirSync(path.join(src, "nested"), { recursive: true });
    const a = path.join(src, "a.ts");
    const b = path.join(src, "nested", "b.ts");
    const dist = path.join(dir, "index.js");
    writeFileSync(a, "a");
    writeFileSync(b, "b");
    writeFileSync(dist, "dist");
    setMtime(a, 10_000);
    setMtime(b, 30_000);
    setMtime(dist, 20_000);

    expect(newestMtime(src)).toBe(30_000);
    expect(isStale([src], dist)).toBe(true);
    expect(isStale([src], path.join(dir, "missing.js"))).toBe(true);

    setMtime(dist, 40_000);
    expect(isStale([src], dist)).toBe(false);
    setMtime(b, 50_000);
    expect(isStale([src], dist)).toBe(true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
