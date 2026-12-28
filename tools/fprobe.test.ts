import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseFprobeArgs, runFprobe } from "./fprobe.ts";
import type { SessionLedger } from "./fprobe/types.ts";

describe("parseFprobeArgs", () => {
  test("accumulates repeated --path flags in order without dropping earlier values", () => {
    const { values, positionals } = parseFprobeArgs(
      ["--path", "Main menu", "--path", "Plugins", "--path", "Development"],
      { path: "string" }
    );
    expect(values.path).toEqual(["Main menu", "Plugins", "Development"]);
    expect(positionals).toEqual([]);
  });

  test("keeps JSON positionals with regex backslashes and quotes intact", () => {
    const obj = { source: "a.b/c", match: "\\d+", quote: '"' };
    const json = JSON.stringify(obj);
    const { positionals, values } = parseFprobeArgs(
      ["call", "create_svg", json, "--file-key", "k1"],
      {
        fileKey: "string",
      }
    );
    expect(positionals).toEqual(["call", "create_svg", json]);
    expect(JSON.parse(positionals[2])).toEqual(obj);
    expect(json).toContain("\\\\d+");
    expect(values.fileKey).toEqual(["k1"]);
  });

  test("converts kebab-case flags to camelCase and accumulates repeated file-key", () => {
    const { values } = parseFprobeArgs(
      [
        "--all-targets",
        "--ax-name",
        "Plugins",
        "--snap-dir",
        ".shots/x",
        "--file-key",
        "a",
        "--file-key",
        "b",
      ],
      {
        allTargets: "boolean",
        axName: "string",
        snapDir: "string",
        fileKey: "string",
      }
    );
    expect(values).toEqual({
      allTargets: true,
      axName: "Plugins",
      snapDir: ".shots/x",
      fileKey: ["a", "b"],
    });
  });

  test("throws on unknown option and missing string value, and supports --flag=value", () => {
    expect(() => parseFprobeArgs(["--bogus"], {})).toThrow("unknown option");
    expect(() => parseFprobeArgs(["--tab"], { tab: "string" })).toThrow("needs a value");
    expect(() => parseFprobeArgs(["--tab", "--other"], { tab: "string" })).toThrow("needs a value");
    const { values } = parseFprobeArgs(["--ax-name=Main menu", "--dry-run=false"], {
      axName: "string",
      dryRun: "boolean",
    });
    expect(values).toEqual({ axName: "Main menu", dryRun: false });
  });

  test("handles boolean flags including dry-run, apply and await=false", () => {
    const { values } = parseFprobeArgs(["--dry-run", "--apply", "--await=false"], {
      dryRun: "boolean",
      apply: "boolean",
      await: "boolean",
    });
    expect(values).toEqual({ dryRun: true, apply: true, await: false });
  });
});

describe("runFprobe offline", () => {
  let tempDir: string | undefined;
  const cwd = process.cwd();

  afterEach(() => {
    process.chdir(cwd);
    if (tempDir) {
      rmSync(tempDir, { recursive: true, force: true });
      tempDir = undefined;
    }
  });

  test("session clean dry-run excludes baseline fileKeys and targetIds without network", async () => {
    tempDir = mkdtempSync(path.join(os.tmpdir(), "fprobe-test-"));
    mkdirSync(path.join(tempDir, ".shots", "sessions"), { recursive: true });
    const ledger: SessionLedger = {
      name: "dryrun1",
      createdAt: new Date().toISOString(),
      baseline: {
        figmaRunning: true,
        targetIds: ["t-base"],
        fileKeys: ["base999"],
        urls: ["https://www.figma.com/design/base999/Base"],
        port1994Pid: 4321,
      },
      tracked: {
        fileKeys: ["base999", "abc123"],
        urls: ["https://www.figma.com/design/abc123/New"],
        targetIds: ["t-new"],
        nodeIds: [],
        pages: [],
        bridgeServerPids: [],
      },
    };
    writeFileSync(
      path.join(tempDir, ".shots", "sessions", "dryrun1.json"),
      JSON.stringify(ledger),
      "utf8"
    );

    let output = "";
    const originalWrite = process.stdout.write.bind(process.stdout);
    process.stdout.write = ((chunk: string | Uint8Array) => {
      output += typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8");
      return true;
    }) as typeof process.stdout.write;
    let code: number | undefined;
    try {
      process.chdir(tempDir);
      code = await runFprobe(["session", "clean", "dryrun1"]);
    } finally {
      process.stdout.write = originalWrite;
    }

    expect(code).toBe(0);
    const parsed = JSON.parse(output);
    expect(parsed.dryRun).toBe(true);
    expect(parsed.plan.fileKeys).toEqual(["abc123"]);
    expect(parsed.plan.targetIds).toEqual(["t-new"]);
  });

  test("--observe flags parse on click, key and menu without touching action flags", () => {
    const spec = {
      tab: "string",
      selector: "string",
      axName: "string",
      path: "string",
      key: "string",
      observe: "boolean",
      observeSelector: "string",
      observeDepth: "string",
      observeSettleMs: "string",
    } as const;
    const click = parseFprobeArgs(
      ["--tab", "t1", "--ax-name", "Assets", "--observe", "--observe-settle-ms", "800"],
      spec
    );
    expect(click.values.observe).toBe(true);
    expect(click.values.observeSettleMs).toBe("800");
    expect(click.values.axName).toBe("Assets");

    const menu = parseFprobeArgs(
      [
        "--tab",
        "t1",
        "--path",
        "Main menu",
        "--path",
        "Plugins",
        "--observe",
        "--observe-selector",
        "[role=menu]",
      ],
      spec
    );
    expect(menu.values.path).toEqual(["Main menu", "Plugins"]);
    expect(menu.values.observe).toBe(true);
    expect(menu.values.observeSelector).toBe("[role=menu]");
  });

  test("help with no args returns 2 and explicit help returns 0", async () => {
    const originalWrite = process.stdout.write.bind(process.stdout);
    process.stdout.write = (() => true) as unknown as typeof process.stdout.write;
    try {
      expect(await runFprobe([])).toBe(2);
      expect(await runFprobe(["help"])).toBe(0);
    } finally {
      process.stdout.write = originalWrite;
    }
  });
});
