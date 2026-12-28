import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { openFigma } from "./open.js";

/** Tools that act on the Figma app itself, so they work while no plugin is connected. */
export function registerDesktopTools(server: McpServer): void {
  if (process.platform !== "win32") return;
  server.tool(
    "open_figma",
    "Start Figma desktop if it is closed, or create a brand-new Design file or FigJam board with `create`, then run the bridge plugin and wait until it is connected. Call this on 'No plugin connected' or a stuck plugin instead of asking the user. Returns the connected file name and bridge fileKey (for a newly created unsaved draft fileKey starts with 'unsaved-' until saved in Figma; pass that exact key to later tools) plus the figma.com URL. Does nothing when the plugin is already connected, unless create, restart, adaptForScreenReader or a changed plugin applies. Takes 15-40 seconds.",
    {
      file: z
        .string()
        .optional()
        .describe(
          "figma.com design or board link (opened when needed), file key or part of the title. Default: the visible design or board tab. Mutually exclusive with create."
        ),
      create: z
        .enum(["design", "board"])
        .optional()
        .describe(
          "Create a brand-new file first: 'design' (Figma Design) or 'board' (FigJam board), then run the bridge plugin in it. Mutually exclusive with file."
        ),
      restart: z.boolean().optional().describe("Restart a connected but stuck plugin"),
      plugin: z
        .string()
        .optional()
        .describe(
          "Menu name of another installed plugin to start instead. This closes the bridge plugin in every file, so call open_figma again to come back."
        ),
      adaptForScreenReader: z
        .boolean()
        .optional()
        .describe(
          "Turn Figma's canvas Mirror DOM ('Adapt content for screen readers') on (true) or off (false) in memory only on the target tab, so canvas layers show up in desktop accessibility trees. Session-only (never saved to account or localStorage, resets on reload). Works even when the plugin is already connected."
        ),
    },
    async (options) => {
      const lines: string[] = [];
      try {
        const { summary, file, url } = await openFigma(options, (line) => lines.push(line));
        lines.push(summary);
        if (file) {
          lines.push(
            `fileKey: ${file.fileKey} (pass as fileKey when multiple files are connected; editor: ${url?.includes("/board/") ? "figjam" : "design"})`
          );
        }
        if (url) lines.push(`url: ${url}`);
        return { content: [{ type: "text", text: lines.join("\n") }] };
      } catch (error) {
        lines.push(error instanceof Error ? error.message : String(error));
        return { isError: true, content: [{ type: "text", text: lines.join("\n") }] };
      }
    }
  );
}
