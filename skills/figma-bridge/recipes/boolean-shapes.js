/* global figma, args */
return (async () => {
  // Vector boolean operation on 2+ shape layers. Write (creates a BooleanOperationNode).
  // Never calls remove on nodes. Note: Figma boolean ops reparent/consume their input nodes
  // into the new boolean group, so standalone inputs are grouped under the result.
  // args: { nodeIds: string[], operation: "UNION"|"SUBTRACT"|"INTERSECT"|"EXCLUDE", parentId?, name? }
  const ops = { UNION: "union", SUBTRACT: "subtract", INTERSECT: "intersect", EXCLUDE: "exclude" };
  const method = ops[args.operation];
  if (!method)
    throw new Error("boolean-shapes: operation must be UNION, SUBTRACT, INTERSECT or EXCLUDE");
  if (!Array.isArray(args.nodeIds) || args.nodeIds.length < 2) {
    throw new Error("boolean-shapes: nodeIds must list at least 2 node ids");
  }
  if (new Set(args.nodeIds).size !== args.nodeIds.length) {
    throw new Error("boolean-shapes: nodeIds must not contain duplicates");
  }

  const nodes = [];
  for (const id of args.nodeIds) {
    const node = await figma.getNodeByIdAsync(id);
    if (!node) throw new Error("boolean-shapes: node not found: " + id);
    if (!("width" in node) || node.type === "PAGE" || node.type === "DOCUMENT") {
      throw new Error(
        "boolean-shapes: node cannot be used in a boolean op: " + id + " (" + node.type + ")"
      );
    }
    nodes.push(node);
  }

  let parent = nodes[0].parent;
  if (args.parentId) {
    parent = await figma.getNodeByIdAsync(args.parentId);
    if (!parent) throw new Error("boolean-shapes: parentId not found: " + args.parentId);
  }
  if (!parent || !("children" in parent) || typeof parent.appendChild !== "function") {
    throw new Error("boolean-shapes: target parent cannot hold children");
  }
  if (nodes.includes(parent) || nodes.some((n) => parent.id === n.id || hasDescendant(n, parent))) {
    throw new Error("boolean-shapes: target parent is inside the selected nodes");
  }

  function hasDescendant(ancestor, target) {
    if (!Array.isArray(ancestor.children)) return false;
    return ancestor.children.some((c) => c.id === target.id || hasDescendant(c, target));
  }

  for (const node of nodes) {
    if (node.parent !== parent) parent.appendChild(node);
  }

  const result = figma[method](nodes, parent);
  if (args.name) result.name = args.name;

  return {
    id: result.id,
    name: result.name,
    type: result.type,
    width: result.width,
    height: result.height,
    childCount: result.children ? result.children.length : 0,
  };
})();
