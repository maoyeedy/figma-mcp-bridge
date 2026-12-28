/**
 * Figma tab URL normalization for session tracking and tab matching.
 *
 * Figma mutates `location.href` via same-document `history.replaceState` on routine UI actions:
 * - `node-id`, `viewport`, `p`, `view` change on selection, pan/zoom and panel state;
 * - `t` is a short-lived multiplayer session token that rotates on transport reconnects;
 * - `localFileKey=LOCAL_...` is present only while a new draft settles onto its real file key.
 *
 * These are never full page reloads (CDP targetId and document survive). Comparison code should
 * match on stable identity (fileKey path or `localFileKey`), never full URL strings.
 */

const VOLATILE_PARAMS = new Set(["t", "viewport", "node-id", "p", "view"]);

export function canonicalFigmaUrl(raw: string): string {
  if (!raw) return raw;
  try {
    const u = new URL(raw);
    for (const p of VOLATILE_PARAMS) u.searchParams.delete(p);
    u.hash = "";
    u.searchParams.sort();
    // Drop trailing '?' left by empty query
    const q = u.searchParams.toString();
    return u.origin + u.pathname + (q ? `?${q}` : "");
  } catch {
    return raw.split("#")[0].split("?")[0];
  }
}

/** Extracts a stable identity key for a Figma tab URL: `key:<fileKey>` or `local:<localFileKey>`. */
export function figmaTabIdentity(raw: string): string | null {
  if (!raw) return null;
  try {
    const u = new URL(raw);
    if (!/(^|\.)figma\.com$/.test(u.hostname)) return null;
    const m = /^\/(?:design|board|file)\/([A-Za-z0-9]+)/.exec(u.pathname);
    if (m) return `key:${m[1]}`;
    const lfk = u.searchParams.get("localFileKey");
    if (lfk) return `local:${lfk}`;
    return u.origin + u.pathname;
  } catch {
    return null;
  }
}

/**
 * True when two Figma tab URLs refer to the same file/draft even after query-string rotation.
 * Priority: matching `localFileKey` -> matching canonical identity -> exact string.
 */
export function sameFigmaDocument(a: string, b: string): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  try {
    const ua = new URL(a);
    const ub = new URL(b);
    const la = ua.searchParams.get("localFileKey");
    const lb = ub.searchParams.get("localFileKey");
    if (la || lb) return !!(la && lb && la === lb);
    const ia = figmaTabIdentity(a);
    const ib = figmaTabIdentity(b);
    // When a URL has localFileKey=LOCAL_... and the other already navigated to /design/<key>,
    // both identities differ and we must not equate a draft with another draft of the same team.
    if (ia && ib && ia === ib) return true;
    // Path-only match when neither carries localFileKey (e.g. query churn after init)
    if (!la && !lb && canonicalFigmaUrl(a).split("?")[0] === canonicalFigmaUrl(b).split("?")[0]) {
      return true;
    }
    return false;
  } catch {
    return canonicalFigmaUrl(a) === canonicalFigmaUrl(b);
  }
}
