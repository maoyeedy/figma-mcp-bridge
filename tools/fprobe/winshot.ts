import { spawn } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";

export interface OsCaptureResult {
  path: string;
  width: number;
  height: number;
  method: string;
}

function escapePsSingleQuoted(value: string): string {
  return value.replace(/'/g, "''");
}

/**
 * PowerShell script (run via `-File`) that locates the largest Figma main window,
 * optionally brings it to front, and captures its full OS window bounds (title bar
 * included) via PrintWindow(PW_RENDERFULLCONTENT = 2), falling back to CopyFromScreen.
 * Prints a single JSON object on the last stdout line: {"width":W,"height":H,"method":"..."}.
 */
export function buildWindowCapturePs1(outPath: string, opts?: { activate?: boolean }): string {
  const escapedOut = escapePsSingleQuoted(resolve(outPath));
  const activate = opts?.activate ? "$true" : "$false";
  return [
    "$ErrorActionPreference = 'Stop'",
    "$OutPath = '" + escapedOut + "'",
    "$Activate = " + activate,
    "try { Add-Type -AssemblyName System.Drawing.Common -ErrorAction Stop } catch { Add-Type -AssemblyName System.Drawing -ErrorAction Stop }",
    "Add-Type -TypeDefinition @'",
    "using System;",
    "using System.Runtime.InteropServices;",
    "public static class FprobeWin32 {",
    '  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);',
    '  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);',
    '  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr hWnd);',
    '  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out RECT lpRect);',
    '  [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr hwnd, IntPtr hdcBlt, uint nFlags);',
    "  public struct RECT { public int Left; public int Top; public int Right; public int Bottom; }",
    "}",
    "'@",
    "$candidates = @(Get-Process Figma -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 })",
    "if ($candidates.Count -eq 0) { throw 'No running Figma main window found' }",
    "$best = $null",
    "$bestArea = -1",
    "foreach ($proc in $candidates) {",
    "  $r = New-Object FprobeWin32+RECT",
    "  [void][FprobeWin32]::GetWindowRect($proc.MainWindowHandle, [ref]$r)",
    "  $area = [long]($r.Right - $r.Left) * [long]($r.Bottom - $r.Top)",
    "  if ($area -gt $bestArea) { $bestArea = $area; $best = $proc }",
    "}",
    "$hwnd = $best.MainWindowHandle",
    "if ($Activate) {",
    "  if ([FprobeWin32]::IsIconic($hwnd)) { [void][FprobeWin32]::ShowWindow($hwnd, 9) }",
    "  [void][FprobeWin32]::SetForegroundWindow($hwnd)",
    "  Start-Sleep -Milliseconds 250",
    "} elseif ([FprobeWin32]::IsIconic($hwnd)) {",
    "  [void][FprobeWin32]::ShowWindow($hwnd, 9)",
    "  Start-Sleep -Milliseconds 250",
    "}",
    "$rect = New-Object FprobeWin32+RECT",
    "if (-not [FprobeWin32]::GetWindowRect($hwnd, [ref]$rect)) { throw 'GetWindowRect failed' }",
    "$w = [int]($rect.Right - $rect.Left)",
    "$h = [int]($rect.Bottom - $rect.Top)",
    'if ($w -le 0 -or $h -le 0) { throw "Invalid window rect ${w}x${h}" }',
    "$dir = Split-Path -Parent $OutPath",
    "if ($dir -and -not (Test-Path $dir)) { New-Item -ItemType Directory -Force -Path $dir | Out-Null }",
    "$bmp = New-Object System.Drawing.Bitmap $w, $h",
    "$g = [System.Drawing.Graphics]::FromImage($bmp)",
    "$method = 'PrintWindow'",
    "$ok = $false",
    "try {",
    "  $hdc = $g.GetHdc()",
    "  try { $ok = [FprobeWin32]::PrintWindow($hwnd, $hdc, 2) } finally { $g.ReleaseHdc($hdc) }",
    "} catch { $ok = $false }",
    "if (-not $ok) {",
    "  $g.Clear([System.Drawing.Color]::Transparent)",
    "  $g.CopyFromScreen($rect.Left, $rect.Top, 0, 0, (New-Object System.Drawing.Size $w, $h), [System.Drawing.CopyPixelOperation]::SourceCopy)",
    "  $method = 'CopyFromScreen'",
    "}",
    "$g.Dispose()",
    "$bmp.Save($OutPath, [System.Drawing.Imaging.ImageFormat]::Png)",
    "$bmp.Dispose()",
    "Write-Output (ConvertTo-Json -Compress @{ width = $w; height = $h; method = $method })",
    "",
  ].join("\r\n");
}

export async function runPowerShellScript(script: string): Promise<string> {
  const tmpFile = resolve(
    tmpdir(),
    `fprobe-winshot-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.ps1`
  );
  writeFileSync(tmpFile, script, "utf8");
  const runWith = (exe: string): Promise<string> =>
    new Promise((resolvePromise, rejectPromise) => {
      const child = spawn(
        exe,
        ["-NoLogo", "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", tmpFile],
        { windowsHide: true }
      );
      let stdout = "";
      let stderr = "";
      const timer = setTimeout(() => {
        child.kill();
        rejectPromise(new Error(`PowerShell window capture timed out after 30s`));
      }, 30000);
      child.stdout?.on("data", (chunk) => {
        stdout += String(chunk);
      });
      child.stderr?.on("data", (chunk) => {
        stderr += String(chunk);
      });
      child.on("error", (err: NodeJS.ErrnoException) => {
        clearTimeout(timer);
        if (err.code === "ENOENT" && exe === "pwsh") {
          runWith("powershell.exe").then(resolvePromise, rejectPromise);
        } else {
          rejectPromise(err);
        }
      });
      child.on("close", (code) => {
        clearTimeout(timer);
        if (code === 0) resolvePromise(stdout);
        else rejectPromise(new Error(`PowerShell exited with code ${code}: ${stderr || stdout}`));
      });
    });
  try {
    return await runWith("pwsh");
  } finally {
    rmSync(tmpFile, { force: true });
  }
}

export async function captureOsWindow(
  opts: { out: string; activate?: boolean },
  runPs?: (script: string) => Promise<string>
): Promise<OsCaptureResult> {
  const absOut = resolve(opts.out);
  mkdirSync(dirname(absOut), { recursive: true });
  const script = buildWindowCapturePs1(absOut, { activate: opts.activate });
  const output = await (runPs ?? runPowerShellScript)(script);
  const lines = output
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  const lastLine = lines[lines.length - 1];
  if (!lastLine) throw new Error("PowerShell capture produced no JSON output");
  let parsed: { width?: number; height?: number; method?: string };
  try {
    parsed = JSON.parse(lastLine) as { width?: number; height?: number; method?: string };
  } catch (err) {
    throw new Error(`Could not parse PowerShell capture output: ${lastLine}`, { cause: err });
  }
  if (typeof parsed.width !== "number" || typeof parsed.height !== "number") {
    throw new Error(`PowerShell capture JSON missing width/height: ${lastLine}`);
  }
  return {
    path: absOut,
    width: parsed.width,
    height: parsed.height,
    method: parsed.method || "PrintWindow",
  };
}
