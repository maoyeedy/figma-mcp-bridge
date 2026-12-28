import type { CdpSession, TabSummary, TargetInfo } from "./types";

export type TargetVisibilitySummary = {
  targetId: string;
  visibilityState: string;
  devicePixelRatio: number | null;
};

const DOC_URL_RE = /\/(design|file|board|jam)\/|desktop_new_tab|\/files\//;

export function getCdpBase(port?: number): string {
  return `http://127.0.0.1:${port ?? Number(process.env.FIGMA_CDP_PORT ?? 9222)}`;
}

export async function listTargets(baseUrl = getCdpBase()): Promise<TargetInfo[]> {
  const res = await fetch(`${baseUrl}/json`, { signal: AbortSignal.timeout(5000) });
  if (!res.ok) throw new Error(`listTargets failed: HTTP ${res.status}`);
  const raw = (await res.json()) as Array<Record<string, unknown>>;
  return raw.map((t) => ({
    id: String(t.id ?? ""),
    targetId: String(t.id ?? ""),
    type: String(t.type ?? ""),
    title: String(t.title ?? ""),
    url: String(t.url ?? ""),
    webSocketDebuggerUrl: String(t.webSocketDebuggerUrl ?? ""),
  }));
}

export async function getBrowserWsUrl(baseUrl = getCdpBase()): Promise<string> {
  const res = await fetch(`${baseUrl}/json/version`, { signal: AbortSignal.timeout(5000) });
  if (!res.ok) throw new Error(`getBrowserWsUrl failed: HTTP ${res.status}`);
  const data = (await res.json()) as { webSocketDebuggerUrl?: string };
  if (!data.webSocketDebuggerUrl) throw new Error("getBrowserWsUrl: missing webSocketDebuggerUrl");
  return data.webSocketDebuggerUrl;
}

interface PendingRequest {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

export function connectCdp(
  wsUrl: string,
  opts?: { defaultTimeoutMs?: number }
): Promise<CdpSession> {
  const defaultTimeoutMs = opts?.defaultTimeoutMs ?? 10000;
  return new Promise<CdpSession>((resolveConnect, rejectConnect) => {
    const ws = new WebSocket(wsUrl);
    const pending = new Map<number, PendingRequest>();
    const eventListeners = new Set<(method: string, params: Record<string, unknown>) => void>();
    let seq = 0;
    let closed = false;
    let opened = false;

    const rejectAll = (err: Error) => {
      for (const p of pending.values()) {
        clearTimeout(p.timer);
        p.reject(err);
      }
      pending.clear();
    };

    const closeSocket = () => {
      try {
        if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) ws.close();
      } catch {
        // ignore close errors
      }
    };

    ws.onopen = () => {
      opened = true;
      resolveConnect(session);
    };
    ws.onerror = () => {
      const err = new Error(`CDP WebSocket error for ${wsUrl}`);
      if (!opened) rejectConnect(err);
      closed = true;
      rejectAll(err);
    };
    ws.onclose = () => {
      const err = new Error(`CDP WebSocket closed for ${wsUrl}`);
      if (!opened) rejectConnect(err);
      closed = true;
      rejectAll(err);
    };
    ws.onmessage = (ev: MessageEvent) => {
      let msg: {
        id?: number;
        method?: string;
        params?: Record<string, unknown>;
        result?: unknown;
        error?: { message?: string; data?: unknown };
      };
      try {
        msg = JSON.parse(String(ev.data));
      } catch {
        return;
      }
      if (typeof msg.id !== "number") {
        if (msg.method) {
          for (const listener of eventListeners) {
            try {
              listener(msg.method, msg.params ?? {});
            } catch {
              // listener errors must never break CDP dispatch
            }
          }
        }
        return;
      }
      const p = pending.get(msg.id);
      if (!p) return;
      pending.delete(msg.id);
      clearTimeout(p.timer);
      if (msg.error) {
        const detail = msg.error.data !== undefined ? ` ${JSON.stringify(msg.error.data)}` : "";
        p.reject(new Error(`${msg.error.message ?? "CDP error"}${detail}`));
      } else {
        p.resolve(msg.result ?? {});
      }
    };

    const session: CdpSession = {
      send(method, params = {}, timeoutMs) {
        if (closed || ws.readyState !== WebSocket.OPEN) {
          return Promise.reject(new Error(`CDP session closed (cannot send ${method})`));
        }
        const id = ++seq;
        const ms = timeoutMs ?? defaultTimeoutMs;
        return new Promise<unknown>((resolve, reject) => {
          const timer = setTimeout(() => {
            pending.delete(id);
            reject(new Error(`CDP request timed out after ${ms}ms: ${method}`));
          }, ms);
          pending.set(id, { resolve, reject, timer });
          try {
            ws.send(JSON.stringify({ id, method, params }));
          } catch (err) {
            clearTimeout(timer);
            pending.delete(id);
            reject(err instanceof Error ? err : new Error(String(err)));
          }
        });
      },
      async evaluate(expression, { awaitPromise = true, timeoutMs } = {}) {
        const res = (await session.send(
          "Runtime.evaluate",
          { expression, returnByValue: true, awaitPromise },
          timeoutMs
        )) as {
          result?: { value?: unknown };
          exceptionDetails?: { exception?: { description?: string }; text?: string };
        };
        if (res.exceptionDetails) {
          throw new Error(
            res.exceptionDetails.exception?.description ??
              res.exceptionDetails.text ??
              "Runtime.evaluate exception"
          );
        }
        return res.result?.value;
      },
      onEvent(listener) {
        if (closed) return () => undefined;
        eventListeners.add(listener);
        return () => {
          eventListeners.delete(listener);
        };
      },
      close() {
        if (closed) return;
        closed = true;
        eventListeners.clear();
        rejectAll(new Error("CDP session closed"));
        closeSocket();
      },
    };
  });
}

