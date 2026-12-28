import { describe, expect, test } from "bun:test";
import { buildMirrorSetExpression } from "./mirror.js";

function runExpr(expr: string, setup: { enabled: boolean; missingChunk?: boolean }) {
  const state = { enabled: setup.enabled };
  const calls: unknown[] = [];
  const A4 = { key: "A4", init: false };
  const m8453 = {
    X7: (p: { enabled: boolean; scope: string }) => () => {
      calls.push(p);
      if (p.scope !== "SESSION") throw new Error("non-session scope must never be used");
      state.enabled = p.enabled;
    },
  };
  const m384440 = { A4 };
  const atomStore = { get: () => state.enabled, set: () => {} };
  const reduxStore = {
    dispatch: (thunk: unknown) =>
      typeof thunk === "function" ? (thunk as () => void)() : undefined,
  };
  const rootFiber: Record<string, unknown> = {
    return: null,
    memoizedProps: { store: reduxStore },
    child: null,
    sibling: null,
  };
  const atomProvider: Record<string, unknown> = {
    return: rootFiber,
    memoizedProps: { value: atomStore },
    child: null,
    sibling: null,
  };
  rootFiber.child = atomProvider;
  const rootEl = { __reactContainer$k: { return: rootFiber } };
  const chunkArr: unknown[] = [];
  const pushOrig = chunkArr.push.bind(chunkArr);
  chunkArr.push = (...args: unknown[]) => {
    for (const a of args)
      if (Array.isArray(a) && typeof a[2] === "function")
        (a[2] as (r: unknown) => void)((id: number) => (id === 8453 ? m8453 : m384440));
    return pushOrig(...(args as never[]));
  };
  const win: Record<string, unknown> = setup.missingChunk
    ? {}
    : { rspackChunk_figma_web_bundler: chunkArr };
  const doc = {
    getElementById: (id: string) => (id === "react-page" ? rootEl : null),
    querySelector: () => null,
  };
  const fn = new Function("window", "document", `return (${expr});`);
  return { result: fn(win, doc), calls };
}

describe("buildMirrorSetExpression", () => {
  test("toggles session atom via Redux dispatch with scope SESSION only", () => {
    const on = runExpr(buildMirrorSetExpression(true), { enabled: false });
    expect(on.result).toMatchObject({ ok: true, enabled: true, scope: "SESSION" });
    expect(on.calls).toEqual([{ enabled: true, scope: "SESSION" }]);

    // Already at target: dispatches zero extra actions
    const noop = runExpr(buildMirrorSetExpression(true), { enabled: true });
    expect(noop.result).toMatchObject({ ok: true, enabled: true });
    expect(noop.calls).toEqual([]);
  });

  test("returns non-throwing ok:false when webpack chunk loader missing", () => {
    const r = runExpr(buildMirrorSetExpression(true), { enabled: false, missingChunk: true });
    expect(r.result.ok).toBe(false);
    expect(r.result.reason).toContain("chunk loader");
  });
});
