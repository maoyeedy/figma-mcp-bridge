import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { VERSION } from "../version.js";

/**
 * Figma keeps the absolute path of an imported plugin. The package carries the built plugin and
 * copies it to one fixed folder, so upgrades and moved checkouts never break that path.
 */

export const PLUGIN_NAME = "Figma MCP Bridge";
const PLUGIN_ID = "figma-mcp-bridge";
const FILES = ["dist/code.js", "dist/index.html", "manifest.json"];

const bundled = path.join(import.meta.dirname, "../plugin");
export const pluginDir = path.join(
  process.env.LOCALAPPDATA ?? path.join(homedir(), ".local/share"),
  "figma-mcp-bridge",
  "plugin"
);
const STAMP = "version.txt";

interface LocalFile {
  id: number;
  manifestPath: string;
  lastKnownName?: string;
  lastKnownPluginId?: string;
  fileMetadata:
    | { type: "manifest"; codeFileId: number; uiFileIds: number[] }
    | { type: "code" | "ui"; manifestFileId: number };
  cachedContainsWidget?: boolean;
}

export interface FigmaSettings {
  localFileExtensions?: LocalFile[];
}

function filesMatch(dir: string, source: string): boolean {
  return FILES.every((file) => {
    const installed = path.join(dir, file);
    return (
      existsSync(installed) && readFileSync(installed).equals(readFileSync(path.join(source, file)))
    );
  });
}

export function pluginCurrent(): boolean {
  return filesMatch(pluginDir, bundled);
}

/** Content hash of a plugin's files, in fixed order so a rebuild with the same version changes it. */
export function bundledPluginHash(source = bundled): string {
  const hash = createHash("sha256");
  for (const file of FILES) {
    hash
      .update(file)
      .update("\0")
      .update(readFileSync(path.join(source, file)))
      .update("\0");
  }
  return hash.digest("hex");
}

/** Trimmed contents of the installed `version.txt` stamp, or undefined when there is none. */
export function pluginStamp(dir = pluginDir): string | undefined {
  const stamp = path.join(dir, STAMP);
  return existsSync(stamp) ? readFileSync(stamp, "utf8").trim() : undefined;
}

export function installPlugin(): void {
  mkdirSync(path.join(pluginDir, "dist"), { recursive: true });
  for (const file of FILES) copyFileSync(path.join(bundled, file), path.join(pluginDir, file));
  writeFileSync(path.join(pluginDir, STAMP), `${VERSION} ${bundledPluginHash()}\n`);
}

export function isNewer(candidate: string, installed: string): boolean {
  return candidate.localeCompare(installed, "en", { numeric: true }) > 0;
}

/**
 * Whether this package carries a different or later plugin than the installed one. Never true for a
 * later installed version, so a published server cannot undo a plugin installed from a checkout.
 * Same-version stamps carry a content hash; legacy stamps (version only) compare file bytes.
 */
export function pluginOutdated(dir = pluginDir, source = bundled): boolean {
  const stamp = pluginStamp(dir);
  if (!stamp) return false;
  const [installedVersion = "", stampHash] = stamp.split(/\s+/);
  if (isNewer(installedVersion, VERSION)) return false;
  if (isNewer(VERSION, installedVersion)) return true;
  try {
    if (stampHash) return stampHash !== bundledPluginHash(source);
    return !filesMatch(dir, source);
  } catch {
    // No bundled plugin in this package: nothing to replace the installed one with.
    return false;
  }
}

/**
 * Does what "Import plugin from manifest" does: points Figma's settings at the plugin in `dir`.
 * @returns Whether the settings changed.
 */
export function registerPlugin(settings: FigmaSettings, dir: string): boolean {
  const manifestPath = path.win32.join(dir, "manifest.json");
  const codePath = path.win32.join(dir, "dist", "code.js");
  const uiPath = path.win32.join(dir, "dist", "index.html");
  const files = (settings.localFileExtensions ??= []);
  const imports = files.flatMap((file) =>
    file.lastKnownPluginId === PLUGIN_ID && file.fileMetadata.type === "manifest"
      ? [{ id: file.id, ...file.fileMetadata }]
      : []
  );

  if (imports.length === 0) {
    const id = Math.max(0, ...files.map((file) => file.id)) + 1;
    files.push(
      {
        id,
        manifestPath,
        lastKnownName: PLUGIN_NAME,
        lastKnownPluginId: PLUGIN_ID,
        fileMetadata: { type: "manifest", codeFileId: id + 1, uiFileIds: [id + 2] },
        cachedContainsWidget: false,
      },
      { id: id + 1, manifestPath: codePath, fileMetadata: { type: "code", manifestFileId: id } },
      { id: id + 2, manifestPath: uiPath, fileMetadata: { type: "ui", manifestFileId: id } }
    );
    return true;
  }

  const targets = new Map<number, string>();
  for (const { id, codeFileId, uiFileIds } of imports) {
    targets.set(id, manifestPath).set(codeFileId, codePath);
    for (const uiFileId of uiFileIds) targets.set(uiFileId, uiPath);
  }
  let changed = false;
  for (const file of files) {
    const target = targets.get(file.id) ?? file.manifestPath;
    if (file.manifestPath !== target) changed = true;
    file.manifestPath = target;
  }
  return changed;
}

export const settingsFile = path.join(process.env.APPDATA ?? "", "Figma", "settings.json");

export function readSettings(): FigmaSettings {
  return JSON.parse(readFileSync(settingsFile, "utf8"));
}

/** Figma must be closed: it rewrites this file on exit. */
export function saveSettings(settings: FigmaSettings, file = settingsFile): void {
  copyFileSync(file, file + ".bak");
  writeFileSync(file, JSON.stringify(settings));
}
