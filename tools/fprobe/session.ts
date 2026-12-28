import { execFile } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { connectCdp } from "./cdp.ts";
import type { SessionLedger, TrackedArtifacts } from "./types.ts";

const execFileAsync = promisify(execFile);
const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const NODE_ID_RE = /^(?:\d+:\d+|I[^;\s]+;[^\s]+)$/;
const BRIDGE_SERVER_MARKER = "server/dist/index.js";

export interface SessionDeps {
  figmaRunning(): Promise<boolean>;
  listTargets(): Promise<Array<{ id: string; url: string }>>;
  listConnectedFiles(): Promise<Array<{ fileKey: string; fileName: string }>>;
  port1994OwnerPid(): Promise<number | null>;
  now(): string;
  trashFiles(keys: string[]): Promise<{
    ok: string[];
    refused: Array<{ key: string; status?: number; error: string }>;
  }>;
  closeTarget(targetId: string): Promise<void>;
  verifyTargetsGone(targetIds: string[]): Promise<{ gone: string[]; remaining: string[] }>;
  closePluginsForFileKeys(fileKeys: string[]): Promise<{
    closed: string[];
    failed: Array<{ fileKey: string; error: string }>;
  }>;
  processCommandLine(pid: number): Promise<string | null>;
  killPid(pid: number): Promise<void>;
  currentBridgeFiles(): Promise<Array<{ fileKey: string }>>;
}

export function sessionsDir(cwd: string = process.cwd()): string {
  return path.join(cwd, ".shots", "sessions");
}

export function ledgerPath(name: string, cwd: string = process.cwd()): string {
  if (!NAME_RE.test(name)) {
    throw new Error(
      `Invalid session name ${JSON.stringify(name)}: expected /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/`
    );
  }
  return path.join(sessionsDir(cwd), `${name}.json`);
}

export function readLedger(name: string, cwd: string = process.cwd()): SessionLedger {
  const file = ledgerPath(name, cwd);
  return JSON.parse(readFileSync(file, "utf8")) as SessionLedger;
}

export function writeLedger(ledger: SessionLedger, cwd: string = process.cwd()): void {
  const file = ledgerPath(ledger.name, cwd);
  mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  writeFileSync(tmp, `${JSON.stringify(ledger, null, 2)}\n`, "utf8");
  renameSync(tmp, file);
}

export function removeLedger(name: string, cwd: string = process.cwd()): void {
  const file = ledgerPath(name, cwd);
  rmSync(file, { force: true });
}

function cdpBaseUrl(): string {
  const port = process.env.FIGMA_CDP_PORT || "9222";
  return `http://127.0.0.1:${port}`;
}

async function fetchJson(url: string, init: RequestInit, timeoutMs: number): Promise<unknown> {
  const res = await fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
  if (!res.ok) throw new Error(`HTTP ${res.status} from ${url}`);
  return res.json();
}

interface CdpTargetEntry {
  id: string;
  url: string;
  type?: string;
  webSocketDebuggerUrl?: string;
}

async function getRawTargets(): Promise<CdpTargetEntry[]> {
  try {
    const data = (await fetchJson(`${cdpBaseUrl()}/json`, {}, 2000)) as CdpTargetEntry[];
    return Array.isArray(data) ? data : [];
  } catch {
    return [];
  }
}

