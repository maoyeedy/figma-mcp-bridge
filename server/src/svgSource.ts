export const SVG_FETCH_TIMEOUT_MS = 15_000;
export const MAX_SVG_REDIRECTS = 2;

const ICONIFY_API_ORIGIN = "https://api.iconify.design";
const ICONIFY_CACHE_TTL_MS = 5 * 60_000;
const ICONIFY_CACHE_MAX_ENTRIES = 200;

/**
 * Iconify `<prefix>:<name>` (e.g. `lucide:home`, `mdi:arrow-left`).
 * Prefix is >= 2 chars so a Windows drive (`C:`) can never match, and strings
 * with path separators or a `.svg` suffix are treated as file paths instead.
 */
const ICONIFY_NAME_RE = /^[a-z0-9]{2,}(?:-[a-z0-9]+)*:[a-z0-9]+(?:[-_][a-z0-9]+)*$/i;

const SVG_PROLOG_TOKENS: ReadonlyArray<readonly [open: string, close: string]> = [
  ["<?xml", "?>"],
  ["<!--", "-->"],
  ["<!DOCTYPE", ">"],
];

export type SvgSourceDeps = {
  maxBytes: number;
  readLocalFile: (source: string, workspaceRoot: string) => Promise<Buffer>;
  fetchRemoteSvg: (url: string) => Promise<Buffer>;
};

type CacheEntry = { svgText: string; expiresAt: number };
const iconifyCache = new Map<string, CacheEntry>();

export function clearIconifySvgCache(): void {
  iconifyCache.clear();
}

function stripLeadingBomAndWhitespace(source: string): string {
  return source.replace(/^\uFEFF/, "").trimStart();
}

/** File paths never start with `<`, so anything that does is treated as inline markup. */
function isInlineMarkup(source: string): boolean {
  return stripLeadingBomAndWhitespace(source).startsWith("<");
}

/**
 * Checks whether text has an `<svg>` root after the XML prolog vector editors
 * emit: an optional BOM, XML declaration, comments, and DOCTYPE. This is a
 * cheap pre-check for a clear error (and rejects HTML pages); Figma performs
 * the full parse.
 */
export function hasSvgRoot(source: string): boolean {
  let rest = stripLeadingBomAndWhitespace(source);
  for (;;) {
    const token = SVG_PROLOG_TOKENS.find(([open]) => rest.startsWith(open));
    if (!token) break;
    const [open, close] = token;
    const end = rest.indexOf(close, open.length);
    if (end === -1) return false;
    rest = rest.slice(end + close.length).trimStart();
  }
  return /^<svg[\s/>]/.test(rest);
}

/** Returns the Iconify `{ prefix, name }` for a valid icon name, or null. */
export function parseIconifyName(source: string): { prefix: string; name: string } | null {
  const trimmed = source.trim();
  if (
    !ICONIFY_NAME_RE.test(trimmed) ||
    trimmed.includes("\\") ||
    trimmed.includes("/") ||
    trimmed.toLowerCase().endsWith(".svg")
  ) {
    return null;
  }
  const [prefix, name] = trimmed.split(":");
  return { prefix: prefix.toLowerCase(), name: name.toLowerCase() };
}

function validateSvgText(svgText: string, maxBytes: number): string {
  if (Buffer.byteLength(svgText, "utf8") > maxBytes) {
    throw new Error("SVG source exceeds the " + maxBytes + " byte bridge limit");
  }
  if (!hasSvgRoot(svgText)) {
    throw new Error("SVG source must begin with an <svg> element (not HTML or another format)");
  }
  return svgText;
}

/**
 * Resolves `create_svg` source into SVG markup: inline `<svg>`, Iconify
 * `<prefix>:<name>`, http(s) URL, or a workspace-local SVG file (via deps).
 */
export async function resolveSvgSource(
  source: string,
  workspaceRoot: string,
  deps: SvgSourceDeps
): Promise<string> {
  if (isInlineMarkup(source)) {
    return validateSvgText(source, deps.maxBytes);
  }

  const trimmed = source.trim();
  const icon = parseIconifyName(trimmed);
  if (icon) {
    // Iconify defaults to width="1em" height="1em" (which Figma imports at 12px); ask for 24x24.
    const url = `${ICONIFY_API_ORIGIN}/${icon.prefix}/${icon.name}.svg?width=24&height=24`;
    const now = Date.now();
    const cached = iconifyCache.get(url);
    if (cached && cached.expiresAt > now) {
      iconifyCache.delete(url);
      iconifyCache.set(url, cached);
      return cached.svgText;
    }
    const bytes = await deps.fetchRemoteSvg(url);
    if (bytes.length > deps.maxBytes) {
      throw new Error("SVG source exceeds the " + deps.maxBytes + " byte bridge limit");
    }
    const svgText = validateSvgText(bytes.toString("utf8"), deps.maxBytes);
    for (const [key, entry] of iconifyCache) {
      if (entry.expiresAt <= now) iconifyCache.delete(key);
    }
    iconifyCache.set(url, { svgText, expiresAt: now + ICONIFY_CACHE_TTL_MS });
    while (iconifyCache.size > ICONIFY_CACHE_MAX_ENTRIES) {
      const oldest = iconifyCache.keys().next().value;
      if (oldest === undefined) break;
      iconifyCache.delete(oldest);
    }
    return svgText;
  }

  if (/^https?:\/\//i.test(trimmed)) {
    const bytes = await deps.fetchRemoteSvg(trimmed);
    if (bytes.length > deps.maxBytes) {
      throw new Error("SVG source exceeds the " + deps.maxBytes + " byte bridge limit");
    }
    return validateSvgText(bytes.toString("utf8"), deps.maxBytes);
  }

  // Non-http(s) URL schemes (data:, file:, ftp:) are never local paths; Windows
  // drive letters (`C:\`) have a 1-char scheme and are left to readLocalFile.
  if (/^[a-z][a-z0-9+.-]{1,}:/i.test(trimmed) && !trimmed.includes("\\")) {
    throw new Error(`SVG URL must use http or https: ${source}`);
  }

  const bytes = await deps.readLocalFile(source, workspaceRoot);
  return validateSvgText(bytes.toString("utf8"), deps.maxBytes);
}
