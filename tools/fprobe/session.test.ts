import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  cleanSession,
  extractTrackedFromResult,
  ledgerPath,
  parseTrashBatchResponse,
  planSessionClean,
  readLedger,
  removeLedger,
  sessionsDir,
  startSession,
  trackArtifacts,
  writeLedger,
  type SessionDeps,
} from "./session.ts";
import type { SessionLedger } from "./types.ts";

let tmpDir: string;
let counter = 0;

beforeEach(() => {
  counter += 1;
  tmpDir = mkdtempSync(path.join(os.tmpdir(), `fprobe-session-${process.pid}-${counter}-`));
});

afterEach(() => {
  rmSync(tmpDir, { recursive: true, force: true });
});

function makeDeps(overrides: Partial<SessionDeps> = {}): SessionDeps {
  return {
    figmaRunning: async () => true,
    listTargets: async () => [
      { id: "tab-base-1", url: "https://www.figma.com/design/baseKeyA/Existing" },
      { id: "tab-base-2", url: "https://www.figma.com/files/team" },
    ],
    listConnectedFiles: async () => [{ fileKey: "baseKeyA", fileName: "Existing" }],
    port1994OwnerPid: async () => 4242,
    now: () => "2026-01-01T00:00:00.000Z",
    trashFiles: async (keys) => ({ ok: keys, refused: [] }),
    closeTarget: async () => {},
    verifyTargetsGone: async (ids) => ({ gone: ids, remaining: [] }),
    closePluginsForFileKeys: async (keys) => ({ closed: keys, failed: [] }),
    processCommandLine: async () => "bun server/dist/index.js --leader",
    killPid: async () => {},
    currentBridgeFiles: async () => [{ fileKey: "baseKeyA" }],
    ...overrides,
  };
}

function makeLedger(name = "probe1"): SessionLedger {
  return {
    name,
    createdAt: "2026-01-01T00:00:00.000Z",
    baseline: {
      figmaRunning: true,
      targetIds: ["tab-base-1", "tab-base-2"],
      fileKeys: ["baseKeyA"],
      urls: ["https://www.figma.com/design/baseKeyA/Existing"],
      port1994Pid: 4242,
    },
    tracked: {
      fileKeys: [],
      urls: [],
      targetIds: [],
      nodeIds: [],
      pages: [],
      bridgeServerPids: [],
    },
  };
}

describe("paths and ledger", () => {
  test("sessionsDir and ledgerPath validate names against traversal", () => {
    expect(sessionsDir("C:/work")).toBe(path.join("C:/work", ".shots", "sessions"));
    expect(ledgerPath("a_1-b", "C:/work")).toBe(
      path.join("C:/work", ".shots", "sessions", "a_1-b.json")
    );
    for (const bad of ["../x", "a/b", "a\\b", ".hidden", "", "x".repeat(65), "a b"]) {
      expect(() => ledgerPath(bad, tmpDir)).toThrow();
    }
  });

  test("writeLedger and readLedger round-trip, removeLedger deletes", () => {
    const ledger = makeLedger("round");
    writeLedger(ledger, tmpDir);
    expect(readLedger("round", tmpDir)).toEqual(ledger);
    expect(JSON.parse(readFileSync(ledgerPath("round", tmpDir), "utf8")).name).toBe("round");
    removeLedger("round", tmpDir);
    expect(() => readLedger("round", tmpDir)).toThrow();
  });
});

describe("startSession", () => {
  test("snapshots baseline concurrently and writes ledger", async () => {
    const ledger = await startSession("fresh", makeDeps(), tmpDir);
    expect(ledger.baseline).toEqual({
      figmaRunning: true,
      targetIds: ["tab-base-1", "tab-base-2"],
      fileKeys: ["baseKeyA"],
      urls: ["https://www.figma.com/design/baseKeyA/Existing", "https://www.figma.com/files/team"],
      port1994Pid: 4242,
    });
    expect(ledger.tracked.fileKeys).toEqual([]);
    expect(readLedger("fresh", tmpDir)).toEqual(ledger);
  });

  test("refuses duplicate name and invalid names", async () => {
    await startSession("dup", makeDeps(), tmpDir);
    await expect(startSession("dup", makeDeps(), tmpDir)).rejects.toThrow(
      'session "dup" already exists; run session clean first or choose another name'
    );
    await expect(startSession("../x", makeDeps(), tmpDir)).rejects.toThrow(/Invalid session name/);
  });
});

