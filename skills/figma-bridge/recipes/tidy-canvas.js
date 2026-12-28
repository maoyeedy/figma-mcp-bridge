/* global figma, args */
return (async () => {
  // Arrange top-level page nodes into a grid, row or column by setting node.x / node.y.
  // Write (positions only). NOTE: transaction: true does NOT undo moves of existing nodes.
  // args: { ids?, pageId?, page?, mode = "grid", gap = 80, columnWidth = 1600, originId? }
  const mode = ["grid", "row", "column"].includes(args.mode) ? args.mode : "grid";
  const gap = typeof args.gap === "number" ? args.gap : 80;
  const columnWidth =
    typeof args.columnWidth === "number" && args.columnWidth > 0 ? args.columnWidth : 1600;

  let originNode = null;
  if (args.originId) {
    originNode = await figma.getNodeByIdAsync(args.originId);
    if (!originNode) throw new Error("tidy-canvas: originId node not found: " + args.originId);
  }

  let targets = [];
  if (Array.isArray(args.ids)) {
    for (const id of args.ids) {
      const node = await figma.getNodeByIdAsync(id);
      if (!node) throw new Error("tidy-canvas: node not found: " + id);
      targets.push(node);
    }
  } else {
    const pageRef = args.page || args.pageId;
    if (typeof pageRef !== "string" || pageRef.length === 0) {
      throw new Error(
        "tidy-canvas: pass `ids` or `page`/`pageId` (refusing to guess nodes to move)"
      );
    }
    const page = figma.root.children.find((p) => p.id === pageRef || p.name === pageRef);
    if (!page) throw new Error("tidy-canvas: page not found: " + pageRef);
    if (typeof page.loadAsync === "function") await page.loadAsync();
    targets = (page.children || []).filter((n) => n.type !== "SECTION");
  }

  const skippedLocked = [];
  const movable = [];
  for (const node of targets) {
    if (node.locked) skippedLocked.push(node.id);
    else movable.push(node);
  }

  if (movable.length === 0) {
    return {
      movedCount: 0,
      skippedLocked,
      bounds: { x: 0, y: 0, width: 0, height: 0 },
      placements: [],
    };
  }

  const originX = originNode
    ? originNode.x
    : Math.min(...movable.map((n) => (typeof n.x === "number" ? n.x : 0)));
  const originY = originNode
    ? originNode.y
    : Math.min(...movable.map((n) => (typeof n.y === "number" ? n.y : 0)));

  let cursorX = originX;
  let cursorY = originY;
  let rowHeight = 0;
  const placements = [];
  for (const node of movable) {
    const w = typeof node.width === "number" ? node.width : 0;
    const h = typeof node.height === "number" ? node.height : 0;
    if (mode === "grid" && cursorX > originX && cursorX - originX + w > columnWidth) {
      cursorX = originX;
      cursorY += rowHeight + gap;
      rowHeight = 0;
    }
    node.x = cursorX;
    node.y = cursorY;
    placements.push({ id: node.id, x: node.x, y: node.y });
    if (mode === "row") {
      cursorX += w + gap;
    } else if (mode === "column") {
      cursorY += h + gap;
    } else {
      cursorX += w + gap;
      rowHeight = Math.max(rowHeight, h);
    }
  }

  const minX = Math.min(...movable.map((n) => n.x));
  const minY = Math.min(...movable.map((n) => n.y));
  const maxX = Math.max(...movable.map((n) => n.x + (n.width || 0)));
  const maxY = Math.max(...movable.map((n) => n.y + (n.height || 0)));

  return {
    movedCount: movable.length,
    skippedLocked,
    mode,
    bounds: { x: minX, y: minY, width: maxX - minX, height: maxY - minY },
    placements: placements.slice(0, 20),
    placementsTruncated: placements.length > 20,
  };
})();
