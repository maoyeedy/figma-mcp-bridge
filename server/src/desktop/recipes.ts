import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { call } from "./client.js";

/**
 * Bundled run_script recipes (`skills/figma-bridge/recipes/*.js`).
 * The command reads a recipe locally and sends its text as `code` over /rpc, so neither the
 * caller nor the MCP server needs the skill directory inside its working directory.
 */

export interface RecipeInfo {
  name: string;
  summary: string;
}

export interface RecipeOptions {
  args?: Record<string, unknown>;
  page?: string;
  transaction?: boolean;
  allowRemove?: boolean;
}

/** Injected in tests; defaults to the bridge leader client. */
export type RpcCaller = typeof call;

const RECIPE_NAME = /^[a-z0-9][a-z0-9-]*$/;
const SKILL_MARKER = "skills/figma-bridge/recipes";

export function recipesDir(): string {
  const candidates = [
    path.resolve(import.meta.dirname, "../skills/figma-bridge/recipes"),
    path.resolve(import.meta.dirname, "../../../skills/figma-bridge/recipes"),
    path.resolve(process.cwd(), SKILL_MARKER),
  ];
  const found = candidates.find((dir) => existsSync(dir));
  if (!found) {
    throw new Error(
      `bundled recipes not found (looked in ${candidates.join(", ")}); reinstall figma-mcp-bridge`
    );
  }
  return found;
}

function summarize(code: string): string {
  for (const line of code.split("\n")) {
    const trimmed = line.trim().replace(/^\/\/\s?/, "");
    if (line.trim().startsWith("//") && trimmed && !trimmed.startsWith("/*")) return trimmed;
  }
  return "";
}

export function listRecipes(dir = recipesDir()): RecipeInfo[] {
  return readdirSync(dir)
    .filter((file) => file.endsWith(".js"))
    .sort()
    .map((file) => {
      const name = file.slice(0, -3);
      return { name, summary: summarize(readFileSync(path.join(dir, file), "utf8")) };
    });
}

export async function runRecipe(
  name: string,
  options: RecipeOptions = {},
  rpc: RpcCaller = call,
  dir?: string
): Promise<unknown> {
  if (!RECIPE_NAME.test(name)) {
    throw new Error(`invalid recipe name "${name}"; run: figma-mcp-bridge recipe list`);
  }
  const base = dir ?? recipesDir();
  const file = path.join(base, `${name}.js`);
  if (!existsSync(file)) {
    throw new Error(`unknown recipe "${name}"; run: figma-mcp-bridge recipe list`);
  }
  const params: Record<string, unknown> = {
    code: readFileSync(file, "utf8"),
    args: options.args ?? {},
  };
  if (options.page !== undefined) params.page = options.page;
  if (options.transaction !== undefined) params.transaction = options.transaction;
  if (options.allowRemove !== undefined) params.allowRemove = options.allowRemove;
  const data = await rpc({ tool: "run_script", params }, 190_000);
  return (data as { result?: unknown } | null)?.result ?? data;
}

const USAGE = `usage: figma-mcp-bridge recipe list
       figma-mcp-bridge recipe <name> [--args '<json>'] [--page <id|name>] [--transaction] [--allow-remove]

Runs a bundled run_script recipe through the running bridge server.`;

export function parseRecipeArgs(argv: string[]): {
  name: string;
  list: boolean;
  options: RecipeOptions;
} {
  const rest = [...argv];
  const flag = (name: string): string | undefined => {
    const i = rest.indexOf(name);
    if (i < 0) return undefined;
    const value = rest[i + 1];
    rest.splice(i, 2);
    if (value === undefined) throw new Error(`${name} needs a value\n\n${USAGE}`);
    return value;
  };
  const argsJson = flag("--args");
  const page = flag("--page");
  const transaction = rest.includes("--transaction");
  const allowRemove = rest.includes("--allow-remove");
  for (const f of ["--transaction", "--allow-remove"]) {
    const i = rest.indexOf(f);
    if (i >= 0) rest.splice(i, 1);
  }
  if (rest.length !== 1) throw new Error(USAGE);
  const [name] = rest;
  if (name === "list") return { name: "list", list: true, options: {} };
  let args: Record<string, unknown> | undefined;
  if (argsJson !== undefined) {
    try {
      args = JSON.parse(argsJson) as Record<string, unknown>;
    } catch {
      throw new Error(`--args must be valid JSON\n\n${USAGE}`);
    }
    if (!args || typeof args !== "object" || Array.isArray(args)) {
      throw new Error(`--args must be a JSON object\n\n${USAGE}`);
    }
  }
  return {
    name,
    list: false,
    options: {
      ...(args && { args }),
      ...(page !== undefined && { page }),
      ...(transaction && { transaction }),
      ...(allowRemove && { allowRemove }),
    },
  };
}