describe("trackArtifacts and extractTrackedFromResult", () => {
  test("dedups and never tracks baseline fileKeys, targetIds, urls or port1994Pid", async () => {
    await startSession("track", makeDeps(), tmpDir);
    trackArtifacts(
      "track",
      {
        fileKeys: ["baseKeyA", "newKey", "newKey"],
        targetIds: ["tab-base-1", "tab-new", "tab-new"],
        urls: ["https://www.figma.com/files/team", "https://www.figma.com/design/newKey/New"],
        nodeIds: ["12:34"],
        pages: ["0:1"],
        bridgeServerPids: [4242, 5555, 5555],
      },
      tmpDir
    );
    const ledger = trackArtifacts(
      "track",
      { fileKeys: ["newKey", "otherKey"], targetIds: ["tab-new", "tab-other"] },
      tmpDir
    );
    expect(ledger.tracked.fileKeys).toEqual(["newKey", "otherKey"]);
    expect(ledger.tracked.targetIds).toEqual(["tab-new", "tab-other"]);
    expect(ledger.tracked.urls).toEqual(["https://www.figma.com/design/newKey/New"]);
    expect(ledger.tracked.bridgeServerPids).toEqual([5555]);
  });

  test("extracts fileKeys from fileKey, file.fileKey, files[].fileKey and nodeIds from patterns", () => {
    const result = {
      fileKey: "FK1",
      file: { fileKey: "FK2", name: "123:456" },
      files: [{ fileKey: "FK3" }, { key: "NOT_A_FILEKEY" }],
      id: "123:456",
      nodeId: "I123:456;789:0",
      nodeIds: ["10:20", "not-a-node", "3:4"],
      content: [{ type: "text", text: JSON.stringify({ fileKey: "FK4", nodeId: "9:9" }) }],
    };
    const extracted = extractTrackedFromResult("create_file", result);
    expect(extracted.fileKeys).toEqual(["FK1", "FK2", "FK3", "FK4"]);
    expect(extracted.nodeIds?.sort()).toEqual(
      ["10:20", "123:456", "3:4", "9:9", "I123:456;789:0"].sort()
    );
    expect(extractTrackedFromResult("noop", "plain string")).toEqual({ fileKeys: [], nodeIds: [] });
  });
});

describe("planSessionClean", () => {
  test("throws if tracked targetId or pid is in baseline, excludes baseline keys", () => {
    const ledger = makeLedger();
    ledger.tracked.fileKeys = ["baseKeyA", "newKey"];
    ledger.tracked.targetIds = ["tab-new"];
    ledger.tracked.bridgeServerPids = [4242, 5555];
    expect(() => planSessionClean(ledger)).toThrow(/invariant/);

    ledger.tracked.bridgeServerPids = [5555];
    expect(planSessionClean(ledger)).toEqual({
      fileKeys: ["newKey"],
      targetIds: ["tab-new"],
      urls: [],
      pids: [5555],
      pluginFileKeys: ["newKey"],
    });
  });
});

