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
  /** Evaluates in the page (awaiting promises); rejects on timeout or a page exception. */
  evaluate: (expression: string) => Promise<unknown>;
  send: (method: string, params?: Record<string, unknown>) => Promise<unknown>;
  close: () => void;
}

interface CdpReply {
  id: number;
  result?: unknown;
  error?: { message?: string };
}

export async function listPages(): Promise<Page[]> {
  const res = await fetch(`http://127.0.0.1:${CDP_PORT}/json`);
  const targets = (await res.json()) as Page[];
  return targets.filter(({ type }) => type === "page");
}

export async function connect(page: Page): Promise<PageSession> {
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise<void>((resolve, reject) => {
    const fail = (error: unknown) => {
      ws.removeAllListeners();
      ws.close();
      reject(error instanceof Error ? error : new Error("CDP socket closed before opening"));
    };
    ws.once("open", () => {
      ws.off("error", fail);
      ws.off("close", fail);
      resolve();
    });
    ws.once("error", fail);
    ws.once("close", fail);
  });

  interface Pending {
    resolve: (result: unknown) => void;
    reject: (error: Error) => void;
    timer: ReturnType<typeof setTimeout>;
  }
  const pending = new Map<number, Pending>();
  const failAll = (message: string) => {
    for (const item of pending.values()) {
      clearTimeout(item.timer);
      item.reject(new Error(message));
    }
    pending.clear();
  };
  ws.on("close", () => failAll("CDP connection closed"));
  ws.on("error", (error) => failAll(`CDP socket error: ${error.message}`));
  ws.on("message", (data) => {
    const message = JSON.parse(String(data)) as CdpReply;
    const item = pending.get(message.id);
    if (!item) return;
    clearTimeout(item.timer);
    pending.delete(message.id);
    if (message.error) item.reject(new Error(message.error.message ?? "CDP error"));
    else item.resolve(message.result);
  });

  let lastId = 0;
  const send: PageSession["send"] = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const id = ++lastId;
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`CDP ${method} timed out after 5000ms`));
      }, 5000);
      pending.set(id, { resolve, reject, timer });
      ws.send(JSON.stringify({ id, method, params }), (error) => {
        if (!error) return;
        const item = pending.get(id);
        if (!item) return;
        clearTimeout(item.timer);
        pending.delete(id);
        item.reject(error);
      });
    });

  return {
    send,
    evaluate: async (expression) => {
      const reply = (await send("Runtime.evaluate", {
        expression,
        returnByValue: true,
        awaitPromise: true,
      })) as {
        result?: { value?: unknown };
        exceptionDetails?: { text?: string; exception?: { description?: string } };
      };
      const exception = reply?.exceptionDetails;
      if (exception) {
        throw new Error(
          exception.exception?.description ?? exception.text ?? "Runtime.evaluate failed"
        );
      }
      return reply?.result?.value;
    },
    close: () => ws.close(),
  };
}