async function runPwsh(command: string): Promise<string> {
  const { stdout } = await execFileAsync("pwsh", ["-NoLogo", "-NoProfile", "-Command", command], {
    timeout: 15_000,
    windowsHide: true,
    maxBuffer: 1024 * 1024,
  });
  return stdout.trim();
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

export interface TrashParseResult {
  ok: string[];
  refused: Array<{ key: string; status?: number; error: string }>;
}

/**
 * Tolerant parser for Figma's POST/DELETE `/api/files_batch` responses.
 * Never requests or interprets permanent deletion; only reasons about `trashed: true` results.
 */
export function parseTrashBatchResponse(
  status: number,
  body: unknown,
  keys: string[]
): TrashParseResult {
  const refusedMap = new Map<string, { key: string; status?: number; error: string }>();
  const okSet = new Set<string>();
  const known = new Set(keys);
  const topError =
    (asRecord(body)?.message as string | undefined) ??
    (asRecord(body)?.error as string | undefined) ??
    (typeof body === "string" ? body : undefined) ??
    `HTTP ${status}`;

  if (status === 403 || status === 401) {
    for (const key of keys) refusedMap.set(key, { key, status, error: String(topError) });
    return { ok: [], refused: [...refusedMap.values()] };
  }

  const markRefused = (key: string, itemStatus?: number, error?: unknown) => {
    refusedMap.set(key, {
      key,
      ...(itemStatus !== undefined ? { status: itemStatus } : {}),
      error:
        typeof error === "string" && error
          ? error
          : error
            ? JSON.stringify(error)
            : `Refused (status ${itemStatus ?? "unknown"})`,
    });
  };

  const inspectItem = (item: unknown, fallbackStatus?: number) => {
    if (typeof item === "string") {
      if (known.has(item)) okSet.add(item);
      return;
    }
    const rec = asRecord(item);
    if (!rec) return;
    const key = rec.key ?? rec.fileKey;
    if (typeof key !== "string" || !known.has(key)) return;
    const itemStatus =
      typeof rec.status === "number"
        ? rec.status
        : fallbackStatus !== undefined
          ? fallbackStatus
          : undefined;
    const err = rec.error ?? rec.message;
    const explicitFail =
      rec.success === false ||
      itemStatus === 403 ||
      (itemStatus !== undefined && itemStatus >= 400) ||
      (err !== undefined && err !== null && err !== "" && rec.success !== true);
    if (explicitFail) {
      markRefused(key, itemStatus, err);
    } else {
      okSet.add(key);
    }
  };

  const root = asRecord(body);
  const meta = asRecord(root?.meta);
  const bodyArray = Array.isArray(body) ? body : undefined;

  for (const entry of [
    meta?.success,
    meta?.succeeded,
    Array.isArray(meta?.ok) ? meta?.ok : undefined,
  ]) {
    if (Array.isArray(entry)) for (const item of entry) inspectItem(item);
  }
  for (const entry of [meta?.errors, meta?.failures, meta?.refused, meta?.failed]) {
    if (Array.isArray(entry)) {
      for (const item of entry) {
        if (typeof item === "string" && known.has(item)) {
          markRefused(item, 403, "Refused by Figma");
        } else {
          inspectItem(item);
        }
      }
    }
  }

  const arrays = [root?.results, root?.files, bodyArray].filter(Array.isArray) as unknown[][];
  for (const arr of arrays) {
    for (const item of arr) inspectItem(item, status);
  }

  for (const key of keys) {
    if (refusedMap.has(key) || okSet.has(key)) continue;
    if (status >= 200 && status < 300) {
      okSet.add(key);
    } else {
      markRefused(key, status, topError);
    }
  }

  return {
    ok: keys.filter((key) => okSet.has(key) && !refusedMap.has(key)),
    refused: keys.filter((key) => refusedMap.has(key)).map((key) => refusedMap.get(key)!),
  };
}

async function trashViaCdp(keys: string[]): Promise<TrashParseResult> {
  if (keys.length === 0) return { ok: [], refused: [] };
  const page = (await getRawTargets()).find(
    (t) =>
      t.type === "page" && typeof t.url === "string" && t.url.startsWith("https://www.figma.com/")
  );
  if (!page?.webSocketDebuggerUrl) {
    return {
      ok: [],
      refused: keys.map((key) => ({
        key,
        error: "No logged-in Figma page target with webSocketDebuggerUrl available for trashing",
      })),
    };
  }

  const expression = `(async () => {
    const res = await fetch('/api/files_batch', {
      method: 'DELETE',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ files: ${JSON.stringify(keys)}.map((key) => ({ key })), trashed: true }),
    });
    return { status: res.status, body: await res.json().catch(() => null) };
  })()`;

  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      (async () => {
        const session = (await connectCdp(page.webSocketDebuggerUrl!)) as {
          evaluate(expression: string, opts?: { awaitPromise?: boolean }): Promise<unknown>;
          close(): void | Promise<void>;
        };
        try {
          const result = asRecord(await session.evaluate(expression, { awaitPromise: true }));
          const status = typeof result?.status === "number" ? result.status : 500;
          return parseTrashBatchResponse(status, result?.body, keys);
        } finally {
          await session.close();
        }
      })(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error("trashFiles CDP operation timed out after 20s")),
          20_000
        );
      }),
    ]);
  } catch (err) {
    return {
      ok: [],
      refused: keys.map((key) => ({ key, error: `Trash request failed: ${errorMessage(err)}` })),
    };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function closeCdpTarget(targetId: string): Promise<void> {
  const version = (await fetchJson(`${cdpBaseUrl()}/json/version`, {}, 3000)) as {
    webSocketDebuggerUrl?: string;
  };
  if (!version.webSocketDebuggerUrl)
    throw new Error("No browser webSocketDebuggerUrl in /json/version");
  const session = (await connectCdp(version.webSocketDebuggerUrl)) as {
    send(method: string, params?: Record<string, unknown>): Promise<unknown>;
    close(): void | Promise<void>;
  };
  try {
    await session.send("Target.closeTarget", { targetId });
  } finally {
    await session.close();
  }
}

async function verifyCdpTargetsGone(
  targetIds: string[]
): Promise<{ gone: string[]; remaining: string[] }> {
  const deadline = Date.now() + 5000;
  let current = await getRawTargets();
  while (Date.now() < deadline) {
    const ids = new Set(current.map((t) => String(t.id)));
    const remaining = targetIds.filter((id) => ids.has(id));
    if (remaining.length === 0) break;
    await new Promise((resolve) => setTimeout(resolve, 250));
    current = await getRawTargets();
  }
  const ids = new Set(current.map((t) => String(t.id)));
  return {
    gone: targetIds.filter((id) => !ids.has(id)),
    remaining: targetIds.filter((id) => ids.has(id)),
  };
}

export function defaultSessionDeps(cwd: string = process.cwd()): SessionDeps {
  void cwd;
  return {
    async figmaRunning(): Promise<boolean> {
      try {
        const res = await fetch(`${cdpBaseUrl()}/json/version`, {
          signal: AbortSignal.timeout(1500),
        });
        return res.ok;
      } catch {
        return false;
      }
    },
    async listTargets(): Promise<Array<{ id: string; url: string }>> {
      const targets = await getRawTargets();
      return targets.map((t) => ({ id: String(t.id), url: String(t.url ?? "") }));
    },
    async listConnectedFiles(): Promise<Array<{ fileKey: string; fileName: string }>> {
      try {
        const body = asRecord(
          await fetchJson(
            "http://127.0.0.1:1994/rpc",
            {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ tool: "list_files" }),
            },
            2000
          )
        );
        const data = Array.isArray(body?.data)
          ? body.data
          : Array.isArray(body?.files)
            ? body.files
            : [];
        return data
          .map((item) => asRecord(item))
          .filter((item): item is Record<string, unknown> => item !== null)
          .map((item) => ({
            fileKey: String(item.fileKey ?? ""),
            fileName: String(item.fileName ?? ""),
          }))
          .filter((item) => item.fileKey);
      } catch {
        return [];
      }
    },
    async port1994OwnerPid(): Promise<number | null> {
      try {
        const out = await runPwsh(
          "Get-NetTCPConnection -LocalPort 1994 -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1 -ExpandProperty OwningProcess"
        );
        const pid = Number.parseInt(out.trim(), 10);
        return Number.isInteger(pid) && pid > 0 ? pid : null;
      } catch {
        return null;
      }
    },
    now: () => new Date().toISOString(),
    trashFiles: trashViaCdp,
    closeTarget: closeCdpTarget,
    verifyTargetsGone: verifyCdpTargetsGone,
    async closePluginsForFileKeys(
      fileKeys: string[]
    ): Promise<{ closed: string[]; failed: Array<{ fileKey: string; error: string }> }> {
      const closed: string[] = [];
      const failed: Array<{ fileKey: string; error: string }> = [];
      for (const fileKey of fileKeys) {
        try {
          const res = await fetch("http://127.0.0.1:1994/rpc", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              tool: "run_script",
              fileKey,
              params: { code: "setTimeout(() => figma.closePlugin(), 300); return 'closing';" },
            }),
            signal: AbortSignal.timeout(5000),
          });
          if (!res.ok) {
            failed.push({ fileKey, error: `HTTP ${res.status}` });
          } else {
            closed.push(fileKey);
          }
        } catch (err) {
          const name = (err as { name?: string } | null)?.name;
          if (name === "TimeoutError" || name === "AbortError") continue;
          failed.push({ fileKey, error: errorMessage(err) });
        }
      }
      return { closed, failed };
    },
    async processCommandLine(pid: number): Promise<string | null> {
      if (!Number.isInteger(pid) || pid <= 0) return null;
      try {
        const out = await runPwsh(
          `(Get-CimInstance Win32_Process -Filter "ProcessId=${pid}").CommandLine`
        );
        return out || null;
      } catch {
        return null;
      }
    },
    async killPid(pid: number): Promise<void> {
      process.kill(pid);
    },
    async currentBridgeFiles(): Promise<Array<{ fileKey: string }>> {
      const files = await this.listConnectedFiles();
      return files.map((f) => ({ fileKey: f.fileKey }));
    },
  };
}

