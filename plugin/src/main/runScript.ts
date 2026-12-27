import type { OperationInput } from "./registry";
import { beginTransaction, formatScriptError, openPage } from "./runScriptSupport";

export const runScript = async ({ params }: OperationInput<"run_script">) => {
  const { code } = params;
  if (code === undefined || code.trim() === "") {
    throw new Error("code is required for run_script");
  }
  // Cheap guard against accidental deletions; not a security boundary.
  if (/\.remove\s*(?:\?\.)?\s*\(/.test(code) && params.allowRemove !== true) {
    throw new Error("run_script: code calls .remove(); pass allowRemove: true to confirm");
  }
  if (params.page !== undefined) await openPage(params.page);
  const rollBack = params.transaction === true ? beginTransaction() : undefined;
  const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
  let result: unknown;
  try {
    result = await new AsyncFunction("figma", "args", code)(figma, params.args ?? {});
  } catch (error) {
    throw new Error([formatScriptError(error), await rollBack?.()].filter(Boolean).join("\n"), {
      cause: error,
    });
  }
  let serialized: string | undefined;
  try {
    // Symbols such as figma.mixed would otherwise be dropped or turned into null silently.
    serialized = JSON.stringify(result, (_key, value: unknown) => {
      if (typeof value === "symbol") {
        throw new TypeError("symbol");
      }
      return value;
    });
  } catch {
    throw new Error("run_script: return value must be JSON-serializable");
  }
  return { result: serialized === undefined ? null : JSON.parse(serialized) };
};
