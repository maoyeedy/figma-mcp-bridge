import { WebSocket } from "ws";
import { CDP_PORT } from "./figma.js";

/** Minimal client for the pages behind Figma's debug port. */

export interface Page {
  type: string;
  url: string;
  title: string;
  webSocketDebuggerUrl: string;
}

export interface PageSession {
  /** Resolves undefined when the page does not answer in time. */
  evaluate: (expression: string) => Promise<unknown>;
  send: (method: string, params?: Record<string, unknown>) => Promise<unknown>;
  close: () => void;
}

export async function listPages(): Promise<Page[]> {
  const res = await fetch(`http://127.0.0.1:${CDP_PORT}/json`);
  const targets = (await res.json()) as Page[];
  return targets.filter(({ type }) => type === "page");
}

export async function connect(page: Page): Promise<PageSession> {
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => ws.once("open", resolve).once("error", reject));
  const pending = new Map<number, (result: unknown) => void>();
  ws.on("message", (data) => {
    const message: { id: number; result?: unknown } = JSON.parse(String(data));
    pending.get(message.id)?.(message.result);
    pending.delete(message.id);
  });
  let lastId = 0;
  const send: PageSession["send"] = (method, params = {}) =>
    new Promise((resolve) => {
      const timer = setTimeout(resolve, 5000);
      pending.set(++lastId, (result) => {
        clearTimeout(timer);
        resolve(result);
      });
      ws.send(JSON.stringify({ id: lastId, method, params }));
    });
  return {
    send,
    evaluate: async (expression) => {
      const reply = await send("Runtime.evaluate", { expression, returnByValue: true });
      return (reply as { result?: { value?: unknown } } | undefined)?.result?.value;
    },
    close: () => ws.close(),
  };
}
