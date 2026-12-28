import { afterEach, describe, expect, test } from "bun:test";
import { connectCdp, pickTarget, summarizeTab } from "./cdp";
import type { TargetInfo } from "./types";

// Fake WebSocket injected on globalThis for offline tests
class FakeWebSocket {
  static OPEN = 1;
  static CONNECTING = 0;
  static instances: FakeWebSocket[] = [];
  static autoReply:
    ((msg: { id: number; method: string; params: Record<string, unknown> }) => unknown) | null =
    null;

  readyState = FakeWebSocket.CONNECTING;
  onopen: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onclose: (() => void) | null = null;
  onmessage: ((ev: { data: string }) => void) | null = null;
  sent: Array<{ id: number; method: string; params: Record<string, unknown> }> = [];
  closed = false;

  constructor(public url: string) {
    FakeWebSocket.instances.push(this);
    queueMicrotask(() => {
      if (!this.closed) {
        this.readyState = FakeWebSocket.OPEN;
        this.onopen?.();
      }
    });
  }

  send(data: string) {
    const msg = JSON.parse(data);
    this.sent.push(msg);
    const reply = FakeWebSocket.autoReply?.(msg);
    if (reply !== undefined) {
      queueMicrotask(() =>
        this.onmessage?.({ data: JSON.stringify({ id: msg.id, result: reply }) })
      );
    }
  }

  close() {
    this.closed = true;
    this.readyState = 3;
    queueMicrotask(() => this.onclose?.());
  }
}

const originalWs = globalThis.WebSocket;
const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.WebSocket = originalWs;
  globalThis.fetch = originalFetch;
  FakeWebSocket.instances = [];
  FakeWebSocket.autoReply = null;
});

function useFakeWs() {
  globalThis.WebSocket = FakeWebSocket as unknown as typeof WebSocket;
}

const targets: TargetInfo[] = [
  {
    id: "t1",
    targetId: "t1",
    type: "page",
    title: "Alpha Design",
    url: "https://www.figma.com/design/abc/Alpha",
    webSocketDebuggerUrl: "ws://fake/t1",
  },
  {
    id: "t2",
    targetId: "t2",
    type: "page",
    title: "Beta Board",
    url: "https://www.figma.com/board/xyz/Beta",
    webSocketDebuggerUrl: "ws://fake/t2",
  },
];

describe("cdp", () => {
  test("message ids are strictly incrementing integers starting at 1", async () => {
    useFakeWs();
    FakeWebSocket.autoReply = () => ({ ok: true });
    const session = await connectCdp("ws://fake");
    await session.send("A");
    await session.send("B");
    await session.send("C");
    const ws = FakeWebSocket.instances[0];
    expect(ws.sent.map((m) => m.id)).toEqual([1, 2, 3]);
    for (const m of ws.sent) expect(Number.isInteger(m.id)).toBe(true);
    session.close();
  });

  test("evaluate throws exception description and close() closes socket", async () => {
    useFakeWs();
    FakeWebSocket.autoReply = () => {
      throw new Error("unused");
    };
    const session = await connectCdp("ws://fake");
    const ws = FakeWebSocket.instances[0];
    ws.send = (data: string) => {
      const msg = JSON.parse(data);
      queueMicrotask(() =>
        ws.onmessage?.({
          data: JSON.stringify({
            id: msg.id,
            result: {
              exceptionDetails: {
                text: "Uncaught",
                exception: { description: "ReferenceError: foo is not defined" },
              },
            },
          }),
        })
      );
    };
    await expect(session.evaluate("foo()")).rejects.toThrow("ReferenceError: foo is not defined");
    session.close();
    expect(ws.closed).toBe(true);
  });

  test("pending requests reject on timeout and close() rejects pending", async () => {
    useFakeWs();
    const session = await connectCdp("ws://fake");
    await expect(session.send("Slow", {}, 50)).rejects.toThrow(/timed out/i);
    const p = session.send("NeverResolves");
    session.close();
    await expect(p).rejects.toThrow(/closed/i);
    session.close(); // safe twice
  });

  test("pickTarget matches id, url, title and errors helpfully", () => {
    expect(pickTarget(targets, "t2").targetId).toBe("t2");
    expect(pickTarget(targets, "/design/").title).toBe("Alpha Design");
    expect(pickTarget(targets, "Beta").targetId).toBe("t2");
    expect(() => pickTarget(targets, "nonexistent")).toThrow(/no CDP target matches "nonexistent"/);
    expect(() => pickTarget(targets, "figma.com")).toThrow(/t1/);
  });

  test("summarizeTab maps fields from evaluate result", async () => {
    useFakeWs();
    FakeWebSocket.autoReply = (msg) => {
      if (msg.method === "Runtime.evaluate") {
        return {
          result: {
            value: JSON.stringify({ visibilityState: "visible", devicePixelRatio: 2 }),
          },
        };
      }
      return {};
    };
    const summary = await summarizeTab(targets[0]);
    expect(summary).toEqual({
      targetId: "t1",
      title: "Alpha Design",
      url: targets[0].url,
      visibilityState: "visible",
      devicePixelRatio: 2,
      isFigmaDoc: true,
      isShell: false,
    });
    expect(FakeWebSocket.instances[0].closed).toBe(true);
  });

  test("summarizeTab falls back when evaluate fails", async () => {
    useFakeWs();
    FakeWebSocket.autoReply = (msg) =>
      msg.method === "Runtime.evaluate" ? { result: { value: "not-json" } } : {};
    const summary = await summarizeTab({ ...targets[0], type: "worker", url: "worker.js" });
    expect(summary.visibilityState).toBe("unknown");
    expect(summary.devicePixelRatio).toBeNull();
    expect(summary.isFigmaDoc).toBe(false);
  });
});