export function pickTarget(
  targets: TargetInfo[],
  ref: string,
  summaries?: TargetVisibilitySummary[]
): TargetInfo {
  const byId = targets.find((t) => t.targetId === ref || t.id === ref);
  if (byId) return byId;

  const formatList = (list: TargetInfo[]) =>
    list.map((t) => `  ${t.targetId} "${t.title}" ${t.url}`).join("\n");

  if (ref === "active") {
    const isDoc = (t: TargetInfo) => DOC_URL_RE.test(t.url) && !t.url.includes("shell.html");
    const visible = targets.filter((t) => {
      const s = summaries?.find((x) => x.targetId === t.targetId);
      return s?.visibilityState === "visible" && isDoc(t);
    });
    const nonShell = visible.filter((t) => !t.url.includes("shell.html"));
    const pool = nonShell.length > 0 ? nonShell : visible;
    if (pool.length === 1) return pool[0];
    if (pool.length > 1) {
      throw new Error(`Multiple active Figma doc targets match "active":\n${formatList(pool)}`);
    }
    throw new Error(
      `No visible Figma doc target matches "active". Candidates:\n${formatList(targets)}`
    );
  }

  const matches = targets.filter((t) => t.url.includes(ref) || t.title.includes(ref));
  if (matches.length === 1) return matches[0];
  if (matches.length > 1) {
    throw new Error(
      `Multiple CDP targets match "${ref}" (use targetId to disambiguate):\n${formatList(matches)}`
    );
  }
  throw new Error(`no CDP target matches "${ref}". Available targets:\n${formatList(targets)}`);
}

export async function connectTab(
  ref: string,
  baseUrl = getCdpBase()
): Promise<{ session: CdpSession; target: TargetInfo }> {
  const all = await listTargets(baseUrl);
  // Generic URL/title matches should prefer real pages over shell.html / preload / empty targets.
  const primary = all.filter(
    (t) =>
      t.type === "page" &&
      !t.url.includes("shell.html") &&
      !t.url.includes("preload") &&
      t.url.length > 0
  );
  let target: TargetInfo;
  if (ref === "active") {
    const summaries = await Promise.all(
      primary
        .filter((t) => DOC_URL_RE.test(t.url))
        .map(async (t) => {
          try {
            const s = await summarizeTab(t);
            return {
              targetId: s.targetId,
              visibilityState: s.visibilityState,
              devicePixelRatio: s.devicePixelRatio,
            };
          } catch {
            return { targetId: t.targetId, visibilityState: "unknown", devicePixelRatio: null };
          }
        })
    );
    target = pickTarget(primary, ref, summaries);
  } else {
    const candidates = primary.length > 0 && !ref.includes("shell.html") ? primary : all;
    try {
      target = pickTarget(candidates, ref);
    } catch (err) {
      // Fall back to full list (e.g. explicit ref to shell.html or preload).
      if (all.some((t) => t.targetId === ref || t.id === ref)) target = pickTarget(all, ref);
      else if (all.filter((t) => t.url.includes(ref) || t.title.includes(ref)).length > 0) {
        target = pickTarget(all, ref);
      } else throw err;
    }
  }
  const session = await connectCdp(target.webSocketDebuggerUrl);
  try {
    return { session, target };
  } catch (err) {
    session.close();
    throw err;
  }
}

