// Exports the design library open in Figma to one zip an agent can browse offline:
// README.md (index), tokens.json (styles and variables), and per page a .png + .md for every
// component and every documentation frame. Read-only on the Figma side.
// Usage: node export.mjs [link or file name part] [out.zip]   (default: the only open file, ~/Downloads)
// A link is opened in Figma when it is not open yet.
// Starts a bridge server and the plugin when they are not running. Node 22+, no dependencies.

import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import path from "node:path";

const [match = "", outArg] = process.argv.slice(2);
const isLink = match.startsWith("https://");
const root = path.resolve(import.meta.dirname, "../..");
const base = "http://127.0.0.1:" + (process.env.FIGMA_BRIDGE_PORT ?? 1994);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const rpc = async (tool, params, fileKey) => {
  const res = await fetch(base + "/rpc", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ tool, params, fileKey }),
  });
  const { data, error } = await res.json();
  if (error) throw new Error(error);
  return data;
};
const findFile = async () => {
  const files = (await rpc("list_files")).filter((f) => isLink || f.fileName.includes(match));
  if (files.length > 1)
    throw new Error("several files open, name one: " + files.map((f) => f.fileName).join(", "));
  return files[0];
};

// --- Plugin side (run_script bodies) ---

const PLAN = `
await figma.loadAllPagesAsync();
const hex = (c, o = 1) => "#" + [c.r, c.g, c.b, (c.a ?? 1) * o].map((v) => Math.round(v * 255).toString(16).padStart(2, "0")).join("").replace(/ff$/, "");
const paint = (p) => p.type === "SOLID" ? hex(p.color, p.opacity) : p.gradientStops ? p.type.toLowerCase() + "(" + p.gradientStops.map((s) => hex(s.color) + " " + Math.round(s.position * 100) + "%").join(", ") + ")" : p.type.toLowerCase();
const byName = (list, value) => Object.fromEntries(list.map((s) => [s.name, value(s)]));
const vars = await figma.variables.getLocalVariablesAsync();
const names = Object.fromEntries(vars.map((v) => [v.id, v.name]));
const value = (v) => v?.type === "VARIABLE_ALIAS" ? "{" + (names[v.id] ?? v.id) + "}" : v?.r !== undefined ? hex(v) : typeof v === "number" ? Math.round(v * 1000) / 1000 : v;
const collections = await figma.variables.getLocalVariableCollectionsAsync();
return {
  names,
  tokens: {
    variables: byName(collections, (c) => byName(vars.filter((v) => v.variableCollectionId === c.id), (v) => byName(c.modes, (m) => value(v.valuesByMode[m.modeId])))),
    colors: byName(await figma.getLocalPaintStylesAsync(), (s) => s.paints.filter((p) => p.visible !== false).map(paint).join(", ")),
    text: byName(await figma.getLocalTextStylesAsync(), (s) => ({ font: s.fontName.family ? s.fontName.family + " " + s.fontName.style : "mixed", size: s.fontSize, lineHeight: s.lineHeight.value ?? "auto", letterSpacing: Math.round(s.letterSpacing.value * 100) / 100 })),
    effects: byName(await figma.getLocalEffectStylesAsync(), (s) => s.effects.map((e) => ({ type: e.type, color: e.color && hex(e.color), x: e.offset?.x, y: e.offset?.y, blur: e.radius, spread: e.spread }))),
  },
  pages: figma.root.children.map((page) => ({
    name: page.name,
    components: page.findAllWithCriteria({ types: ["COMPONENT_SET", "COMPONENT"] }).filter((c) => c.parent.type !== "COMPONENT_SET").map((c) => ({
      id: c.id, name: c.name, description: c.description, width: c.width, height: c.height,
      variants: c.type === "COMPONENT_SET" ? c.children.map((v) => v.id) : [],
    })),
    frames: page.children.filter((n) => ["FRAME", "SECTION", "GROUP"].includes(n.type)).map((n) => ({
      id: n.id, name: n.name, width: n.width, height: n.height,
      text: n.findAll((t) => {
        if (t.type !== "TEXT" || !t.visible) return false;
        for (let p = t.parent; p !== n; p = p.parent) if (/INSTANCE|COMPONENT/.test(p.type)) return false;
        return true;
      }).map((t) => ({ t: t.characters.trim(), x: t.absoluteTransform[0][2], y: Math.round(t.absoluteTransform[1][2]) })).sort((a, b) => a.y - b.y || a.x - b.x).map((e) => e.t).filter((t, i, all) => t && all.indexOf(t) === i),
    })),
  })),
};`;

