import { beforeEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { MAX_SVG_BYTES } from "./schema.js";
import { clearIconifySvgCache, parseIconifyName, resolveSvgSource } from "./svgSource.js";

const SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24"><path d="M0 0h24v24H0z"/></svg>';

function makeDeps(overrides: Partial<Parameters<typeof resolveSvgSource>[2]> = {}) {
  const calls = { fetched: [] as string[], local: [] as string[] };
  const deps = {
    maxBytes: MAX_SVG_BYTES,
    readLocalFile: async (source: string, _root: string) => {
      calls.local.push(source);
      return Buffer.from(SVG);
    },
    fetchRemoteSvg: async (url: string) => {
      calls.fetched.push(url);
      return Buffer.from(SVG);
    },
    ...overrides,
  };
  return { deps, calls };
}

beforeEach(() => {
  clearIconifySvgCache();
});

test("inline SVG works with XML prolog and rejects HTML", async () => {
  const { deps, calls } = makeDeps();
  const prologSvg = `<?xml version="1.0"?>\n${SVG}`;
  expect(await resolveSvgSource(prologSvg, "/ws", deps)).toBe(prologSvg);
  await expect(resolveSvgSource("<!DOCTYPE html><html></html>", "/ws", deps)).rejects.toThrow(
    "<svg>"
  );
  expect(calls.fetched).toEqual([]);
  expect(calls.local).toEqual([]);
});

test("local workspace file is read via readLocalFile and never fetched from iconify", async () => {
  const { deps, calls } = makeDeps();
  expect(await resolveSvgSource("icons/home.svg", "/ws", deps)).toBe(SVG);
  expect(calls.local).toEqual(["icons/home.svg"]);
  expect(calls.fetched).toEqual([]);
});

test("workspace traversal is rejected by readLocalFile and surfaces cleanly", async () => {
  const root = mkdtempSync(path.join(tmpdir(), "svg-root-"));
  const outside = mkdtempSync(path.join(tmpdir(), "svg-outside-"));
  try {
    writeFileSync(path.join(outside, "secret.svg"), SVG);
    const { deps, calls } = makeDeps({
      readLocalFile: async (_source, _wsRoot) => {
        if (_source.includes("..")) throw new Error("SVG source must be inside");
        return Buffer.from(SVG);
      },
    });
    await expect(resolveSvgSource("../secret.svg", root, deps)).rejects.toThrow("inside");
    expect(calls.fetched).toEqual([]);
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
  }
});

test("Iconify name fetches the exact iconify URL and caches for repeated calls", async () => {
  const { deps, calls } = makeDeps();
  expect(parseIconifyName("lucide:home")).toEqual({ prefix: "lucide", name: "home" });
  expect(parseIconifyName("mdi:arrow-left")).toEqual({ prefix: "mdi", name: "arrow-left" });
  for (let i = 0; i < 3; i++) {
    expect(await resolveSvgSource("lucide:home", "/ws", deps)).toBe(SVG);
  }
  expect(calls.fetched).toEqual(["https://api.iconify.design/lucide/home.svg?width=24&height=24"]);
  expect(calls.local).toEqual([]);
});

test("http(s) SVG URL is fetched via fetchRemoteSvg", async () => {
  const { deps, calls } = makeDeps();
  const url = "https://example.com/icons/x.svg";
  expect(await resolveSvgSource(url, "/ws", deps)).toBe(SVG);
  expect(calls.fetched).toEqual([url]);
});

test("non-SVG response (HTML) or missing <svg> root is rejected", async () => {
  const html = Buffer.from("<!doctype html><html><body>404</body></html>");
  const { deps: htmlDeps } = makeDeps({ fetchRemoteSvg: async () => html });
  await expect(resolveSvgSource("https://example.com/x.svg", "/ws", htmlDeps)).rejects.toThrow(
    "<svg>"
  );

  const htmlIcon = makeDeps({ fetchRemoteSvg: async () => html });
  await expect(resolveSvgSource("lucide:missing", "/ws", htmlIcon.deps)).rejects.toThrow("<svg>");
});

test("oversized SVG responses are rejected", async () => {
  const big = Buffer.concat([
    Buffer.from("<svg>"),
    Buffer.alloc(MAX_SVG_BYTES, 65),
    Buffer.from("</svg>"),
  ]);
  const { deps } = makeDeps({ fetchRemoteSvg: async () => big });
  await expect(resolveSvgSource("lucide:big", "/ws", deps)).rejects.toThrow("exceeds");
});

test("Windows paths and malformed icon names are never fetched from iconify", async () => {
  const { deps, calls } = makeDeps();
  expect(parseIconifyName("C:\\foo\\a.svg")).toBeNull();
  expect(parseIconifyName("a:b")).toBeNull(); // prefix < 2 chars
  expect(parseIconifyName("lucide:")).toBeNull();
  expect(parseIconifyName("lucide:foo/bar")).toBeNull();

  await resolveSvgSource("C:\\foo\\a.svg", "/ws", deps);
  expect(calls.local).toEqual(["C:\\foo\\a.svg"]);
  expect(calls.fetched).toEqual([]);

  await expect(resolveSvgSource("lucide:", "/ws", deps)).rejects.toThrow();
  expect(calls.fetched).toEqual([]);

  await expect(resolveSvgSource("ftp://example.com/x.svg", "/ws", deps)).rejects.toThrow("http");
  await expect(resolveSvgSource("file:///C:/x.svg", "/ws", deps)).rejects.toThrow("http");
  expect(calls.fetched).toEqual([]);
});
