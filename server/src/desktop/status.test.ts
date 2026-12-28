import { describe, expect, test } from "bun:test";
import { VERSION } from "../version.js";
import { buildStatusReport, formatStatus, type StatusDeps } from "./status.js";

const baseDeps = (overrides: Partial<StatusDeps> = {}): StatusDeps => ({
  version: VERSION,
  platform: "win32",
  findFigma: () => ({
    exe: "C:\\Figma\\Figma.exe",
    asar: "C:\\Figma\\app.asar",
    version: "126.1.0",
  }),
  readAsar: () => Buffer.from('removeSwitch("remote-debugXing-port")'),
  figmaRunning: () => true,
  debugPortOwner: async () => "Chrome/125.0.0.0 Figma/125.1.0",
  shortcutExists: () => true,
  pluginCurrent: () => true,
  pluginStamp: () => `${VERSION} abc123`,
  pluginImported: () => true,
  bridgeInfo: async () => ({ version: VERSION, runScriptEnabled: true }),
  connectedFiles: async () => [{ fileKey: "k1", fileName: "Library" }],
  ...overrides,
});

describe("status report", () => {
  test("fully ready bridge exits 0 and reports ok", async () => {
    const report = await buildStatusReport(baseDeps());
    expect(report.exitCode).toBe(0);
    expect(formatStatus(report, true)).toContain('"ok": true');
  });

  test("exit 1 with clear error when Figma is not installed", async () => {
    const report = await buildStatusReport(baseDeps({ findFigma: () => undefined }));
    expect(report.exitCode).toBe(1);
    expect(report.error).toContain("not installed");
    expect(formatStatus(report, true)).toContain("not installed");
  });

  test("exit 2 when Figma is closed and server absent, with actionable next step", async () => {
    const report = await buildStatusReport(
      baseDeps({
        figmaRunning: () => false,
        debugPortOwner: async () => undefined,
        bridgeInfo: async () => undefined,
        connectedFiles: async () => [],
      })
    );
    expect(report.exitCode).toBe(2);
    expect(report.lines.some((line) => line.includes("closed"))).toBe(true);
    expect(report.next).toContain("open");
  });

  test("old server without runScriptEnabled reports unknown, exit 2", async () => {
    const report = await buildStatusReport(
      baseDeps({ bridgeInfo: async () => ({ version: VERSION }) })
    );
    expect(report.lines.some((line) => line.includes("unknown (old server, restart client)"))).toBe(
      true
    );
    expect(report.exitCode).toBe(2);
  });

  test("server version mismatch and disabled run_script are reported", async () => {
    const report = await buildStatusReport(
      baseDeps({
        bridgeInfo: async () => ({ version: "0.0.1", runScriptEnabled: false }),
      })
    );
    expect(report.lines.join("\n")).toContain("owns port 1994");
    expect(report.lines.join("\n")).toContain("FIGMA_BRIDGE_ENABLE_RUN_SCRIPT=1");
    expect(report.exitCode).toBe(2);
  });
});