const NODE = `
const node = await figma.getNodeByIdAsync(args.id);
const scale = Math.max(node.width, node.height) < 1000 ? 2 : 1;
return {
  png: figma.base64Encode(await node.exportAsync({ format: "PNG", constraint: { type: "SCALE", value: scale } })),
  rest: args.rest ? await node.exportAsync({ format: "JSON_REST_V1" }) : null,
};`;

// --- Outline: one line per node from Figma's own REST JSON, in CSS words ---

const hex = (c, o = 1) =>
  "#" +
  [c.r, c.g, c.b, (c.a ?? 1) * o]
    .map((v) =>
      Math.round(v * 255)
        .toString(16)
        .padStart(2, "0")
    )
    .join("")
    .replace(/ff$/, "");
const n = (v) => Math.round(v * 100) / 100;

const named = (name, value) => (name ? name + " (" + value + ")" : value);
const VAR_KEYS = {
  itemSpacing: "gap",
  rectangleCornerRadii: "radius",
  individualStrokeWeights: "border-width",
};
const outline = (rest, local, names) => {
  const styleName = (id) => rest.styles?.[id]?.name;
  const paints = (list, style) => {
    const seen = (list ?? []).filter((p) => p.visible !== false);
    if (!seen.length) return "";
    const value = seen
      .map((p) =>
        p.type === "SOLID"
          ? named(names[p.boundVariables?.color?.id], hex(p.color, p.opacity))
          : p.gradientStops
            ? p.type.toLowerCase() + "(" + p.gradientStops.map((s) => hex(s.color)).join(", ") + ")"
            : p.type.toLowerCase()
      )
      .join(", ");
    return style ? styleName(style) + " (" + value + ")" : value;
  };
  // Paint colors carry their variable inline; every other binding (gap, radius, size...) goes here.
  const bindings = (node) =>
    Object.entries(node.boundVariables ?? {})
      .filter(([key]) => key !== "fills" && key !== "strokes")
      .flatMap(([key, bound]) =>
        key === "size"
          ? [
              ["width", bound.x],
              ["height", bound.y],
            ].filter(([, b]) => b)
          : [[VAR_KEYS[key] ?? key, bound]]
      )
      .map(([key, bound]) => {
        const ids = [bound.id ? bound : Object.values(bound)].flat().map((b) => names[b.id]);
        return key + "=" + [...new Set(ids.filter(Boolean))].join("/");
      })
      .filter((entry) => !entry.endsWith("="))
      .join(", ");
  const sides = (list) => (list.every((v) => v === list[0]) ? list[0] : list.map(n).join(" "));

  const describe = (node, parent) => {
    const box = node.absoluteBoundingBox;
    const from = parent?.absoluteBoundingBox;
    const out = [node.type.toLowerCase(), JSON.stringify(node.name)];
    const add = (key, value) => value && out.push(key + ": " + value + ";");
    if (box) out.push(n(box.width) + "x" + n(box.height));
    if (box && from) out.push("@" + n(box.x - from.x) + "," + n(box.y - from.y));
    if (node.visible === false) return [...out, "hidden"].join(" ");
    if (node.type === "INSTANCE") {
      const component = rest.components?.[node.componentId];
      const set = rest.componentSets?.[component?.componentSetId];
      const name = [set?.name, component?.name].filter(Boolean).join(" | ");
      if (name) out.push("= " + JSON.stringify(name));
    }
    if (node.characters) out.push("text: " + JSON.stringify(node.characters));
    if (node.layoutMode && node.layoutMode !== "NONE") {
      add("layout", node.layoutMode.toLowerCase());
      add("gap", node.itemSpacing && n(node.itemSpacing));
      add("justify", node.primaryAxisAlignItems?.toLowerCase());
      add("align", node.counterAxisAlignItems?.toLowerCase());
      const pad = ["Top", "Right", "Bottom", "Left"].map((s) => node["padding" + s] ?? 0);
      add("padding", sides(pad));
    }
    const textual = node.type === "TEXT";
    add(textual ? "color" : "fill", paints(node.fills, node.styles?.fill ?? node.styles?.fills));
    const stroke = paints(node.strokes, node.styles?.stroke ?? node.styles?.strokes);
    const weights = node.individualStrokeWeights;
    const width = weights
      ? sides([weights.top, weights.right, weights.bottom, weights.left])
      : node.strokeWeight;
    if (stroke && width) add("border", width + " " + node.strokeAlign.toLowerCase() + " " + stroke);
    add("radius", node.rectangleCornerRadii ? sides(node.rectangleCornerRadii) : node.cornerRadius);
    add("opacity", node.opacity !== undefined && node.opacity < 1 && String(n(node.opacity)));
    const effects = (node.effects ?? []).filter((e) => e.visible !== false);
    if (effects.length)
      add(
        "effect",
        styleName(node.styles?.effect) ??
          effects
            .map((e) =>
              [e.type.toLowerCase(), e.offset?.x, e.offset?.y, e.radius, e.color && hex(e.color)]
                .filter((v) => v !== undefined)
                .join(" ")
            )
            .join(", ")
      );
    if (textual && node.style) {
      const { fontFamily, fontWeight, fontSize, lineHeightPx, textAlignHorizontal } = node.style;
      const font = [fontFamily, fontWeight, fontSize + "/" + n(lineHeightPx)].join(" ");
      const name = styleName(node.styles?.text);
      add("font", name ? name + " (" + font + ")" : font);
      if (textAlignHorizontal !== "LEFT") add("text-align", textAlignHorizontal.toLowerCase());
    }
    add("vars", bindings(node));
    return out.join(" ");
  };

  const lines = [];
  // Inside an instance of a component that has its own file, only overridden nodes are news.
  const walk = (node, parent, depth, overridden) => {
    const at = lines.length;
    if (node.type === "INSTANCE" && node.visible !== false && local.has(node.componentId))
      overridden = new Set([
        ...(overridden ?? []),
        ...(node.overrides ?? []).map((o) => o.id).filter((id) => id !== node.id),
      ]);
    else if (overridden && node.type === "INSTANCE" && overridden.has(node.id)) overridden = null;
    if (node.visible !== false && node.type !== "BOOLEAN_OPERATION")
      for (const child of node.children ?? []) walk(child, node, depth + 1, overridden);
    const keep =
      !overridden || overridden.has(node.id) || lines.length > at || local.has(node.componentId);
    if (keep) lines.splice(at, 0, "  ".repeat(depth) + "- " + describe(node, parent));
  };
  walk(rest.document, null, 0, null);
  return lines.join("\n");
};