export async function summarizeTab(target: TargetInfo): Promise<TabSummary> {
  const isShell = target.url.includes("shell.html");
  const isFigmaDoc =
    DOC_URL_RE.test(target.url) &&
    !isShell &&
    !target.url.includes("preload") &&
    target.url.length > 0;

  let session: CdpSession | undefined;
  let info: { visibilityState: string; devicePixelRatio: number | null };
  try {
    session = await connectCdp(target.webSocketDebuggerUrl);
    const value = await session.evaluate(
      "JSON.stringify({ visibilityState: document.visibilityState, devicePixelRatio: window.devicePixelRatio })"
    );
    const parsed = (typeof value === "string" ? JSON.parse(value) : value) as {
      visibilityState?: string;
      devicePixelRatio?: number | null;
    };
    info = {
      visibilityState: parsed.visibilityState ?? "unknown",
      devicePixelRatio: parsed.devicePixelRatio ?? null,
    };
  } catch {
    info = { visibilityState: "unknown", devicePixelRatio: null };
  } finally {
    session?.close();
  }
  const { visibilityState, devicePixelRatio } = info;

  return {
    targetId: target.targetId,
    title: target.title,
    url: target.url,
    visibilityState,
    devicePixelRatio,
    isFigmaDoc,
    isShell,
  };
}

async function showTabViaShell(target: TargetInfo): Promise<void> {
  const all = await listTargets();
  const shell = all.find((t) => t.url.includes("shell.html") && t.webSocketDebuggerUrl);
  if (!shell) return;
  const keyMatch = /\/(?:design|board|file)\/([A-Za-z0-9]+)/.exec(target.url);
  const key = keyMatch?.[1] ?? "";
  let localFileKey = "";
  try {
    localFileKey = new URL(target.url).searchParams.get("localFileKey") ?? "";
  } catch {
    // non-standard URL
  }
  const session = await connectCdp(shell.webSocketDebuggerUrl);
  try {
    await session.evaluate(
      `(() => {
        const s = window.__figmaShell;
        if (!s) return false;
        const data = s.getOpenTabsByWindow();
        const entries = Object.values(data.tabsByWindowId || {}).flat();
        const key = ${JSON.stringify(key)};
        const lfk = ${JSON.stringify(localFileKey)};
        const entry = entries.find((e) => {
          const p = String(e.path || "");
          return (key && p.endsWith("/" + key)) || (lfk && p.includes(lfk));
        }) || entries.find((e) => key && String(e.path || "").includes(key));
        if (!entry) return false;
        s.showTab(entry.tabId, null, "tab");
        return true;
      })()`
    );
  } finally {
    session.close();
  }
}

export async function activateTab(
  ref: string,
  baseUrl = getCdpBase(),
  timeoutMs = 5000
): Promise<TabSummary> {
  const targets = await listTargets(baseUrl);
  const target = pickTarget(targets, ref);
  const browserWs = await getBrowserWsUrl(baseUrl);
  const browserSession = await connectCdp(browserWs);
  try {
    await browserSession.send("Target.activateTarget", { targetId: target.targetId }, timeoutMs);
  } finally {
    browserSession.close();
  }

  const { session } = await connectTab(target.targetId, baseUrl);
  try {
    try {
      await session.send("Page.bringToFront", {}, timeoutMs);
    } catch {
      // unsupported on some target types (workers, etc.)
    }
    const deadline = Date.now() + timeoutMs;
    let shellFallbackTried = false;
    let state = "";
    while (Date.now() < deadline) {
      state = String(await session.evaluate("document.visibilityState", { timeoutMs }));
      if (state === "visible") {
        const summary = await summarizeTab(target);
        return { ...summary, visibilityState: state };
      }
      // Figma's tab strip owns which view is foreground: Target.activateTarget + Page.bringToFront
      // often leave the tab hidden. After a short grace period, ask __figmaShell.showTab via shell.html.
      if (!shellFallbackTried && Date.now() + 1000 < deadline) {
        shellFallbackTried = true;
        await showTabViaShell(target).catch(() => undefined);
      }
      await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error(
      `Tab ${target.targetId} ("${target.title}") is still hidden after activate (tried Target.activateTarget, Page.bringToFront and shell showTab)`
    );
  } finally {
    session.close();
  }
}
