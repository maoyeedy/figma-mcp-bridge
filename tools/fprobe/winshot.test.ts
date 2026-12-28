import { describe, expect, it } from "bun:test";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildWindowCapturePs1, captureOsWindow } from "./winshot.ts";

describe("buildWindowCapturePs1", () => {
  it("uses PrintWindow with flag 2 (PW_RENDERFULLCONTENT), fallback CopyFromScreen and SetForegroundWindow", () => {
    const script = buildWindowCapturePs1("C:\\shots\\figma.png", { activate: true });
    expect(script).toContain("PrintWindow");
    expect(script).toContain("2)");
    expect(script).toContain("SetForegroundWindow");
    expect(script).toContain("CopyFromScreen");
    expect(script).toContain("$Activate = $true");
    const inactive = buildWindowCapturePs1("C:\\shots\\figma.png");
    expect(inactive).toContain("$Activate = $false");
  });

  it("escapes single quotes in output path as doubled single quotes", () => {
    const script = buildWindowCapturePs1("it's/shot's.png");
    // PowerShell escapes single quotes by doubling them inside single-quoted literals;
    // assert on the basename fragment so the test is platform-path-separator independent.
    expect(script).toContain("it''s");
    expect(script).toContain("shot''s.png'");
    expect(script).not.toContain("'''");
  });
});

describe("captureOsWindow", () => {
  it("parses the last JSON line from injected runPs and resolves absolute path", async () => {
    const dir = join(tmpdir(), `fprobe-test-${process.pid}-${Date.now()}`);
    const out = join(dir, "nested", "win.png");
    let seenScript = "";
    const res = await captureOsWindow({ out, activate: true }, async (script) => {
      seenScript = script;
      return 'some progress noise\r\nanother line\r\n{"width":1440,"height":900,"method":"PrintWindow"}\r\n';
    });
    expect(res).toEqual({
      path: out,
      width: 1440,
      height: 900,
      method: "PrintWindow",
    });
    expect(seenScript).toContain(out);
  });

  it("rejects non-JSON output with a clear error", async () => {
    await expect(
      captureOsWindow({ out: join(tmpdir(), "x.png") }, async () => "not json")
    ).rejects.toThrow("Could not parse PowerShell capture output");
  });
});
