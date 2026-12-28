import { describe, expect, test } from "bun:test";
import { getMirrorStatus, setMirrorSessionOnly, withSessionMirror } from "./mirror.ts";
import type { CdpSession } from "./types.ts";

function createMirrorHarness(
  initialEnabled = false,
  opts?: { omitStores?: boolean; omitChunk?: boolean }
) {
  const atomState: Record<string, boolean> = { A4: initialEnabled };
  let serverWrites = 0;
  const lsStore: Record<string, string> = {};
  let lsWrites = 0;
  const localStorage = {
    getItem: (k: string) => (k in lsStore ? lsStore[k] : null),
    setItem: (k: string, v: string) => {
      lsWrites++;
      lsStore[k] = String(v);
    },
  };

  const atomStore = {
    get: (atom: { key: string }) => atomState[atom.key],
    set: (atom: { key: string }, val: boolean) => {
      atomState[atom.key] = val;
    },
  };

  const A4 = { key: "A4", init: false };
  const modules: Record<number, unknown> = {
    8453: {
      X7: (payload: { enabled: boolean; scope: string }) => (dispatch: unknown) => {
        void dispatch;
        if (payload.scope === "SESSION") {
          atomState.A4 = payload.enabled;
          return;
        }
        // Mimic Figma's PERSISTENT branch (which we must NEVER trigger)
        localStorage.setItem("enable.screenreader", payload.enabled ? "1" : "0");
        serverWrites++;
        atomState.A4 = payload.enabled;
      },
    },
    384440: { A4 },
  };

  const req = (id: number) => {
    if (!(id in modules)) throw new Error("Cannot find module " + id);
    return modules[id];
  };

  const chunkArray: unknown[] = [];
  const origPush = chunkArray.push.bind(chunkArray);
  chunkArray.push = (...args: unknown[]) => {
    for (const arg of args) {
      if (Array.isArray(arg) && typeof arg[2] === "function") {
        (arg[2] as (r: unknown) => void)(req);
      }
    }
    return origPush(...(args as never[]));
  };

  const win: Record<string, unknown> = {};
  if (!opts?.omitChunk) win.rspackChunk_figma_web_bundler = chunkArray;

  // Fake React fiber root (tag 3 HostRoot -> child Provider atomStore -> child Provider reduxStore)
  const reduxStore = {
    dispatch: (action: unknown) =>
      typeof action === "function"
        ? action(
            () => {},
            () => {}
          )
        : undefined,
  };
  const rootFiber: Record<string, unknown> = {
    return: null,
    child: null,
    sibling: null,
    memoizedProps: {},
  };
  const providerAtom: Record<string, unknown> = {
    return: rootFiber,
    memoizedProps: opts?.omitStores ? {} : { value: atomStore },
    child: null,
    sibling: null,
  };
  const providerRedux: Record<string, unknown> = {
    return: providerAtom,
    memoizedProps: opts?.omitStores ? {} : { store: reduxStore },
    child: null,
    sibling: null,
  };
  rootFiber.child = providerAtom;
  providerAtom.child = providerRedux;

  const reactPage = {
    __reactContainer$test: { return: rootFiber, ...rootFiber },
  };

  const documentObj = {
    getElementById: (id: string) => (id === "react-page" ? reactPage : null),
    querySelectorAll: (sel: string) => {
      if (sel === "[data-nodeid]") {
        return Array.from({ length: atomState.A4 ? 3 : 0 }, () => ({}));
      }
      if (sel.startsWith("[data-fpl-component]")) return [reactPage];
      return [];
    },
  };

  const evalScript = (src: string) =>
    new Function("window", "document", "localStorage", "Symbol", `return (${src});`)(
      win,
      documentObj,
      localStorage,
      Symbol
    );

  const session: CdpSession = {
    send: async () => ({}),
    evaluate: async (expr: string) => evalScript(expr),
    close: () => {},
  };

  return {
    session,
    atomState,
    get lsWrites() {
      return lsWrites;
    },
    get serverWrites() {
      return serverWrites;
    },
  };
}

describe("mirror.ts session-only Mirror DOM control", () => {
  test("setMirrorSessionOnly toggles atom in memory with scope SESSION and never touches localStorage or /api/user", async () => {
    const h = createMirrorHarness(false);
    expect(await getMirrorStatus(h.session)).toMatchObject({ supported: true, enabled: false });

    const on = await setMirrorSessionOnly(h.session, true);
    expect(on).toMatchObject({
      ok: true,
      supported: true,
      previous: false,
      enabled: true,
      scope: "SESSION",
      persistedToServer: false,
    });
    expect(h.atomState.A4).toBe(true);
    expect(h.lsWrites).toBe(0);
    expect(h.serverWrites).toBe(0);

    const off = await setMirrorSessionOnly(h.session, false);
    expect(off.ok).toBe(true);
    expect(h.atomState.A4).toBe(false);
    expect(h.lsWrites).toBe(0);
    expect(h.serverWrites).toBe(0);
  });

  test("withSessionMirror restores prior enabled state even when action throws, and leaves already-enabled state alone", async () => {
    const h = createMirrorHarness(false);
    await expect(
      withSessionMirror(h.session, async () => {
        expect(h.atomState.A4).toBe(true);
        throw new Error("action failed");
      })
    ).rejects.toThrow("action failed");
    expect(h.atomState.A4).toBe(false);

    const h2 = createMirrorHarness(true);
    const res = await withSessionMirror(h2.session, async () => {
      expect(h2.atomState.A4).toBe(true);
      return 42;
    });
    expect(res).toEqual({ result: 42, mirrorWasEnabled: true, mirrorChanged: false });
    expect(h2.atomState.A4).toBe(true);
  });

  test("reports clear supported:false reasons when chunk loader or stores are missing", async () => {
    const noChunk = createMirrorHarness(false, { omitChunk: true });
    const st1 = await getMirrorStatus(noChunk.session);
    expect(st1.supported).toBe(false);
    expect(st1.reason).toContain("rspackChunk");

    const noStores = createMirrorHarness(false, { omitStores: true });
    const st2 = await getMirrorStatus(noStores.session);
    expect(st2.supported).toBe(false);
    expect(st2.reason).toContain("store");
  });
});
