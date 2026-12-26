import type { OperationInput } from "./registry";

/** Lines the AsyncFunction wrapper adds before the script body in `<input>` stack positions. */
const SCRIPT_LINE_OFFSET = 2;

/** run_script error text: the message plus the script frames, as script-relative line:col. */
const formatScriptError = (error: unknown): string => {
  if (!(error instanceof Error)) return String(error);
  const frames = (error.stack ?? "")
    .split("\n")
    .filter((line) => line.includes("<input>:"))
    .map((line) =>
      line
        .trim()
        .replace(
          /<input>:(\d+):(\d+)/,
          (_m, l: string, c: string) => `script line ${Number(l) - SCRIPT_LINE_OFFSET}:${c}`
        )
    )
    .slice(0, 4);
  return [`${error.name}: ${error.message}`, ...frames].join("\n");
};

/**
 * run_script transaction mode: records the nodes created from now on so a failed
 * script can be rolled back. Call stop() once the script settles.
 */
const trackCreatedNodes = async () => {
  // documentchange requires all pages loaded under dynamic-page access.
  await figma.loadAllPagesAsync();
  const topLevelBefore = new Set<string>();
  for (const p of figma.root.children) for (const c of p.children) topLevelBefore.add(c.id);
  const created: string[] = [];
  let lastEventAt = 0;
  const onChange = (event: DocumentChangeEvent) => {
    lastEventAt = Date.now();
    for (const change of event.documentChanges) {
      if (change.type === "CREATE") created.push(change.id);
    }
  };
  figma.on("documentchange", onChange);

  /** Removes the created nodes; returns how many were removed. */
  const rollback = async (): Promise<number> => {
    // New top-level nodes are found by diff (create* lands there first). Nodes created
    // deeper (clones, appends into existing frames) only show up via documentchange,
    // which arrives up to seconds late: wait for 1s of quiet, at most 5s.
    const start = Date.now();
    lastEventAt = start;
    while (Date.now() - lastEventAt < 1000 && Date.now() - start < 5000) {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    const targets: BaseNode[] = [];
    for (const p of figma.root.children) {
      for (const c of p.children) if (!topLevelBefore.has(c.id)) targets.push(c);
    }
    for (const id of [...created].reverse()) {
      const node = await figma.getNodeByIdAsync(id);
      if (node) targets.push(node);
    }
    let removed = 0;
    for (const node of targets) {
      if (node.removed || node.type === "PAGE" || node.type === "DOCUMENT") continue;
      try {
        node.remove();
        removed++;
      } catch {
        // Instance sublayers can't be removed on their own; their instance is.
      }
    }
    return removed;
  };

  return { rollback, stop: () => figma.off("documentchange", onChange) };
};

export const runScript = async ({ params }: OperationInput<"run_script">) => {
  const { code } = params;
  if (code === undefined || code.trim() === "") {
    throw new Error("code is required for run_script");
  }
  // Cheap guard against accidental deletions; not a security boundary.
  if (/\.remove\s*(?:\?\.)?\s*\(/.test(code) && params.allowRemove !== true) {
    throw new Error("run_script: code calls .remove(); pass allowRemove: true to confirm");
  }
  const pageRef = params.page;
  if (typeof pageRef === "string") {
    const page = figma.root.children.find((p) => p.id === pageRef || p.name === pageRef);
    if (!page) {
      throw new Error(`run_script: page not found: ${pageRef}`);
    }
    await figma.setCurrentPageAsync(page);
  }
  const tracker = params.transaction === true ? await trackCreatedNodes() : null;
  const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
  let result: unknown;
  try {
    result = await new AsyncFunction("figma", "args", code)(figma, params.args ?? {});
  } catch (error) {
    const suffix = tracker
      ? `
rolledBack: ${await tracker.rollback()} created node(s); property edits on existing nodes were not undone`
      : "";
    throw new Error(formatScriptError(error) + suffix);
  } finally {
    tracker?.stop();
  }
  let serialized: string | undefined;
  try {
    // Symbols such as figma.mixed would otherwise be dropped or turned into null silently.
    serialized = JSON.stringify(result, (_key, value: unknown) => {
      if (typeof value === "symbol") {
        throw new TypeError("symbol");
      }
      return value;
    });
  } catch {
    throw new Error("run_script: return value must be JSON-serializable");
  }
  return { result: serialized === undefined ? null : JSON.parse(serialized) };
};
