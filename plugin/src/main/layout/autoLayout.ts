import { isFigJam } from "../figma/editor";
import { getSceneNodeById } from "../figma/lookup";
import type { OperationInput } from "../registry";

export const setAutoLayout = async ({ nodeIds, params }: OperationInput<"set_auto_layout">) => {
  if (isFigJam()) {
    throw new Error("set_auto_layout is not available in FigJam");
  }
  const nodeId = nodeIds[0];
  if (!nodeId) {
    throw new Error("nodeIds is required for set_auto_layout");
  }

  const node = await getSceneNodeById(nodeId);
  if (node.type === "SECTION") {
    throw new Error(`Auto-layout is not supported on sections in Figma's API: ${node.id}`);
  }
  if (!("layoutMode" in node)) {
    throw new Error(`Node does not support auto-layout: ${node.id}`);
  }
  if (
    params.gridRowCount !== undefined &&
    params.gridRowSizes !== undefined &&
    params.gridRowCount !== params.gridRowSizes.length
  ) {
    throw new Error(
      `set_auto_layout: gridRowSizes length (${params.gridRowSizes.length}) must match gridRowCount (${params.gridRowCount}) on ${node.id}`
    );
  }
  if (
    params.gridColumnCount !== undefined &&
    params.gridColumnSizes !== undefined &&
    params.gridColumnCount !== params.gridColumnSizes.length
  ) {
    throw new Error(
      `set_auto_layout: gridColumnSizes length (${params.gridColumnSizes.length}) must match gridColumnCount (${params.gridColumnCount}) on ${node.id}`
    );
  }
  if (
    params.gridAutoTracks === "ROWS" &&
    (params.gridRowCount !== undefined || params.gridRowSizes !== undefined)
  ) {
    throw new Error(
      `set_auto_layout: gridRowCount and gridRowSizes cannot be set together with gridAutoTracks='ROWS' on ${node.id}`
    );
  }
  const applied: Record<string, unknown> = {};
  const isGridTarget =
    params.layoutMode === "GRID" || (params.layoutMode === undefined && node.layoutMode === "GRID");

  // Switch mode first so grid fields are writable and flex gaps apply to the right mode.
  if (params.layoutMode !== undefined) {
    node.layoutMode = params.layoutMode;
    applied.layoutMode = params.layoutMode;
  }

  if (isGridTarget) {
    // Figma throws on gridRowCount / rowSizes writes while gridAutoTracks is 'ROWS'.
    const wantsManualRows = params.gridRowCount !== undefined || params.gridRowSizes !== undefined;
    const nextAutoTracks = params.gridAutoTracks ?? (wantsManualRows ? "NONE" : undefined);
    if (nextAutoTracks !== undefined) {
      if (node.gridAutoTracks !== nextAutoTracks) {
        node.gridAutoTracks = nextAutoTracks;
      }
      applied.gridAutoTracks = nextAutoTracks;
    }

    if (params.gridColumnGap !== undefined) {
      node.gridColumnGap = params.gridColumnGap;
      applied.gridColumnGap = params.gridColumnGap;
    }
    if (params.gridRowGap !== undefined) {
      node.gridRowGap = params.gridRowGap;
      applied.gridRowGap = params.gridRowGap;
    }
    if (params.gridColumnCount !== undefined) {
      node.gridColumnCount = params.gridColumnCount;
      applied.gridColumnCount = node.gridColumnCount;
    }
    if (params.gridRowCount !== undefined) {
      node.gridRowCount = params.gridRowCount;
      applied.gridRowCount = node.gridRowCount;
    }
    if (params.gridColumnSizes !== undefined) {
      writeGridTrackSizes(node, "gridColumnSizes", params.gridColumnSizes, nodeId);
      applied.gridColumnSizes = node.gridColumnSizes.map((t) => ({ ...t }));
    }
    if (params.gridRowSizes !== undefined) {
      writeGridTrackSizes(node, "gridRowSizes", params.gridRowSizes, nodeId);
      applied.gridRowSizes = node.gridRowSizes.map((t) => ({ ...t }));
    }
  }

  if (!isGridTarget && params.itemSpacing !== undefined) {
    node.itemSpacing = params.itemSpacing;
    applied.itemSpacing = params.itemSpacing;
  }
  if (!isGridTarget && params.counterAxisSpacing !== undefined) {
    node.counterAxisSpacing = params.counterAxisSpacing;
    applied.counterAxisSpacing = params.counterAxisSpacing;
  }

  if (params.paddingTop !== undefined) {
    node.paddingTop = params.paddingTop;
    applied.paddingTop = params.paddingTop;
  }
  if (params.paddingRight !== undefined) {
    node.paddingRight = params.paddingRight;
    applied.paddingRight = params.paddingRight;
  }
  if (params.paddingBottom !== undefined) {
    node.paddingBottom = params.paddingBottom;
    applied.paddingBottom = params.paddingBottom;
  }
  if (params.paddingLeft !== undefined) {
    node.paddingLeft = params.paddingLeft;
    applied.paddingLeft = params.paddingLeft;
  }

  if (params.primaryAxisAlignItems !== undefined) {
    node.primaryAxisAlignItems = params.primaryAxisAlignItems;
    applied.primaryAxisAlignItems = params.primaryAxisAlignItems;
  }
  if (params.counterAxisAlignItems !== undefined) {
    node.counterAxisAlignItems = params.counterAxisAlignItems;
    applied.counterAxisAlignItems = params.counterAxisAlignItems;
  }

  if (params.primaryAxisSizingMode !== undefined) {
    node.primaryAxisSizingMode = params.primaryAxisSizingMode;
    applied.primaryAxisSizingMode = params.primaryAxisSizingMode;
  }
  if (params.counterAxisSizingMode !== undefined) {
    node.counterAxisSizingMode = params.counterAxisSizingMode;
    applied.counterAxisSizingMode = params.counterAxisSizingMode;
  }

  if (params.layoutWrap !== undefined) {
    node.layoutWrap = params.layoutWrap;
    applied.layoutWrap = params.layoutWrap;
  }

  return {
    nodeId: node.id,
    nodeName: node.name,
    applied,
  };
};

type GridTrackInput = { type: "FIXED" | "FLEX"; value: number } | { type: "HUG" };

function writeGridTrackSizes(
  node: { gridRowSizes: GridTrackSize[]; gridColumnSizes: GridTrackSize[] },
  field: "gridRowSizes" | "gridColumnSizes",
  sizes: GridTrackInput[],
  nodeId: string
): void {
  const tracks = node[field];
  if (tracks.length < sizes.length) {
    throw new Error(
      `set_auto_layout: Figma created only ${tracks.length} tracks for ${field} (need ${sizes.length}) on ${nodeId}`
    );
  }
  for (let i = 0; i < sizes.length; i++) {
    const size = sizes[i];
    // GridTrackSize properties are non-configurable host accessors: `delete` throws. HUG keeps or
    // assigns its default value; never set value after switching to HUG (set value before type if needed).
    if (size.type === "HUG") {
      tracks[i].type = "HUG";
    } else {
      tracks[i].type = size.type;
      tracks[i].value = size.value;
    }
  }
}
