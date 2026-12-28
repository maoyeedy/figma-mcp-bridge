import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { openFigma } from "./open.js";

/** Tools that act on the Figma app itself, so they work while no plugin is connected. */
export function registerDesktopTools(server: McpServer): void {
  if (process.platform !== "win32") return;
  server.tool(
    "open_figma",
    "Start Figma desktop if it is closed, run the bridge plugin in a design file or FigJam board and wait until it is connected. Call this on 'No plugin connected' or a stuck plugin instead of asking the user. Does nothing when the plugin is already connected, unless restart is true or the installed plugin changed. Brings the Figma window to the front and can take 30 seconds.",
    {
      file: z
        .string()
        .optional()
        .describe(
          "figma.com design or board link (opened when needed), file key or part of the title. Default: the visible design or board tab."
        ),
      restart: z.boolean().optional().describe("Restart a connected but stuck plugin"),
      plugin: z
        .string()
        .optional()
        .describe(
          "Menu name of another installed plugin to start instead. This closes the bridge plugin in every file, so call open_figma again to come back."
        ),
    },
    async (options) => {
      const lines: string[] = [];
      try {
        const { summary } = await openFigma(options, (line) => lines.push(line));
        lines.push(summary);
        return { content: [{ type: "text", text: lines.join("\n") }] };
      } catch (error) {
        lines.push(error instanceof Error ? error.message : String(error));
        return { isError: true, content: [{ type: "text", text: lines.join("\n") }] };
      }
    }
  );
}
