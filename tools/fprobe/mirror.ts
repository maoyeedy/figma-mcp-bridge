/**
 * Session-only Mirror DOM control for Figma Desktop (`Adapt content for screen readers`).
 *
 * Figma renders a React "Mirror DOM" (`[data-nodeid]` elements) mirroring a window of the canvas
 * scenegraph when its internal accessibility atom is enabled. The Preferences switch can be
 * disabled by Figma's platform gate, and `PERSISTENT` scope writes `localStorage["enable.screenreader"]`
 * and `PUT /api/user { enable_screenreader }`.
 *
 * Here we dispatch Figma's own Redux thunk (webpack module `8453` `X7({ enabled, scope: "SESSION" })`)
 * on the live Redux store found through the React fiber root. Scope `"SESSION"` only sets the in-memory
 * atom (`384440` `A4`) -- it never writes localStorage and never calls `/api/user`, and resets on reload.
 *
 * Module IDs are Figma webpack build IDs (verified on Figma Desktop `126.13.7`). Failures return a clear
 * `supported: false` reason rather than throwing inside the Figma page.
 */
import type { CdpSession } from "./types.ts";

/** Core browser-side body shared by status/get and set scripts. */
const MIRROR_HELPERS_BODY = String.raw`
function findModuleReq() {
  var chunkKey = Object.keys(window).find(function (k) {
    return /^rspackChunk_/.test(k) || /^webpackChunk/.test(k);
  });
  if (!chunkKey || !Array.isArray(window[chunkKey])) return null;
  var req = null;
  window[chunkKey].push([[Symbol("fprobe-mirror")], {}, function (r) { req = r; }]);
  return req;
}

function findStores() {
  var rootEl = document.getElementById("react-page");
  var fiber = null;
  if (rootEl) {
    var cKey = Object.keys(rootEl).find(function (k) { return k.indexOf("__reactContainer$") === 0; });
    if (cKey) fiber = rootEl[cKey];
  }
  if (!fiber) {
    var anyEl = Array.prototype.slice.call(document.querySelectorAll("[data-fpl-component], button, div")).find(function (el) {
      return Object.keys(el).some(function (k) { return k.indexOf("__reactFiber$") === 0; });
    });
    if (anyEl) {
      var fKey = Object.keys(anyEl).find(function (k) { return k.indexOf("__reactFiber$") === 0; });
      fiber = anyEl[fKey];
    }
  }
  while (fiber && fiber.return) fiber = fiber.return;
  if (!fiber) return null;

  var atomStore = null;
  var reduxStore = null;
  var stack = [fiber];
  var visited = 0;
  while (stack.length && (!atomStore || !reduxStore) && visited < 50000) {
    var f = stack.pop();
    visited++;
    var props = f && f.memoizedProps;
    if (!atomStore && props && props.value && typeof props.value.get === "function" && typeof props.value.set === "function") {
      atomStore = props.value;
    }
    if (!reduxStore && props && props.store && typeof props.store.dispatch === "function") {
      reduxStore = props.store;
    }
    if (f.child) stack.push(f.child);
    if (f.sibling) stack.push(f.sibling);
  }
  if (!atomStore || !reduxStore) return null;
  return { atomStore: atomStore, reduxStore: reduxStore };
}

function getMirrorContext() {
  var req = findModuleReq();
  if (!req) return { ok: false, reason: "Figma webpack chunk loader (rspackChunk_*) not found on window" };
  var mod8453, mod384440;
  try {
    mod8453 = req(8453);
    mod384440 = req(384440);
  } catch (e) {
    return { ok: false, reason: "Figma accessibility module IDs 8453/384440 not loaded in this build" };
  }
  if (!mod8453 || typeof mod8453.X7 !== "function" || !mod384440 || !mod384440.A4) {
    return { ok: false, reason: "Figma accessibility action/atom exports missing (expected X7 and A4)" };
  }
  var stores = findStores();
  if (!stores) return { ok: false, reason: "Redux store or atom store not found in React fiber tree" };
  return { ok: true, m8453: mod8453, A4: mod384440.A4, atomStore: stores.atomStore, reduxStore: stores.reduxStore };
}
`;

