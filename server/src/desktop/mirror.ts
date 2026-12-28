import { connect, type Page } from "./cdp.js";

/**
 * Session-only Mirror DOM control ("Adapt content for screen readers") for Figma Desktop renderers.
 *
 * Figma's plugin sandbox cannot reach the editor's React/Redux state. Over CDP on port 9222 we dispatch
 * Figma's own Redux thunk (webpack module `8453` `X7({ enabled, scope: "SESSION" })`) on the renderer's
 * store and read the in-memory atom (`384440` `A4`). `scope: "SESSION"` never writes
 * `localStorage["enable.screenreader"]` and never sends `PUT /api/user`.
 */
export function buildMirrorSetExpression(enabled: boolean): string {
  return `(() => {
  const target = ${enabled ? "true" : "false"};
  const chunkKey = Object.keys(window).find((k) => /^rspackChunk_/.test(k) || /^webpackChunk/.test(k));
  if (!chunkKey || !Array.isArray(window[chunkKey])) {
    return { ok: false, reason: "Figma webpack chunk loader not found on window" };
  }
  let req = null;
  window[chunkKey].push([[Symbol("bridge-mirror")], {}, (r) => { req = r; }]);
  if (!req) return { ok: false, reason: "Could not obtain webpack module require" };
  let mod8453, mod384440;
  try {
    mod8453 = req(8453);
    mod384440 = req(384440);
  } catch (e) {
    return { ok: false, reason: "Figma accessibility modules 8453/384440 unavailable in this build" };
  }
  if (!mod8453 || typeof mod8453.X7 !== "function" || !mod384440 || !mod384440.A4) {
    return { ok: false, reason: "Figma accessibility action/atom exports missing" };
  }
  const rootEl = document.getElementById("react-page");
  let fiber = null;
  if (rootEl) {
    const cKey = Object.keys(rootEl).find((k) => k.startsWith("__reactContainer$"));
    if (cKey) fiber = rootEl[cKey];
  }
  if (!fiber) {
    const anyEl = document.querySelector("[data-fpl-component], button");
    const fKey = anyEl ? Object.keys(anyEl).find((k) => k.startsWith("__reactFiber$")) : null;
    if (anyEl && fKey) fiber = anyEl[fKey];
  }
  while (fiber && fiber.return) fiber = fiber.return;
  let atomStore = null, reduxStore = null;
  const stack = fiber ? [fiber] : [];
  let visited = 0;
  while (stack.length && (!atomStore || !reduxStore) && visited < 50000) {
    const f = stack.pop();
    visited++;
    const p = f && f.memoizedProps;
    if (!atomStore && p && p.value && typeof p.value.get === "function" && typeof p.value.set === "function") atomStore = p.value;
    if (!reduxStore && p && p.store && typeof p.store.dispatch === "function") reduxStore = p.store;
    if (f.child) stack.push(f.child);
    if (f.sibling) stack.push(f.sibling);
  }
  if (!atomStore || !reduxStore) return { ok: false, reason: "Redux or atom store not found" };
  if (atomStore.get(mod384440.A4) !== target) {
    reduxStore.dispatch(mod8453.X7({ enabled: target, scope: "SESSION" }));
  }
  return { ok: atomStore.get(mod384440.A4) === target, enabled: atomStore.get(mod384440.A4) === true, scope: "SESSION" };
})()`;
}

/** Enables/disables Mirror DOM on one Figma page target in memory only. */
export async function setPageMirrorDom(
  page: Page,
  enabled: boolean
): Promise<{ ok: boolean; enabled?: boolean; reason?: string }> {
  const session = await connect(page);
  try {
    const res = (await session.evaluate(buildMirrorSetExpression(enabled))) as {
      ok?: boolean;
      enabled?: boolean;
      reason?: string;
    };
    return {
      ok: res?.ok === true,
      enabled: res?.enabled,
      ...(res?.reason ? { reason: res.reason } : {}),
    };
  } finally {
    session.close();
  }
}

/**
 * Finds the best page target matching the bridge connection's file key / URL and sets Mirror DOM.
 * Matches by `/design|board/<fileKey>` first (survives `t`/`node-id`/`localFileKey` URL churn), then by URL.
 */
export async function setMirrorDomForFile(
  fileKey: string | undefined,
  url: string | undefined,
  enabled: boolean,
  listPagesFn: () => Promise<Page[]>
): Promise<{ ok: boolean; page?: Page; reason?: string }> {
  const pages = await listPagesFn();
  const fileKeyPath = fileKey && !fileKey.startsWith("unsaved-") ? fileKey : undefined;
  const pathMatch = fileKeyPath
    ? pages.find((p) => new RegExp(`/(?:design|file|board)/${fileKeyPath}([/?]|$)`).test(p.url))
    : undefined;
  const urlKey = url?.match(/\/(?:design|file|board)\/(\w+)/)?.[1];
  const urlMatch = urlKey
    ? pages.find((p) => new RegExp(`/(?:design|file|board)/${urlKey}([/?]|$)`).test(p.url))
    : undefined;
  const exactMatch = url ? pages.find((p) => p.url === url) : undefined;
  const target = pathMatch ?? urlMatch ?? exactMatch;
  if (!target) {
    return {
      ok: false,
      reason: `no open CDP page matched the connected file (fileKey=${fileKey ?? "?"}, url=${url ?? "?"})`,
    };
  }
  const res = await setPageMirrorDom(target, enabled);
  return { ...res, page: target };
}
