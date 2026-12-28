/* global figma, args */
return (async () => {
  // Suggest component candidates from repeated FRAME/GROUP subtrees under rootId. Read-only.
  // args: { rootId?, minCount = 3, maxDepth = 10 }
  const minCount = typeof args.minCount === "number" && args.minCount >= 2 ? args.minCount : 3;
  const maxDepth = typeof args.maxDepth === "number" ? args.maxDepth : 10;
  const root = args.rootId ? await figma.getNodeByIdAsync(args.rootId) : figma.currentPage;
  if (!root) throw new Error("find-repeated: root node not found: " + args.rootId);

  const bucketSize = (v) => Math.round((typeof v === "number" ? v : 0) / 4) * 4;
  const budget = { left: 50 };

  // Depth-limited signature (depth <= 4, <= 50 nodes), ignoring text content.
  const signature = (node, depth) => {
    if (budget.left <= 0) return "*";
    budget.left--;
    const size = bucketSize(node.width) + "x" + bucketSize(node.height);
    if (depth >= 4 || !Array.isArray(node.children) || node.children.length === 0) {
      return node.type + "(" + size + ")";
    }
    const kids = node.children
      .map((c) => signature(c, depth + 1))
      .sort()
      .join(",");
    return node.type + "(" + size + ":[" + kids + "])";
  };

  const groups = new Map();
  let scannedCount = 0;
  const walk = (node, depth) => {
    if (node.visible === false) return;
    scannedCount++;
    if (
      (node.type === "FRAME" || node.type === "GROUP") &&
      node !== root &&
      node.type !== "INSTANCE"
    ) {
      budget.left = 50;
      const sig = signature(node, 0);
      let entry = groups.get(sig);
      if (!entry) {
        entry = { count: 0, nodeIds: [], names: [], sizes: [] };
        groups.set(sig, entry);
      }
      entry.count++;
      if (entry.nodeIds.length < 5) entry.nodeIds.push(node.id);
      if (entry.names.length < 5) entry.names.push(node.name);
      if (entry.sizes.length < 5) {
        entry.sizes.push(Math.round(node.width || 0) + "x" + Math.round(node.height || 0));
      }
    }
    if (depth >= maxDepth || node.type === "INSTANCE" || !Array.isArray(node.children)) return;
    for (const child of node.children) walk(child, depth + 1);
  };

  if (root.type === "PAGE" && typeof root.loadAsync === "function") await root.loadAsync();
  for (const child of root.children || []) walk(child, 1);

  const candidates = [...groups.entries()]
    .filter(([, e]) => e.count >= minCount)
    .sort((a, b) => b[1].count - a[1].count)
    .map(([sig, e]) => ({
      count: e.count,
      signatureSummary: sig.length > 160 ? sig.slice(0, 160) + "..." : sig,
      sampleSizes: e.sizes,
      nodeIds: e.nodeIds,
      names: e.names,
    }));

  return {
    rootId: root.id,
    scannedCount,
    totalGroups: candidates.length,
    groups: candidates.slice(0, 20),
    truncated: candidates.length > 20,
  };
})();