export interface MirrorStatus {
  supported: boolean;
  enabled: boolean;
  mirrorNodeCount: number;
  localStorageFlag: string | null;
  reason?: string;
}

export function buildMirrorStatusScript(): string {
  return `(function(){\n${MIRROR_HELPERS_BODY}\nreturn (function(){\n${String.raw`
  var ctx = getMirrorContext();
  var count = document.querySelectorAll("[data-nodeid]").length;
  var ls = null;
  try { ls = localStorage.getItem("enable.screenreader"); } catch (e) {}
  if (!ctx.ok) return { supported: false, enabled: false, mirrorNodeCount: count, localStorageFlag: ls, reason: ctx.reason };
  return { supported: true, enabled: ctx.atomStore.get(ctx.A4) === true, mirrorNodeCount: count, localStorageFlag: ls };
`}\n})();\n})()`;
}

export function buildMirrorSetScript(enabled: boolean): string {
  return `(function(){\n${MIRROR_HELPERS_BODY}\nreturn (function(){\n${String.raw`
  var target = ${enabled ? "true" : "false"};
  var ctx = getMirrorContext();
  if (!ctx.ok) return { ok: false, supported: false, enabled: false, reason: ctx.reason };
  var previous = ctx.atomStore.get(ctx.A4) === true;
  if (previous !== target) {
    ctx.reduxStore.dispatch(ctx.m8453.X7({ enabled: target, scope: "SESSION" }));
  }
  var now = ctx.atomStore.get(ctx.A4) === true;
  var ls = null;
  try { ls = localStorage.getItem("enable.screenreader"); } catch (e) {}
  return {
    ok: now === target,
    supported: true,
    previous: previous,
    enabled: now,
    localStorageFlag: ls,
    scope: "SESSION",
    persistedToServer: false
  };
`}\n})();\n})()`;
}

export interface MirrorSetResult {
  ok: boolean;
  supported: boolean;
  previous?: boolean;
  enabled: boolean;
  localStorageFlag?: string | null;
  scope?: string;
  persistedToServer?: boolean;
  reason?: string;
}

export async function getMirrorStatus(session: CdpSession): Promise<MirrorStatus> {
  return (await session.evaluate(buildMirrorStatusScript())) as MirrorStatus;
}

/** Enables/disables Mirror DOM in memory only (`scope: "SESSION"`). */
export async function setMirrorSessionOnly(
  session: CdpSession,
  enabled: boolean
): Promise<MirrorSetResult> {
  return (await session.evaluate(buildMirrorSetScript(enabled))) as MirrorSetResult;
}

/**
 * Enables session-only Mirror DOM if not already enabled, returning a restore callback that
 * restores the exact prior state. Never touches localStorage or the server.
 */
export async function withSessionMirror<T>(
  session: CdpSession,
  action: () => Promise<T>,
  enabled = true
): Promise<{ result: T; mirrorWasEnabled: boolean; mirrorChanged: boolean }> {
  const before = await setMirrorSessionOnly(session, enabled);
  if (!before.supported || !before.ok) {
    throw new Error(
      `Cannot ${enabled ? "enable" : "disable"} session-only Mirror DOM: ${before.reason ?? `atom state is ${before.enabled}`}`
    );
  }
  const mirrorWasEnabled = before.previous === true;
  const mirrorChanged = mirrorWasEnabled !== enabled;
  try {
    if (mirrorChanged) {
      // Mirror DOM mounts on React commit + rAF; allow it to settle before taking an observation baseline.
      await new Promise((r) => setTimeout(r, 400));
    }
    const result = await action();
    return { result, mirrorWasEnabled, mirrorChanged };
  } finally {
    if (mirrorChanged) {
      await setMirrorSessionOnly(session, mirrorWasEnabled).catch(() => undefined);
    }
  }
}
