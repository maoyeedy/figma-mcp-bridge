import path from "node:path";

/** Inline base64 budget for get_screenshot; more than this floods an agent's context. */
const INLINE_MAX = Number(process.env.FIGMA_BRIDGE_INLINE_SCREENSHOT_MAX) || 40_000;

type WriteFile = (
  base64: string,
  outputPath: string,
  workspaceRoot: string,
  overwrite: boolean
) => Promise<number>;

/**
 * Moves a get_screenshot result over the inline budget into files under `.shots/` in the server
 * working directory, with `savedPath` and `bytesWritten` in place of each image. Returns the data as
 * it came when that folder cannot be written.
 */
export async function spillLargeScreenshots(
  data: unknown,
  format: string | undefined,
  writeFile: WriteFile
): Promise<unknown> {
  const exports = (data as { exports?: Record<string, unknown>[] } | undefined)?.exports;
  if (!Array.isArray(exports)) return data;
  const size = (item: Record<string, unknown>): number =>
    typeof item.base64 === "string" ? item.base64.length : 0;
  const total = exports.reduce((sum, item) => sum + size(item), 0);
  if (total <= INLINE_MAX) return data;

  // The time keeps a second picture of the same node from replacing the first.
  const time = Date.now().toString(36);
  try {
    const saved = [];
    for (const { base64, ...rest } of exports) {
      if (typeof base64 !== "string") {
        saved.push(rest);
        continue;
      }
      const id = String(rest.nodeId ?? "node").replace(/[^0-9A-Za-z]+/g, "-");
      const file = `${id}-${time}.${(format ?? "PNG").toLowerCase()}`;
      const savedPath = path.resolve(process.cwd(), ".shots", file);
      const bytesWritten = await writeFile(base64, savedPath, process.cwd(), true);
      saved.push({ ...rest, savedPath, bytesWritten });
    }
    const note = `${total} base64 characters exceed the inline limit of ${INLINE_MAX}, so the images are in files. Read savedPath, or pass a smaller scale.`;
    return { ...(data as object), exports: saved, note };
  } catch (error) {
    console.error("Could not save screenshots, returning them inline:", error);
    return data;
  }
}
