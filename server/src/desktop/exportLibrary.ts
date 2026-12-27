import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { bridgeVersion, call, connectedFiles, type ConnectedFile } from "./client.js";
import { openFigma, type Log } from "./open.js";

/**
 * Exports the design library open in Figma to one zip an agent can browse offline: README.md
 * (index), tokens.json (styles and variables), and per page a .png + .md for every component and
 * every documentation frame. Read-only on the Figma side.
 */

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

interface Color {
  r: number;
  g: number;
  b: number;
  a?: number;
}

interface Alias {
  id: string;
}

type Binding = Alias | Alias[] | Record<string, Alias>;

interface RestPaint {
  type: string;
  visible?: boolean;
  opacity?: number;
  color?: Color;
  gradientStops?: { color: Color }[];
  boundVariables?: { color?: Alias };
}

interface RestEffect {
  type: string;
  visible?: boolean;
  offset?: { x: number; y: number };
  radius?: number;
  color?: Color;
}

/** The parts of a JSON_REST_V1 node the outline reads. */
interface RestNode {
  id: string;
  name: string;
  type: string;
  visible?: boolean;
  children?: RestNode[];
  characters?: string;
  absoluteBoundingBox?: { x: number; y: number; width: number; height: number };
  componentId?: string;
  overrides?: { id: string }[];
  componentPropertyDefinitions?: Record<string, { type: string; variantOptions?: string[] }>;
  layoutMode?: string;
  itemSpacing?: number;
  primaryAxisAlignItems?: string;
  counterAxisAlignItems?: string;
  paddingTop?: number;
  paddingRight?: number;
  paddingBottom?: number;
  paddingLeft?: number;
  fills?: RestPaint[];
  strokes?: RestPaint[];
  strokeWeight?: number;
  strokeAlign?: string;
  individualStrokeWeights?: { top: number; right: number; bottom: number; left: number };
  cornerRadius?: number;
  rectangleCornerRadii?: number[];
  opacity?: number;
  effects?: RestEffect[];
  styles?: Record<string, string>;
  style?: {
    fontFamily: string;
    fontWeight: number;
    fontSize: number;
    lineHeightPx: number;
    textAlignHorizontal: string;
  };
  boundVariables?: Record<string, Binding>;
}

interface RestExport {
  document: RestNode;
  styles?: Record<string, { name: string }>;
  components?: Record<string, { name: string; componentSetId?: string }>;
  componentSets?: Record<string, { name: string }>;
}

interface PlanComponent {
  id: string;
  name: string;
  description: string;
  variants: string[];
}

interface Plan {
  names: Record<string, string>;
  tokens: unknown;
  pages: {
    name: string;
    components: PlanComponent[];
    frames: { id: string; name: string; text: string[] }[];
  }[];
}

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

const hex = (c: Color, o = 1): string =>
  "#" +
  [c.r, c.g, c.b, (c.a ?? 1) * o]
    .map((v) =>
      Math.round(v * 255)
        .toString(16)
        .padStart(2, "0")
    )
    .join("")
    .replace(/ff$/, "");
const n = (v: number): number => Math.round(v * 100) / 100;

const named = (name: string | undefined, value: string): string =>
  name ? name + " (" + value + ")" : value;
const VAR_KEYS: Record<string, string> = {
  itemSpacing: "gap",
  rectangleCornerRadii: "radius",
  individualStrokeWeights: "border-width",
};
const isAlias = (binding: Binding): binding is Alias =>
  "id" in binding && typeof binding.id === "string";

