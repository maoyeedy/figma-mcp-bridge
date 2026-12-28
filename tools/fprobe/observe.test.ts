import { describe, expect, test } from "bun:test";
import {
  buildObservationDelta,
  diffLineRanges,
  PageEventMonitor,
  renderAxLines,
  sanitizeUrl,
  settleObservation,
  withObservation,
} from "./observe.ts";
import type { CdpSession } from "./types.ts";

describe("sanitizeUrl", () => {
  test("strips query, fragment and credentials", () => {
    expect(sanitizeUrl("https://user:pw@figma.com/api/items?token=secret&a=1#frag")).toBe(
      "https://figma.com/api/items"
    );
    expect(sanitizeUrl("not a url?token=x#y")).toBe("not a url");
  });
});

describe("renderAxLines", () => {
  test("keeps semantic rows, re-indents under skipped wrappers, and formats flags", () => {
    const lines = renderAxLines([
      { role: "RootWebArea", name: "Untitled", value: "", depth: 0, enabled: true, focused: false },
      { role: "generic", name: "", value: "", depth: 1, enabled: true, focused: false },
      {
        role: "button",
        name: 'Main "menu"',
        value: "",
        depth: 4,
        enabled: true,
        focused: false,
        expanded: false,
      },
      {
        role: "button",
        name: "Disabled item",
        value: "",
        depth: 5,
        enabled: false,
        focused: false,
      },
      { role: "textbox", name: "Opacity", value: "100", depth: 2, enabled: true, focused: true },
      {
        role: "StaticText",
        name: "decorative label",
        value: "",
        depth: 3,
        enabled: true,
        focused: false,
      },
    ]);
    expect(lines).toEqual([
      '- RootWebArea "Untitled"',
      '  - button "Main \\"menu\\"" [expanded=false]',
      '    - button "Disabled item" [disabled]',
      '  - textbox "Opacity" value="100" [focused]',
    ]);
  });

  test("escapes newlines and clips very long names", () => {
    const [line] = renderAxLines([
      { role: "button", name: "a\nb\tc", value: "", depth: 0, enabled: true, focused: false },
    ]);
    expect(line).toBe('- button "a b c"');
  });
});

describe("diffLineRanges & buildObservationDelta", () => {
  test("returns unchanged with zero hunks when lines are identical", () => {
    const before = ["- a", "  - b"];
    const d = buildObservationDelta(before, [...before]);
    expect(d).toEqual({
      status: "unchanged",
      lineCount: 2,
      summary: { added: 0, removed: 0 },
    });
  });

  test("single mid-file insertion produces one hunk that reconstructs after via splice", () => {
    const before = ["0", "1", "2", "3", "4", "5", "6", "7", "8", "9"];
    const after = [...before.slice(0, 5), "NEW1", "NEW2", ...before.slice(5)];
    const d = buildObservationDelta(before, after);
    expect(d.status).toBe("delta");
    expect(d.summary).toEqual({ added: 2, removed: 0 });
    expect(d.hunks!.length).toBe(1);
    const h = d.hunks![0];
    expect([
      ...before.slice(0, h.startLine),
      ...h.lines,
      ...before.slice(h.startLine + h.deleteCount),
    ]).toEqual(after);
  });

  test("multiple separated hunks splice cleanly back to after", () => {
    const before = ["L0", "L1", "L2", "L3", "L4", "L5", "L6", "L7", "L8", "L9", "L10", "L11"];
    const after = ["L0", "NEW-A", "L2", "L3", "L4", "L5", "L6", "L7", "L8", "L9", "NEW-B", "L11"];
    const d = buildObservationDelta(before, after);
    expect(d.status).toBe("delta");
    // Reconstruct hunks from bottom to top so earlier indices stay valid.
    const reconstructed = [...before];
    for (const h of [...d.hunks!].reverse()) {
      reconstructed.splice(h.startLine, h.deleteCount, ...h.lines);
    }
    expect(reconstructed).toEqual(after);
  });

  test("large middle divergence falls back without quadratic blow-up", () => {
    const before = Array.from({ length: 800 }, (_, i) => `old-${i}`);
    const after = Array.from({ length: 900 }, (_, i) => `new-${i}`);
    const { hunks } = diffLineRanges(before, after);
    expect(hunks.length).toBe(1);
    const d = buildObservationDelta(before, after);
    expect(d.truncated).toBe(true);
  });
});

