/* global figma, args */
return (async () => {
  // Per-range text styling (fills, font, size, line height). Write on existing text node.
  // args: { nodeId, ranges: [{ start, end?, fontFamily?, fontStyle?, fontSize?, hex?, lineHeightPx? }] }
  const node = await figma.getNodeByIdAsync(args.nodeId);
  if (!node) throw new Error("set-text-ranges: node not found: " + args.nodeId);
  if (node.type !== "TEXT")
    throw new Error("set-text-ranges: node is " + node.type + ", expected TEXT");
  if (!Array.isArray(args.ranges) || args.ranges.length === 0) {
    throw new Error("set-text-ranges: args.ranges must be a non-empty array");
  }

  const length = node.characters.length;
  const prepared = args.ranges.map((r, index) => {
    const start = r.start;
    const end = r.end === undefined ? length : r.end;
    if (
      !Number.isInteger(start) ||
      !Number.isInteger(end) ||
      start < 0 ||
      end > length ||
      start >= end
    ) {
      throw new Error(
        "set-text-ranges: range " +
          index +
          " out of bounds: start=" +
          start +
          " end=" +
          end +
          " (length=" +
          length +
          ")"
      );
    }
    if (r.fontSize !== undefined && !(typeof r.fontSize === "number" && r.fontSize > 0)) {
      throw new Error("set-text-ranges: range " + index + " fontSize must be a positive number");
    }
    return { ...r, start, end };
  });

  // setRangeFontSize / setRangeFills require the existing font in the range to be loaded.
  const existingFonts = node.getRangeAllFontNames(0, length);
  for (const font of existingFonts) {
    await figma.loadFontAsync(font);
  }

  // Pre-load and resolve target fonts so every mutation below has its font ready.
  const resolved = [];
  for (const r of prepared) {
    if (r.fontFamily !== undefined || r.fontStyle !== undefined) {
      const base = r.fontFamily
        ? { family: r.fontFamily, style: r.fontStyle || "Regular" }
        : (() => {
            const current = node.getRangeFontName(r.start, r.start + 1);
            return { family: current.family, style: r.fontStyle || current.style };
          })();
      await figma.loadFontAsync(base);
      resolved.push({ r, fontName: base });
    } else {
      resolved.push({ r, fontName: null });
    }
  }

  for (const { r, fontName } of resolved) {
    if (fontName) node.setRangeFontName(r.start, r.end, fontName);
    if (r.fontSize !== undefined) node.setRangeFontSize(r.start, r.end, r.fontSize);
    if (r.hex !== undefined) {
      const hex = String(r.hex).replace(/^#/, "");
      if (!/^[0-9a-fA-F]{6}$/.test(hex)) {
        throw new Error("set-text-ranges: invalid hex color: " + r.hex);
      }
      const value = parseInt(hex, 16);
      const color = {
        r: ((value >> 16) & 255) / 255,
        g: ((value >> 8) & 255) / 255,
        b: (value & 255) / 255,
      };
      node.setRangeFills(r.start, r.end, [{ type: "SOLID", color }]);
    }
    if (r.lineHeightPx !== undefined) {
      if (!(typeof r.lineHeightPx === "number" && r.lineHeightPx > 0)) {
        throw new Error("set-text-ranges: lineHeightPx must be a positive number");
      }
      node.setRangeLineHeight(r.start, r.end, { unit: "PIXELS", value: r.lineHeightPx });
    }
  }

  return { nodeId: node.id, updatedRanges: prepared.length, characters: length };
})();