const outline = (rest: RestExport, local: Set<string>, names: Record<string, string>): string => {
  const styleName = (id?: string): string | undefined => (id ? rest.styles?.[id]?.name : undefined);
  const isLocal = (id?: string): boolean => id !== undefined && local.has(id);
  const paints = (list?: RestPaint[], style?: string): string => {
    const seen = (list ?? []).filter((p) => p.visible !== false);
    if (!seen.length) return "";
    const value = seen
      .map((p) =>
        p.type === "SOLID" && p.color
          ? named(names[p.boundVariables?.color?.id ?? ""], hex(p.color, p.opacity))
          : p.gradientStops
            ? p.type.toLowerCase() + "(" + p.gradientStops.map((s) => hex(s.color)).join(", ") + ")"
            : p.type.toLowerCase()
      )
      .join(", ");
    return style ? styleName(style) + " (" + value + ")" : value;
  };
  // Paint colors carry their variable inline; every other binding (gap, radius, size...) goes here.
  const bindings = (node: RestNode): string =>
    Object.entries(node.boundVariables ?? {})
      .filter(([key]) => key !== "fills" && key !== "strokes")
      .flatMap(([key, bound]): [string, Binding][] =>
        key === "size" && !isAlias(bound)
          ? Object.entries(bound).map(([axis, b]) => [axis === "x" ? "width" : "height", b])
          : [[VAR_KEYS[key] ?? key, bound]]
      )
      .map(([key, bound]) => {
        const ids = (isAlias(bound) ? [bound] : Object.values(bound)).map((b) => names[b.id]);
        return key + "=" + [...new Set(ids.filter(Boolean))].join("/");
      })
      .filter((entry) => !entry.endsWith("="))
      .join(", ");
  const sides = (list: number[]): string =>
    list.every((v) => v === list[0]) ? String(list[0]) : list.map(n).join(" ");
  // Zero is the default for every number here, so it says nothing.
  const shown = (value?: string): string => (value === "0" ? "" : (value ?? ""));

  const describe = (node: RestNode, parent: RestNode | null): string => {
    const box = node.absoluteBoundingBox;
    const from = parent?.absoluteBoundingBox;
    const out = [node.type.toLowerCase(), JSON.stringify(node.name)];
    const add = (key: string, value?: string): void => {
      if (value) out.push(key + ": " + value + ";");
    };
    if (box) out.push(n(box.width) + "x" + n(box.height));
    if (box && from) out.push("@" + n(box.x - from.x) + "," + n(box.y - from.y));
    if (node.visible === false) return [...out, "hidden"].join(" ");
    if (node.type === "INSTANCE") {
      const component = rest.components?.[node.componentId ?? ""];
      const set = rest.componentSets?.[component?.componentSetId ?? ""];
      const name = [set?.name, component?.name].filter(Boolean).join(" | ");
      if (name) out.push("= " + JSON.stringify(name));
    }
    if (node.characters) out.push("text: " + JSON.stringify(node.characters));
    if (node.layoutMode && node.layoutMode !== "NONE") {
      add("layout", node.layoutMode.toLowerCase());
      add("gap", shown(String(n(node.itemSpacing ?? 0))));
      add("justify", node.primaryAxisAlignItems?.toLowerCase());
      add("align", node.counterAxisAlignItems?.toLowerCase());
      const { paddingTop = 0, paddingRight = 0, paddingBottom = 0, paddingLeft = 0 } = node;
      add("padding", shown(sides([paddingTop, paddingRight, paddingBottom, paddingLeft])));
    }
    const textual = node.type === "TEXT";
    add(textual ? "color" : "fill", paints(node.fills, node.styles?.fill ?? node.styles?.fills));
    const stroke = paints(node.strokes, node.styles?.stroke ?? node.styles?.strokes);
    const weights = node.individualStrokeWeights;
    const width = weights
      ? sides([weights.top, weights.right, weights.bottom, weights.left])
      : String(node.strokeWeight ?? 0);
    if (stroke && shown(width)) {
      add("border", [width, node.strokeAlign?.toLowerCase(), stroke].join(" "));
    }
    add("radius", shown(sides(node.rectangleCornerRadii ?? [node.cornerRadius ?? 0])));
    if (node.opacity !== undefined && node.opacity < 1) add("opacity", String(n(node.opacity)));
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

  const lines: string[] = [];
  // Inside an instance of a component that has its own file, only overridden nodes are news.
  const walk = (
    node: RestNode,
    parent: RestNode | null,
    depth: number,
    overridden: Set<string> | null
  ): void => {
    const at = lines.length;
    if (node.type === "INSTANCE" && node.visible !== false && isLocal(node.componentId))
      overridden = new Set([
        ...(overridden ?? []),
        ...(node.overrides ?? []).map((o) => o.id).filter((id) => id !== node.id),
      ]);
    else if (overridden && node.type === "INSTANCE" && overridden.has(node.id)) overridden = null;
    if (node.visible !== false && node.type !== "BOOLEAN_OPERATION")
      for (const child of node.children ?? []) walk(child, node, depth + 1, overridden);
    const keep =
      !overridden || overridden.has(node.id) || lines.length > at || isLocal(node.componentId);
    if (keep) lines.splice(at, 0, "  ".repeat(depth) + "- " + describe(node, parent));
  };
  walk(rest.document, null, 0, null);
  return lines.join("\n");
};

// --- Run ---

const slug = (name: string, taken: Set<string>): string => {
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

/** The connected file to export; undefined when none matches yet. */
const pickFile = async (match: string): Promise<ConnectedFile | undefined> => {
  const files = (await connectedFiles()).filter(
    (f) => match.startsWith("https://") || f.fileName.includes(match)
  );
  if (files.length > 1) {
    throw new Error("several files open, name one: " + files.map((f) => f.fileName).join(", "));
  }
  return files[0];
};

export interface ExportOptions {
  /** figma.com link or part of the title; default: the only open file. */
  file?: string;
  /** Output zip; default: ~/Downloads/<file name>.zip. */
  target?: string;
  /** Part of a page name; default: every page. */
  page?: string;
}

/** @returns The path of the written zip. */
export async function exportLibrary(
  { file: match = "", target, page: pageName = "" }: ExportOptions,
  log: Log
): Promise<string> {
  let server: ChildProcess | undefined;
  const work = mkdtempSync(path.join(tmpdir(), "figma-library-"));
  try {
    if (!(await bridgeVersion())) {
      server = spawn(process.execPath, [path.join(import.meta.dirname, "../index.js")], {
        env: { ...process.env, FIGMA_BRIDGE_ENABLE_RUN_SCRIPT: "1" },
        stdio: ["pipe", "ignore", "ignore"],
        windowsHide: true,
      });
      for (let i = 0; i < 40 && !(await bridgeVersion()); i++) await sleep(250);
    }
    // A running plugin reconnects to a new server by itself. It cannot always tell its file key, so a
    // link goes through openFigma, which leaves the plugin running in the linked file only.
    let file: ConnectedFile | undefined;
    if (!match.startsWith("https://")) {
      for (let i = 0; i < 8 && !(file = await pickFile(match)); i++) await sleep(500);
    }
    if (!file) {
      log(await openFigma({ file: match }, log));
      file = await pickFile(match);
      if (!file) throw new Error("the plugin is not running in a matching file");
    }
    const { fileKey } = file;
    const run = async <T>(code: string, args?: Record<string, unknown>): Promise<T> => {
      const params = { code, ...(args && { args }) };
      return (await call<{ result: T }>({ tool: "run_script", params, fileKey })).result;
    };

    const { names, tokens, pages: allPages } = await run<Plan>(PLAN);
    const pages = allPages.filter((p) => p.name.toLowerCase().includes(pageName.toLowerCase()));
    if (pages.length === 0) {
      throw new Error(
        `no page matching "${pageName}"; pages: ${allPages.map((p) => p.name.trim()).join(", ")}`
      );
    }
    const local = new Set(pages.flatMap((p) => p.components.flatMap((c) => [c.id, ...c.variants])));
    const name = slug([file.fileName, pageName].filter(Boolean).join(" "), new Set());
    const dir = path.join(work, name);
    const save = (rel: string, data: string | Buffer): void => {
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
    const taken = new Set<string>();
    const total = pages.reduce((sum, p) => sum + p.components.length + p.frames.length, 0);
    let done = 0;
    for (const page of pages) {
      if (!page.components.length && !page.frames.length) continue;
      const folder = slug(page.name, taken);
      const files = new Set<string>();
      index.push("", "## " + page.name.trim(), "");
      for (const frame of page.frames) {
        const rel = folder + "/frames/" + slug(frame.name, files);
        const { png } = await run<{ png: string }>(NODE, { id: frame.id });
        save(rel + ".png", Buffer.from(png, "base64"));
        save(rel + ".md", ["# " + frame.name, "", ...frame.text].join("\n") + "\n");
        index.push("- [frame: " + frame.name + "](" + rel + ".md)");
        log(++done + "/" + total + " " + rel);
      }
      files.clear();
      const plain: [name: string, rel: string][] = []; // no variants; an icon page has thousands, so those share one line
      for (const c of page.components) {
        const rel = folder + "/" + slug(c.name, files);
        const { png, rest } = await run<{ png: string; rest: RestExport }>(NODE, {
          id: c.id,
          rest: true,
        });
        save(rel + ".png", Buffer.from(png, "base64"));
        const head = ["# " + c.name, "", ...(c.description ? [c.description, ""] : [])];
        const props = Object.entries(rest.document.componentPropertyDefinitions ?? {}).map(
          ([key, d]) =>
            key.split("#")[0] + ": " + (d.variantOptions?.join(" / ") ?? d.type.toLowerCase())
        );
        if (props.length) head.push(...props.map((p) => "- " + p), "");
        save(
          rel + ".md",
          [...head, "## Layers", "", outline(rest, local, names)].join("\n") + "\n"
        );
        if (props.length) index.push("- [" + c.name + "](" + rel + ".md) -- " + props.join("; "));
        else plain.push([c.name, rel]);
        log(++done + "/" + total + " " + rel);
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

    const out = path.resolve(target ?? path.join(homedir(), "Downloads", name + ".zip"));
    // bsdtar writes zip; on Windows name it in full, Git Bash puts GNU tar first.
    const tar =
      process.platform === "win32"
        ? path.join(process.env.SystemRoot ?? "C:/Windows", "System32/tar.exe")
        : "tar";
    const zip = spawnSync(tar, ["-a", "-cf", out, "-C", work, name], {
      encoding: "utf8",
      windowsHide: true,
    });
    if (zip.status !== 0) throw new Error("zip failed: " + zip.stderr);
    return out;
  } finally {
    rmSync(work, { recursive: true, force: true });
    server?.kill();
  }
}