export async function startSession(
  name: string,
  deps: SessionDeps = defaultSessionDeps(),
  cwd?: string
): Promise<SessionLedger> {
  const file = ledgerPath(name, cwd);
  if (existsSync(file)) {
    throw new Error(
      `session "${name}" already exists; run session clean first or choose another name`
    );
  }
  const [figmaRunning, targets, files, port1994Pid] = await Promise.all([
    deps.figmaRunning(),
    deps.listTargets(),
    deps.listConnectedFiles(),
    deps.port1994OwnerPid(),
  ]);
  const ledger: SessionLedger = {
    name,
    createdAt: deps.now(),
    baseline: {
      figmaRunning,
      targetIds: [...new Set(targets.map((t) => t.id))],
      fileKeys: [...new Set(files.map((f) => f.fileKey))],
      urls: [...new Set(targets.map((t) => t.url))],
      port1994Pid,
    },
    tracked: {
      fileKeys: [],
      urls: [],
      targetIds: [],
      nodeIds: [],
      pages: [],
      bridgeServerPids: [],
    },
  };
  writeLedger(ledger, cwd);
  return ledger;
}

export function trackArtifacts(
  name: string,
  artifacts: TrackedArtifacts,
  cwd?: string
): SessionLedger {
  const ledger = readLedger(name, cwd);
  const baselineTargets = new Set(ledger.baseline.targetIds);
  const baselineFiles = new Set(ledger.baseline.fileKeys);
  const baselineUrls = new Set(ledger.baseline.urls);
  const merge = (current: string[], next: string[] | undefined, allow: (v: string) => boolean) => [
    ...new Set([...current, ...(next ?? []).filter((v) => typeof v === "string" && v && allow(v))]),
  ];
  ledger.tracked.fileKeys = merge(
    ledger.tracked.fileKeys,
    artifacts.fileKeys,
    (k) => !baselineFiles.has(k)
  );
  ledger.tracked.targetIds = merge(
    ledger.tracked.targetIds,
    artifacts.targetIds,
    (id) => !baselineTargets.has(id)
  );
  ledger.tracked.urls = merge(ledger.tracked.urls, artifacts.urls, (u) => !baselineUrls.has(u));
  ledger.tracked.nodeIds = merge(ledger.tracked.nodeIds, artifacts.nodeIds, () => true);
  ledger.tracked.pages = merge(ledger.tracked.pages, artifacts.pages, () => true);
  ledger.tracked.bridgeServerPids = [
    ...new Set([
      ...ledger.tracked.bridgeServerPids,
      ...(artifacts.bridgeServerPids ?? []).filter(
        (pid) => Number.isInteger(pid) && pid > 0 && pid !== ledger.baseline.port1994Pid
      ),
    ]),
  ];
  writeLedger(ledger, cwd);
  return ledger;
}

