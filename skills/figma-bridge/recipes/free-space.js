/* global figma, args */
return (async () => {
  // Find a collision-free position on a page (page-local coordinates). Read-only.
  // args: { width = 1200, height = 800, gap = 200, anchorId?, page?, direction = "right" }
  const width = typeof args.width === "number" ? args.width : 1200;
  const height = typeof args.height === "number" ? args.height : 800;
  const gap = typeof args.gap === "number" ? args.gap : 200;
  const direction = args.direction === "below" ? "below" : "right";

  let page = figma.currentPage;
  if (args.page !== undefined) {
    page = figma.root.children.find((p) => p.id === args.page || p.name === args.page);
    if (!page) throw new Error("free-space: page not found: " + args.page);
    if (typeof page.loadAsync === "function") await page.loadAsync();
  }

  if (args.anchorId !== undefined) {
    const anchor = await figma.getNodeByIdAsync(args.anchorId);
    if (!anchor) throw new Error("free-space: anchor node not found: " + args.anchorId);
    if (args.page === undefined && anchor.parent && anchor.parent.type === "PAGE") {
      page = anchor.parent;
    }
    const ax = anchor.x || 0;
    const ay = anchor.y || 0;
    const x = direction === "below" ? ax : ax + (anchor.width || width) + gap;
    const y = direction === "below" ? ay + (anchor.height || height) + gap : ay;
    return {
      x,
      y,
      width,
      height,
      pageBounds: { x: ax, y: ay, width: anchor.width || 0, height: anchor.height || 0 },
      pageId: page.id,
      pageName: page.name,
      anchorId: anchor.id,
      direction,
    };
  }

  const kids = (page.children || []).filter(
    (n) => typeof n.x === "number" && typeof n.y === "number" && typeof n.width === "number"
  );
  if (kids.length === 0) {
    return {
      x: 0,
      y: 0,
      width,
      height,
      pageBounds: { x: 0, y: 0, width: 0, height: 0 },
      pageId: page.id,
      pageName: page.name,
    };
  }

  const minX = Math.min(...kids.map((n) => n.x));
  const minY = Math.min(...kids.map((n) => n.y));
  const maxX = Math.max(...kids.map((n) => n.x + n.width));
  const maxY = Math.max(...kids.map((n) => n.y + n.height));
  return {
    x: maxX + gap,
    y: minY,
    width,
    height,
    pageBounds: { x: minX, y: minY, width: maxX - minX, height: maxY - minY },
    pageId: page.id,
    pageName: page.name,
  };
})();