// --- Run ---

const slug = (name, taken) => {
  const clean =
    name
      .replace(/[^A-Za-z0-9.]+/g, "-")
      .replace(/\.?-+/g, "-")
      .replace(/^[-.]+|[-.]+$/g, "") || "untitled";
  let result = clean;
  for (let i = 2; taken.has(result.toLowerCase()); i++) result = clean + "-" + i;
  taken.add(result.toLowerCase());
  return result;
};

let server;
const work = mkdtempSync(path.join(tmpdir(), "figma-library-"));
try {
  if (!(await fetch(base + "/ping").catch(() => null))) {
    server = spawn(process.execPath, [path.join(root, "server/dist/index.js")], {
      env: { ...process.env, FIGMA_BRIDGE_ENABLE_RUN_SCRIPT: "1" },
      stdio: ["pipe", "ignore", "ignore"],
    });
    for (let i = 0; i < 40 && !(await fetch(base + "/ping").catch(() => null)); i++)
      await sleep(250);
  }
  let file;
  // A running plugin reconnects by itself. It cannot tell its file key, so a link always relaunches
  // the plugin in the linked file, which also closes it everywhere else.
  for (let i = 0; i < 8 && !isLink && !(file = await findFile()); i++) await sleep(500);
  if (!file) {
    const open = path.join(root, "tools/relaunch-plugin/open.mjs");
    const opened = spawnSync(process.execPath, [open, "--file", match], { stdio: "inherit" });
    if (opened.status !== 0) throw new Error("could not start the plugin in the file");
    file = await findFile();
    if (!file) throw new Error("the plugin is not running in a matching file");
  }
  const run = async (code, args) => (await rpc("run_script", { code, args }, file.fileKey)).result;

  const { names, tokens, pages } = await run(PLAN);
  const local = new Set(pages.flatMap((p) => p.components.flatMap((c) => [c.id, ...c.variants])));
  const name = slug(file.fileName, new Set());
  const dir = path.join(work, name);
  const save = (rel, data) => {
    mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    writeFileSync(path.join(dir, rel), data);
  };
  save("tokens.json", JSON.stringify(tokens, null, 2) + "\n");

  const index = [
    "# " + file.fileName,
    "",
    "Offline export of a Figma library. Each entry has a `.png` (what it looks like) and a `.md` beside it.",
    "",
    "- `tokens.json`: color, text and effect styles and variables, by name.",
    '- Component `.md`: variants, then one line per layer: type, name, size, @position in its parent, CSS-like properties. `token (value)` means the layer uses that token, `vars:` lists the variables behind its other values; `= "Name"` is the component an instance comes from, and only its overridden layers are listed when that component has its own file here.',
    "- Frame `.md`: the text written on a documentation frame.",
  ];
  const taken = new Set();
  const total = pages.reduce((sum, p) => sum + p.components.length + p.frames.length, 0);
  let done = 0;
  for (const page of pages) {
    if (!page.components.length && !page.frames.length) continue;
    const folder = slug(page.name, taken);
    const files = new Set();
    index.push("", "## " + page.name.trim(), "");
    for (const frame of page.frames) {
      const rel = folder + "/frames/" + slug(frame.name, files);
      const { png } = await run(NODE, { id: frame.id });
      save(rel + ".png", Buffer.from(png, "base64"));
      save(rel + ".md", ["# " + frame.name, "", ...frame.text].join("\n") + "\n");
      index.push("- [frame: " + frame.name + "](" + rel + ".md)");
      console.error(++done + "/" + total + " " + rel);
    }
    files.clear();
    const plain = []; // no variants; an icon page has thousands, so those share one line
    for (const c of page.components) {
      const rel = folder + "/" + slug(c.name, files);
      const { png, rest } = await run(NODE, { id: c.id, rest: true });
      save(rel + ".png", Buffer.from(png, "base64"));
      const head = ["# " + c.name, "", ...(c.description ? [c.description, ""] : [])];
      const props = Object.entries(rest.document.componentPropertyDefinitions ?? {}).map(
        ([key, d]) =>
          key.split("#")[0] + ": " + (d.variantOptions?.join(" / ") ?? d.type.toLowerCase())
      );
      if (props.length) head.push(...props.map((p) => "- " + p), "");
      save(rel + ".md", [...head, "## Layers", "", outline(rest, local, names)].join("\n") + "\n");
      if (props.length) index.push("- [" + c.name + "](" + rel + ".md) -- " + props.join("; "));
      else plain.push([c.name, rel]);
      console.error(++done + "/" + total + " " + rel);
    }
    if (plain.length > 30)
      index.push(
        "- " +
          plain.length +
          " in `" +
          folder +
          "/`: " +
          plain.map(([, rel]) => path.basename(rel)).join(", ")
      );
    else index.push(...plain.map(([name, rel]) => "- [" + name + "](" + rel + ".md)"));
  }
  save("README.md", index.join("\n") + "\n");

  const out = path.resolve(outArg || path.join(homedir(), "Downloads", name + ".zip"));
  // bsdtar writes zip; on Windows name it in full, Git Bash puts GNU tar first.
  const tar =
    process.platform === "win32" ? path.join(process.env.SystemRoot, "System32/tar.exe") : "tar";
  const zip = spawnSync(tar, ["-a", "-cf", out, "-C", work, name], { stdio: "inherit" });
  if (zip.status !== 0) throw new Error("zip failed");
  console.log("wrote " + out);
} finally {
  rmSync(work, { recursive: true, force: true });
  server?.kill();
}