function collectNodeIds(obj: Record<string, unknown>, out: Set<string>): void {
  for (const field of ["id", "nodeId"]) {
    const val = obj[field];
    if (typeof val === "string" && NODE_ID_RE.test(val)) out.add(val);
  }
  if (Array.isArray(obj.nodeIds)) {
    for (const id of obj.nodeIds) {
      if (typeof id === "string" && NODE_ID_RE.test(id)) out.add(id);
    }
  }
}

export function extractTrackedFromResult(_tool: string, result: unknown): TrackedArtifacts {
  const fileKeys = new Set<string>();
  const nodeIds = new Set<string>();
  const visit = (value: unknown) => {
    const obj = asRecord(value);
    if (!obj) return;
    if (typeof obj.fileKey === "string" && obj.fileKey) fileKeys.add(obj.fileKey);
    const file = asRecord(obj.file);
    if (typeof file?.fileKey === "string" && file.fileKey) fileKeys.add(file.fileKey);
    if (Array.isArray(obj.files)) {
      for (const entry of obj.files) {
        const f = asRecord(entry);
        if (typeof f?.fileKey === "string" && f.fileKey) fileKeys.add(f.fileKey);
      }
    }
    collectNodeIds(obj, nodeIds);
    if (asRecord(obj.data)) visit(obj.data);
    if (Array.isArray(obj.content)) {
      for (const block of obj.content) {
        const b = asRecord(block);
        if (b?.type === "text" && typeof b.text === "string") {
          try {
            visit(JSON.parse(b.text));
          } catch {
            // non-JSON text block: ignore
          }
        }
      }
    }
  };
  visit(result);
  return { fileKeys: [...fileKeys], nodeIds: [...nodeIds] };
}

