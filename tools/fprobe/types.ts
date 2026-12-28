/** Shared types for the live Figma probe CLI (tools/fprobe.ts). Offline-safe to import. */

export interface TargetInfo {
  id: string;
  targetId: string;
  type: string;
  title: string;
  url: string;
  webSocketDebuggerUrl: string;
}

export interface TabSummary {
  targetId: string;
  title: string;
  url: string;
  visibilityState: string;
  devicePixelRatio: number | null;
  isFigmaDoc: boolean;
  isShell: boolean;
}

export interface CdpSession {
  send(method: string, params?: Record<string, unknown>, timeoutMs?: number): Promise<unknown>;
  evaluate(
    expression: string,
    opts?: { awaitPromise?: boolean; timeoutMs?: number }
  ): Promise<unknown>;
  /** Subscribe to CDP domain events (messages without an id). Returns an unsubscribe function. */
  onEvent?(listener: (method: string, params: Record<string, unknown>) => void): () => void;
  close(): void;
}

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface DomTreeNode {
  depth: number;
  role: string;
  cleanText: string;
  rawText: string;
  tag: string;
  id: string;
  selector: string;
  ariaHaspopup: string | null;
  expanded: string | null;
  disabled: boolean;
  rect: { x: number; y: number; w: number; h: number };
  visible: boolean;
}

export interface SessionLedger {
  name: string;
  createdAt: string;
  baseline: {
    figmaRunning: boolean;
    targetIds: string[];
    fileKeys: string[];
    urls: string[];
    port1994Pid: number | null;
  };
  tracked: {
    fileKeys: string[];
    urls: string[];
    targetIds: string[];
    nodeIds: string[];
    pages: string[];
    bridgeServerPids: number[];
  };
}

export interface TrackedArtifacts {
  fileKeys?: string[];
  urls?: string[];
  targetIds?: string[];
  nodeIds?: string[];
  pages?: string[];
  bridgeServerPids?: number[];
}
