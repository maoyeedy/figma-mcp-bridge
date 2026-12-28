/* global figma, args */
return (async () => {
  // Audit a subtree for unbound paints, default layer names, off-grid spacing and detached instances.
  // Read-only. Instance internals are skipped (their tokens belong to the main component).
  // args: { rootId?, maxDepth = 12, includeHidden = false, grid = 8 }
  const maxDepth = typeof args.maxDepth === "number" ? args.maxDepth : 12;
  const includeHidden = args.includeHidden === true;
  const grid = typeof args.grid === "number" && args.grid > 0 ? args.grid : 8;
  const limit = 20;

  const root = args.rootId ? await figma.getNodeByIdAsync(args.rootId) : figma.currentPage;
  if (!root) throw new Error("audit-tokens: root node not found: " + args.rootId);

  const makeBucket = () => ({ count: 0, examples: [] });
  const add = (bucket, node, detail) => {
    bucket.count++;
    if (bucket.examples.length < limit) {
      bucket.examples.push({ id: node.id, name: node.name, type: node.type, detail });
    }
  };

  const buckets = {
    hardcodedFills: makeBucket(),
    hardcodedStrokes: makeBucket(),
    defaultNames: makeBucket(),
    offGridSpacing: makeBucket(),
    detachedInstances: makeBucket(),
    unknownMainComponent: makeBucket(),
  };
  const defaultNameRe =
    /^(Frame|Group|Rectangle|Ellipse|Text|Line|Polygon|Star|Vector|Section) \d+$/;

  const paints = (value) => (Array.isArray(value) ? value : []);
  const hasBoundColor = (node, paint, kind) => {
    if (paint.boundVariables && paint.boundVariables.color) return true;
    const bv = node.boundVariables && node.boundVariables[kind];
    if (Array.isArray(bv) ? bv.length > 0 : Boolean(bv)) return true;
    const styleId = kind === "fills" ? node.fillStyleId : node.strokeStyleId;
    return typeof styleId === "string" && styleId.length > 0;
  };

  let scannedCount = 0;
  const walk = (node, depth) => {
    if (!includeHidden && node.visible === false) return;
    scannedCount++;

    const fills = paints(node.fills).filter((p) => p && p.visible !== false);
    if (fills.some((p) => p.type === "SOLID" && !hasBoundColor(node, p, "fills"))) {
      add(buckets.hardcodedFills, node, "visible SOLID fill without variable, style or binding");
    }
    const strokes = paints(node.strokes).filter((p) => p && p.visible !== false);
    if (strokes.some((p) => p.type === "SOLID" && !hasBoundColor(node, p, "strokes"))) {
      add(
        buckets.hardcodedStrokes,
        node,
        "visible SOLID stroke without variable, style or binding"
      );
    }

    if (typeof node.name === "string" && defaultNameRe.test(node.name)) {
      add(buckets.defaultNames, node, node.name);
    }

    if (node.layoutMode && node.layoutMode !== "NONE") {
      const fields = [
        "itemSpacing",
        "counterAxisSpacing",
        "paddingLeft",
        "paddingRight",
        "paddingTop",
        "paddingBottom",
      ];
      const off = [];
      for (const field of fields) {
        const v = node[field];
        if (typeof v === "number" && Number.isFinite(v) && v % grid !== 0) {
          off.push(field + "=" + v);
        }
      }
      if (off.length > 0) {
        add(buckets.offGridSpacing, node, off.join(", ") + " not multiple of " + grid);
      }
    }

    if (node.type === "INSTANCE") {
      try {
        const main = node.mainComponent;
        if (main === null || main === undefined) {
          add(buckets.detachedInstances, node, "INSTANCE has mainComponent === null");
        }
      } catch (error) {
        add(
          buckets.unknownMainComponent,
          node,
          "mainComponent unreadable: " + (error && error.message ? error.message : String(error))
        );
      }
    }

    if (depth >= maxDepth || node.type === "INSTANCE" || !Array.isArray(node.children)) return;
    for (const child of node.children) walk(child, depth + 1);
  };

  if (root.type === "PAGE") {
    if (typeof root.loadAsync === "function") await root.loadAsync();
    for (const child of root.children || []) walk(child, 1);
  } else {
    walk(root, 0);
  }

  return {
    rootId: root.id,
    rootName: root.name,
    scannedCount,
    ...buckets,
    limitPerCategory: limit,
  };
})();