export function planSessionClean(
  ledger: SessionLedger,
  opts?: { allowOpenTabsCreated?: boolean }
): {
  fileKeys: string[];
  targetIds: string[];
  urls: string[];
  pids: number[];
  pluginFileKeys: string[];
} {
  void opts;
  const baselineTargets = new Set(ledger.baseline.targetIds);
  const baselineFiles = new Set(ledger.baseline.fileKeys);
  for (const id of ledger.tracked.targetIds) {
    if (baselineTargets.has(id)) {
      throw new Error(
        `planSessionClean invariant violated: tracked targetId ${id} is a baseline target`
      );
    }
  }
  for (const pid of ledger.tracked.bridgeServerPids) {
    if (ledger.baseline.port1994Pid !== null && pid === ledger.baseline.port1994Pid) {
      throw new Error(
        `planSessionClean invariant violated: tracked pid ${pid} is baseline port 1994 owner`
      );
    }
  }
  const nonBaselineFiles = [...new Set(ledger.tracked.fileKeys)].filter(
    (k) => !baselineFiles.has(k)
  );
  // Bridge `unsaved-...` keys belong to unsaved local drafts, but their tab URL may already
  // carry a real `/design/<key>` or `/board/<key>` key that Figma's /api/files_batch CAN trash.
  const fileKeysFromUrls = ledger.tracked.urls
    .filter((u) => !ledger.baseline.urls.includes(u))
    .map(
      (u) =>
        /https?:\/\/[^/]*figma\.com\/(?:design|board|file)\/([A-Za-z0-9]{10,})(?:[/?]|$)/.exec(
          u
        )?.[1]
    )
    .filter((k): k is string => typeof k === "string" && !baselineFiles.has(k));
  const fileKeys = [
    ...new Set([...nonBaselineFiles.filter((k) => !k.startsWith("unsaved-")), ...fileKeysFromUrls]),
  ];
  const targetIds = [...new Set(ledger.tracked.targetIds)];
  const urls = [...new Set(ledger.tracked.urls)].filter((u) => !ledger.baseline.urls.includes(u));
  const pids = [...new Set(ledger.tracked.bridgeServerPids)].filter(
    (pid) => pid !== ledger.baseline.port1994Pid
  );
  return { fileKeys, targetIds, urls, pids, pluginFileKeys: [...nonBaselineFiles] };
}

function urlMatchesTracked(candidateUrl: string, trackedUrls: string[]): boolean {
  const localFileKey = (() => {
    try {
      return new URL(candidateUrl).searchParams.get("localFileKey");
    } catch {
      return null;
    }
  })();
  for (const tracked of trackedUrls) {
    if (candidateUrl === tracked) return true;
    if (localFileKey) {
      try {
        const parsed = new URL(tracked);
        if (parsed.searchParams.get("localFileKey") === localFileKey) return true;
      } catch {
        // non-URL tracked string: exact match already checked
      }
    }
  }
  return false;
}

export interface CleanSummary {
  name: string;
  dryRun: boolean;
  plan: ReturnType<typeof planSessionClean>;
  summary: string;
  trashedOk?: string[];
  trashedRefused?: Array<{ key: string; status?: number; error: string }>;
  tabsClosed?: number;
  tabsRemaining?: string[];
  pluginsClosed?: string[];
  pluginsFailed?: Array<{ fileKey: string; error: string }>;
  serversStopped?: number[];
  serversSkipped?: number[];
  baselineUnchanged?: boolean | null;
}

