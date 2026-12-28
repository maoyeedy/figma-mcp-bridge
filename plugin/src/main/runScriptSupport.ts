/** Shared helpers for run_script: page switching, transaction rollback and script-relative errors. */

/** Lines the AsyncFunction wrapper adds before the script body in `<input>` stack positions. */
const SCRIPT_LINE_OFFSET = 2;

/** The error message plus its script frames, as script-relative line:col. */
export const formatScriptError = (error: unknown): string => {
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

export const openPage = async (ref: string): Promise<void> => {
  const page = figma.root.children.find((p) => p.id === ref || p.name === ref);
  if (!page) throw new Error(`run_script: page not found: ${ref}`);
  await figma.setCurrentPageAsync(page);
};

/**
 * Node ids are `session:counter`, and Figma counts up within a session. So an id made now tells later
 * nodes of this session from older ones and from those of other people. Checked in Figma 126.13.7,
 * where documentchange leaves out the children of a clone, and figma.triggerUndo() also undoes
 * earlier scripts.
 */
const createdAfter = (mark: string): ((id: string) => boolean) => {
  const [session, counter] = mark.split(":");
  return (id) => {
    const [ownSession, ownCounter] = id.split(":");
    return ownSession === session && Number(ownCounter) > Number(counter);
  };
};

/**
 * Starts a run_script transaction.
 * @returns Removes the nodes created since, and describes what it did. A created node that now holds
 * older content stays, because removing it would delete that content.
 */
export const beginTransaction = (): (() => Promise<string>) => {
  const probe = figma.createRectangle();
  const isNew = createdAfter(probe.id);
  probe.remove();

  // Sublayers of an instance always come and go with it.
  const childrenOf = (node: BaseNode): readonly BaseNode[] =>
    "children" in node && node.type !== "INSTANCE" ? node.children : [];
  const holdsOlder = (node: BaseNode): boolean =>
    childrenOf(node).some((child) => !isNew(child.id) || holdsOlder(child));

  return async () => {
    await figma.loadAllPagesAsync();
    let removed = 0;
    const kept: string[] = [];
    const sweep = (parent: BaseNode): void => {
      for (const child of [...childrenOf(parent)]) {
        if (child.removed) continue;
        if (isNew(child.id) && !holdsOlder(child)) {
          child.remove();
          removed++;
          continue;
        }
        if (isNew(child.id)) kept.push(child.id);
        sweep(child);
      }
    };
    for (const page of figma.root.children) sweep(page);
    return [
      `rolledBack: ${removed} created node(s); property edits and moves of existing nodes were not undone`,
      ...(kept.length > 0 ? [`kept, because they hold older content: ${kept.join(", ")}`] : []),
    ].join("\n");
  };
};
