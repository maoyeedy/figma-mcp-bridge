/* global figma, args */
return (async () => {
  // WCAG 2.x contrast audit for TEXT nodes. Read-only.
  // Ambiguous backgrounds (gradients/images, transparent chains over nothing) and mixed
  // font sizes / non-solid text fills are reported as unverified, never false-passed.
  // args: { rootId?, maxDepth = 12, includeHidden = false, thresholdNormal = 4.5, thresholdLarge = 3 }
  const maxDepth = typeof args.maxDepth === "number" ? args.maxDepth : 12;
  const includeHidden = args.includeHidden === true;
  const thresholdNormal = typeof args.thresholdNormal === "number" ? args.thresholdNormal : 4.5;
  const thresholdLarge = typeof args.thresholdLarge === "number" ? args.thresholdLarge : 3;

  const root = args.rootId ? await figma.getNodeByIdAsync(args.rootId) : figma.currentPage;
  if (!root) throw new Error("a11y-contrast: root node not found: " + args.rootId);

  const WHITE = { r: 1, g: 1, b: 1 };
  const hex = (c) =>
    "#" +
    [c.r, c.g, c.b]
      .map((v) =>
        Math.max(0, Math.min(255, Math.round(v * 255)))
          .toString(16)
          .padStart(2, "0")
      )
      .join("")
      .toUpperCase();

  const over = (fg, fa, bg) => ({
    r: fg.r * fa + bg.r * (1 - fa),
    g: fg.g * fa + bg.g * (1 - fa),
    b: fg.b * fa + bg.b * (1 - fa),
  });

  const channel = (c) => (c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4));
  const luminance = (c) => 0.2126 * channel(c.r) + 0.7152 * channel(c.g) + 0.0722 * channel(c.b);
  const contrast = (a, b) => {
    const la = luminance(a);
    const lb = luminance(b);
    return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
  };

  const visiblePaints = (fills) =>
    Array.isArray(fills) ? fills.filter((p) => p && p.visible !== false) : [];

  const textColor = (node) => {
    const paints = visiblePaints(node.fills);
    if (paints.length !== 1 || paints[0].type !== "SOLID") {
      return {
        reason:
          paints.length === 0 ? "text has no visible fill" : "non-solid or multiple text fills",
      };
    }
    const p = paints[0];
    const alpha = typeof p.opacity === "number" ? p.opacity : 1;
    const nodeAlpha = typeof node.opacity === "number" ? node.opacity : 1;
    return { color: p.color, alpha: alpha * nodeAlpha };
  };

  const backgroundColor = (node) => {
    const chain = [];
    let cur = node.parent;
    while (cur && cur.type !== "PAGE" && cur.type !== "DOCUMENT") {
      chain.unshift(cur);
      cur = cur.parent;
    }
    let bg = WHITE;
    for (const ancestor of chain) {
      if (ancestor.visible === false) continue;
      const paints = visiblePaints(ancestor.fills);
      for (const p of paints) {
        if (p.type !== "SOLID") {
          return { reason: "non-solid background on " + (ancestor.name || ancestor.id) };
        }
        const alpha =
          (typeof p.opacity === "number" ? p.opacity : 1) *
          (typeof ancestor.opacity === "number" ? ancestor.opacity : 1);
        bg = over(p.color, alpha, bg);
      }
    }
    return { color: bg };
  };

  const isLargeText = (size, weight, style) =>
    size >= 24 || (size >= 18.66 && (weight >= 700 || /\bbold\b/i.test(style || "")));

  let checkedCount = 0;
  let passCount = 0;
  let failCount = 0;
  let unverifiedCount = 0;
  const failures = [];
  const unverifiedExamples = [];
  const unverifiedReasons = {};

  const checkText = (node) => {
    checkedCount++;
    const markUnverified = (reason) => {
      unverifiedCount++;
      unverifiedReasons[reason] = (unverifiedReasons[reason] || 0) + 1;
      if (unverifiedExamples.length < 20) {
        unverifiedExamples.push({ id: node.id, name: node.name, reason });
      }
    };

    if (typeof node.fontSize !== "number") {
      markUnverified("mixed or missing fontSize");
      return;
    }
    const fg = textColor(node);
    if (fg.reason) {
      markUnverified(fg.reason);
      return;
    }
    const bg = backgroundColor(node);
    if (bg.reason) {
      markUnverified(bg.reason);
      return;
    }

    const chars = typeof node.characters === "string" ? node.characters : "";
    const style = node.fontName && typeof node.fontName === "object" ? node.fontName.style : "";
    const weight = typeof node.fontWeight === "number" ? node.fontWeight : 400;
    const large = isLargeText(node.fontSize, weight, style);
    const minRatio = large ? thresholdLarge : thresholdNormal;
    const effectiveFg = fg.alpha < 1 ? over(fg.color, fg.alpha, bg.color) : fg.color;
    const ratio = Math.round(contrast(effectiveFg, bg.color) * 100) / 100;

    if (ratio >= minRatio) {
      passCount++;
    } else {
      failCount++;
      if (failures.length < 30) {
        failures.push({
          id: node.id,
          name: node.name,
          text: chars.slice(0, 60),
          foregroundHex: hex(effectiveFg),
          backgroundHex: hex(bg.color),
          ratio,
          minRatio,
        });
      }
    }
  };

  const walk = (node, depth) => {
    if (!includeHidden && node.visible === false) return;
    if (node.type === "TEXT") checkText(node);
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
    checkedCount,
    passCount,
    failCount,
    unverifiedCount,
    failures,
    unverifiedReasons,
    unverifiedExamples,
  };
})();