export async function cleanSession(
  name: string,
  apply: boolean,
  deps: SessionDeps = defaultSessionDeps(),
  cwd?: string
): Promise<CleanSummary> {
  const ledger = readLedger(name, cwd);
  const plan = planSessionClean(ledger);
  if (!apply) {
    return {
      name,
      dryRun: true,
      plan,
      summary: `Dry run for session "${name}": would trash ${plan.fileKeys.length} file(s), close ${plan.targetIds.length} tracked tab(s) (plus matching tracked URLs), close plugins in ${plan.pluginFileKeys.length} file(s), and check ${plan.pids.length} bridge server pid(s). No changes made.`,
    };
  }

  const trashed =
    plan.fileKeys.length > 0 ? await deps.trashFiles(plan.fileKeys) : { ok: [], refused: [] };
  const plugins =
    plan.pluginFileKeys.length > 0
      ? await deps.closePluginsForFileKeys(plan.pluginFileKeys)
      : { closed: [], failed: [] };

  const baselineTargets = new Set(ledger.baseline.targetIds);
  const toClose = new Set<string>(plan.targetIds.filter((id) => !baselineTargets.has(id)));
  const currentTargets = await deps
    .listTargets()
    .catch(() => [] as Array<{ id: string; url: string }>);
  for (const target of currentTargets) {
    if (baselineTargets.has(target.id)) continue;
    if (plan.targetIds.includes(target.id) || urlMatchesTracked(target.url, plan.urls)) {
      toClose.add(target.id);
    }
  }
  const toCloseIds = [...toClose];
  for (const targetId of toCloseIds) {
    try {
      await deps.closeTarget(targetId);
    } catch {
      // verifyTargetsGone below reports whatever is still open
    }
  }
  const verification = toCloseIds.length
    ? await deps.verifyTargetsGone(toCloseIds)
    : { gone: [], remaining: [] };
  const goneSet = new Set(verification.gone);
  const tabsRemaining = [
    ...new Set([...verification.remaining, ...toCloseIds.filter((id) => !goneSet.has(id))]),
  ];

  const serversStopped: number[] = [];
  const serversSkipped: number[] = [];
  for (const pid of plan.pids) {
    if (ledger.baseline.port1994Pid !== null && pid === ledger.baseline.port1994Pid) {
      serversSkipped.push(pid);
      continue;
    }
    const cmd = await deps.processCommandLine(pid);
    if (cmd && cmd.includes(BRIDGE_SERVER_MARKER)) {
      await deps.killPid(pid);
      serversStopped.push(pid);
    } else {
      serversSkipped.push(pid);
    }
  }

  let baselineUnchanged: boolean | null = null;
  const bridgeOwnerPid = await deps.port1994OwnerPid();
  if (bridgeOwnerPid !== null) {
    const currentFiles = await deps.currentBridgeFiles();
    const currentKeys = new Set(currentFiles.map((f) => f.fileKey));
    baselineUnchanged = ledger.baseline.fileKeys.every((k) => currentKeys.has(k));
  }

  const summary =
    `Cleaned session "${name}": trashed ${trashed.ok.length}/${plan.fileKeys.length} file(s)` +
    `${trashed.refused.length ? ` (${trashed.refused.length} REFUSED: ${trashed.refused.map((r) => `${r.key} [${r.status ?? "?"}: ${r.error}]`).join("; ")})` : ""}; ` +
    `verified ${verification.gone.length}/${toCloseIds.length} tab(s) closed${tabsRemaining.length ? ` (${tabsRemaining.length} remaining)` : ""}; ` +
    `closed ${plugins.closed.length} plugin(s)${plugins.failed.length ? ` (${plugins.failed.length} failed)` : ""}; ` +
    `stopped ${serversStopped.length} bridge server(s), skipped ${serversSkipped.length}; ` +
    `baselineUnchanged=${String(baselineUnchanged)}.`;

  return {
    name,
    dryRun: false,
    plan,
    summary,
    trashedOk: trashed.ok,
    trashedRefused: trashed.refused,
    tabsClosed: verification.gone.length,
    tabsRemaining,
    pluginsClosed: plugins.closed,
    pluginsFailed: plugins.failed,
    serversStopped,
    serversSkipped,
    baselineUnchanged,
  };
}