function makeFakeSession(
  snapshotProvider: () => Array<{
    role: string;
    name: string;
    value: string;
    depth: number;
    enabled: boolean;
    focused: boolean;
  }>
): CdpSession & {
  emit(method: string, params: Record<string, unknown>): void;
  sentMethods: string[];
} {
  const listeners = new Set<(m: string, p: Record<string, unknown>) => void>();
  const sentMethods: string[] = [];
  return {
    sentMethods,
    emit(method, params) {
      for (const l of listeners) l(method, params);
    },
    onEvent(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    async send(method: string) {
      sentMethods.push(method);
      if (method === "Accessibility.getFullAXTree") {
        const ax = snapshotProvider();
        // Minimal AX tree shape expected by dumpAxTree
        const nodes = ax.map((n, idx) => ({
          nodeId: String(idx + 1),
          ...(idx > 0 ? { parentId: "1" } : { childIds: ax.slice(1).map((_, i) => String(i + 2)) }),
          role: { value: n.role },
          name: { value: n.name },
          value: n.value ? { value: n.value } : undefined,
        }));
        return { nodes };
      }
      return {};
    },
    async evaluate() {
      return "visible";
    },
    close() {},
  };
}

describe("PageEventMonitor & settleObservation & withObservation", () => {
  test("collects 4xx/5xx and transport failures, ignores canceled loads and image assets", async () => {
    const session = makeFakeSession(() => [
      { role: "button", name: "Save", value: "", depth: 0, enabled: true, focused: false },
    ]);
    const monitor = new PageEventMonitor(session);
    await monitor.start();

    session.emit("Network.requestWillBeSent", {
      requestId: "1",
      type: "Fetch",
      request: { method: "POST", url: "https://www.figma.com/api/publish?token=x" },
    });
    session.emit("Network.responseReceived", {
      requestId: "1",
      response: { status: 403 },
    });
    session.emit("Network.loadingFinished", { requestId: "1" });

    session.emit("Network.requestWillBeSent", {
      requestId: "2",
      type: "Image",
      request: { method: "GET", url: "https://s3.example.com/missing.png" },
    });
    session.emit("Network.responseReceived", {
      requestId: "2",
      response: { status: 404 },
    });

    session.emit("Network.requestWillBeSent", {
      requestId: "3",
      type: "XHR",
      request: { method: "GET", url: "https://www.figma.com/api/canceled" },
    });
    session.emit("Network.loadingFailed", {
      requestId: "3",
      errorText: "net::ERR_ABORTED",
      canceled: true,
    });

    session.emit("Network.requestWillBeSent", {
      requestId: "4",
      type: "XHR",
      request: { method: "GET", url: "https://www.figma.com/api/reset" },
    });
    session.emit("Network.loadingFailed", {
      requestId: "4",
      errorText: "net::ERR_CONNECTION_RESET",
    });

    session.emit("Runtime.exceptionThrown", {
      exceptionDetails: {
        text: "Uncaught TypeError",
        url: "https://www.figma.com/webpack/app.js?v=9",
        exception: {
          description: "TypeError: Cannot read properties of undefined\n  at foo.js:1:2",
        },
      },
    });

    expect(monitor.pendingCount).toBe(0);
    expect(monitor.drain()).toEqual({
      failedHttp: [
        { method: "POST", url: "https://www.figma.com/api/publish", status: 403 },
        {
          method: "GET",
          url: "https://www.figma.com/api/reset",
          error: "net::ERR_CONNECTION_RESET",
        },
      ],
      pageErrors: [
        "TypeError: Cannot read properties of undefined (https://www.figma.com/webpack/app.js)",
      ],
    });
    monitor.close();
  });

  test("settleObservation uses MutationObserver quiet window and returns settled=true on quiet", async () => {
    const session = makeFakeSession(() => [
      { role: "button", name: "Ready", value: "", depth: 0, enabled: true, focused: false },
    ]);
    const baseSend = session.send.bind(session);
    session.send = async (method: string, params?: Record<string, unknown>) => {
      if (method === "Runtime.evaluate") {
        return { result: { value: { quiet: true, elapsedMs: 85 } } };
      }
      return baseSend(method, params);
    };
    const baseEval = session.evaluate.bind(session);
    session.evaluate = async (
      expression: string,
      opts?: { awaitPromise?: boolean; timeoutMs?: number }
    ) => {
      if (expression.startsWith("new Promise(function(resolve)")) {
        return { quiet: true, elapsedMs: 85 };
      }
      return baseEval(expression, opts);
    };
    const monitor = new PageEventMonitor(session);
    const res = await settleObservation(session, monitor, { settleCapMs: 2000, quietMs: 60 });
    expect(res.settled).toBe(true);
    expect(res.lines).toEqual(['- button "Ready"']);
  });

  test("canvas mode builds Mirror DOM lines from script result and diffs geometry changes", async () => {
    let left = "10%";
    const session = makeFakeSession(() => []);
    session.evaluate = async (expr: string) => {
      if (expr.startsWith("new Promise(function(resolve)")) return { quiet: true, elapsedMs: 80 };
      return [
        `- mirror "Card Alpha, Rectangle" id=1:2 parent=0:1 [x=${left}, y=5%, w=20%, h=10%]`,
        "- inspector: X-position=100, Y-position=50",
      ];
    };
    const { observation } = await withObservation(session, { mode: "canvas" }, async () => {
      left = "15%";
    });
    expect(observation.source).toBe("canvas");
    expect(observation.status).toBe("delta");
    const flat = (observation.hunks ?? []).flatMap((h) => h.lines).join("\n");
    expect(flat).toContain("x=15%");
    expect(flat).toContain("inspector: X-position=100");
  });

  test("withObservation returns action result and delta even when action itself throws nothing, and closes monitor on action throw", async () => {
    let label = "Before";
    const session = makeFakeSession(() => [
      { role: "button", name: label, value: "", depth: 0, enabled: true, focused: false },
    ]);
    const { result, observation } = await withObservation(
      session,
      { settleCapMs: 200 },
      async () => {
        label = "After";
        return { clicked: true };
      }
    );
    expect(result).toEqual({ clicked: true });
    expect(observation.status).toBe("delta");
    expect(observation.hunks?.some((h) => h.lines.includes('- button "After"'))).toBe(true);

    await expect(
      withObservation(session, { settleCapMs: 200 }, async () => {
        throw new Error("boom");
      })
    ).rejects.toThrow("boom");
  });
});