describe("cleanSession dry-run and apply", () => {
  test("dry-run calls zero mutating deps", async () => {
    const calls: string[] = [];
    await startSession("dry", makeDeps(), tmpDir);
    trackArtifacts("dry", { fileKeys: ["newKey"], targetIds: ["tab-new"] }, tmpDir);
    const res = await cleanSession(
      "dry",
      false,
      makeDeps({
        trashFiles: async () => {
          calls.push("trash");
          return { ok: [], refused: [] };
        },
        closeTarget: async () => {
          calls.push("closeTarget");
        },
        killPid: async () => {
          calls.push("kill");
        },
        closePluginsForFileKeys: async () => {
          calls.push("plugins");
          return { closed: [], failed: [] };
        },
      }),
      tmpDir
    );
    expect(res.dryRun).toBe(true);
    expect(res.plan.fileKeys).toEqual(["newKey"]);
    expect(calls).toEqual([]);
    // ledger not deleted
    expect(readLedger("dry", tmpDir).name).toBe("dry");
  });

  test("apply never trashes/closes/kills baseline, verifies targets, checks cmdline, reports refused 403s and baseline", async () => {
    const trashed: string[][] = [];
    const closedTabs: string[] = [];
    const killed: number[] = [];
    const pluginClosedFor: string[][] = [];

    await startSession("apply", makeDeps(), tmpDir);
    trackArtifacts(
      "apply",
      {
        fileKeys: ["newKey1", "newKey2"],
        targetIds: ["tab-new", "tab-stuck"],
        urls: ["https://figma.com/design/local?localFileKey=abc"],
        bridgeServerPids: [4242, 7777, 8888, 9999],
      },
      tmpDir
    );
    // force a baseline targetId into ledger on disk to verify cleanSession/plan behavior safety
    const deps = makeDeps({
      trashFiles: async (keys) => {
        trashed.push(keys);
        return {
          ok: ["newKey1"],
          refused: [{ key: "newKey2", status: 403, error: "permission denied" }],
        };
      },
      listTargets: async () => [
        { id: "tab-base-1", url: "https://www.figma.com/design/baseKeyA/Existing" },
        { id: "tab-new", url: "https://www.figma.com/design/newKey1/New" },
        { id: "tab-stuck", url: "https://www.figma.com/design/newKey2/New2" },
        { id: "tab-navigated", url: "https://figma.com/design/other?localFileKey=abc" },
        { id: "tab-unrelated", url: "https://www.figma.com/design/unrelated/Unrelated" },
      ],
      closeTarget: async (id) => {
        closedTabs.push(id);
      },
      verifyTargetsGone: async () => ({
        gone: ["tab-new", "tab-navigated"],
        remaining: ["tab-stuck"],
      }),
      closePluginsForFileKeys: async (keys) => {
        pluginClosedFor.push(keys);
        return { closed: keys, failed: [] };
      },
      processCommandLine: async (pid) =>
        pid === 7777 ? "bun server/dist/index.js" : "notepad.exe",
      killPid: async (pid) => {
        killed.push(pid);
      },
      currentBridgeFiles: async () => [{ fileKey: "baseKeyA" }],
    });

    const res = await cleanSession("apply", true, deps, tmpDir);
    expect(trashed).toEqual([["newKey1", "newKey2"]]);
    expect(trashed.flat()).not.toContain("baseKeyA");
    expect(closedTabs.sort()).toEqual(["tab-navigated", "tab-new", "tab-stuck"].sort());
    expect(closedTabs).not.toContain("tab-base-1");
    expect(closedTabs).not.toContain("tab-unrelated");
    expect(pluginClosedFor).toEqual([["newKey1", "newKey2"]]);
    expect(killed).toEqual([7777]);
    expect(res.serversStopped).toEqual([7777]);
    expect(res.serversSkipped?.sort()).toEqual([8888, 9999]);
    expect(res.trashedRefused).toEqual([
      { key: "newKey2", status: 403, error: "permission denied" },
    ]);
    expect(res.summary).toContain("403");
    expect(res.summary).toContain("newKey2");
    expect(res.tabsClosed).toBe(2);
    expect(res.tabsRemaining).toEqual(["tab-stuck"]);
    expect(res.baselineUnchanged).toBe(true);
    expect(readLedger("apply", tmpDir).name).toBe("apply");
  });

  test("baselineUnchanged is null when no bridge server on 1994", async () => {
    await startSession("nobridge", makeDeps(), tmpDir);
    const res = await cleanSession(
      "nobridge",
      true,
      makeDeps({ port1994OwnerPid: async () => null }),
      tmpDir
    );
    expect(res.baselineUnchanged).toBeNull();
  });
});

describe("parseTrashBatchResponse", () => {
  test("207 with meta.success marks successes", () => {
    const res = parseTrashBatchResponse(207, { meta: { success: [{ key: "a" }, { key: "b" }] } }, [
      "a",
      "b",
    ]);
    expect(res).toEqual({ ok: ["a", "b"], refused: [] });
  });

  test("207 with mixed results marks per-key 403/error entries refused", () => {
    const res = parseTrashBatchResponse(
      207,
      {
        results: [
          { key: "good", status: 200, success: true },
          { key: "denied", status: 403, success: false, error: "forbidden" },
        ],
      },
      ["good", "denied", "unmentioned"]
    );
    expect(res.ok).toEqual(["good", "unmentioned"]);
    expect(res.refused).toEqual([{ key: "denied", status: 403, error: "forbidden" }]);
  });

  test("top-level 403 and error arrays refuse keys, never returns permanent delete", () => {
    expect(parseTrashBatchResponse(403, { message: "Forbidden" }, ["a"]).refused).toEqual([
      { key: "a", status: 403, error: "Forbidden" },
    ]);
    const res = parseTrashBatchResponse(
      207,
      { meta: { success: ["a"], errors: [{ key: "b", status: 403, error: "nope" }] } },
      ["a", "b"]
    );
    expect(res.ok).toEqual(["a"]);
    expect(res.refused).toEqual([{ key: "b", status: 403, error: "nope" }]);
  });
});
