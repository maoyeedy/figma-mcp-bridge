import { parseArgs } from "node:util";
import { call, parseCall } from "./client.js";
import { exportLibrary } from "./exportLibrary.js";
import { openFigma } from "./open.js";
import { listRecipes, parseRecipeArgs, runRecipe } from "./recipes.js";
import { setup } from "./setup.js";
import { buildStatusReport, defaultStatusDeps, formatStatus } from "./status.js";

const USAGE = `usage: figma-mcp-bridge [command]

  (none)                            run the MCP server on stdio
  status [--json]                   read-only health check of Figma, plugin and bridge server
                                    (exit 0 ready, 2 needs setup/open, 1 error)
  setup [--apply]                   check what Figma desktop needs for the bridge; --apply does it
  open [file] [--restart]           start Figma and the bridge plugin; no-op when connected
       [--plugin <name>]            start another plugin instead
       [--new design|board]         create a new Design file or FigJam board and run the plugin in it
       [--adapt-for-screen-reader]  turn on Mirror DOM on that tab (session-only, not saved)
  export [file] [out.zip]           export a design file for offline reading (default: ~/Downloads)
         [--page <name>]            only the pages whose name contains this
  call <tool> [json] [-n ids] [-f fileKey] [--strict]
                                    call one bridge tool on the running server (--strict rejects unknown params)
  recipe list                       list bundled run_script recipes
  recipe <name> [--args '<json>'] [--page <id|name>] [--transaction] [--allow-remove]
                                    run a bundled run_script recipe

file is a figma.com link (design, file or board), a file key or part of the title.`;

/** Progress goes to stderr, so stdout holds only the result. */
const progress = (line: string): void => console.error(line);

async function run(command: string, args: string[]): Promise<number> {
  switch (command) {
    case "status": {
      const { values } = parseArgs({ args, options: { json: { type: "boolean" } } });
      const json = values.json ?? false;
      try {
        const report = await buildStatusReport(defaultStatusDeps());
        console.log(formatStatus(report, json));
        return report.exitCode;
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (json) console.log(JSON.stringify({ ok: false, exitCode: 1, error: message }, null, 2));
        else console.error("error: " + message);
        return 1;
      }
    }
    case "setup": {
      const { values } = parseArgs({ args, options: { apply: { type: "boolean" } } });
      return setup(values.apply ?? false, console.log);
    }
    case "open": {
      const { values, positionals } = parseArgs({
        args,
        allowPositionals: true,
        options: {
          restart: { type: "boolean" },
          plugin: { type: "string" },
          new: { type: "string" },
          "adapt-for-screen-reader": { type: "boolean" },
        },
      });
      if (positionals.length > 1) throw new Error(`open takes one file\n\n${USAGE}`);
      if (values.new !== undefined && values.new !== "design" && values.new !== "board") {
        throw new Error(`--new must be "design" or "board"\n\n${USAGE}`);
      }
      if (values.new && positionals[0]) {
        throw new Error(`open takes either a file or --new, not both\n\n${USAGE}`);
      }
      const created = await openFigma(
        {
          file: positionals[0],
          restart: values.restart,
          plugin: values.plugin,
          create: values.new,
          adaptForScreenReader: values["adapt-for-screen-reader"] ? true : undefined,
        },
        progress
      );
      console.log(created.summary);
      if (created.url && values.new) console.log("url: " + created.url);
      return 0;
    }
    case "export": {
      const { values, positionals } = parseArgs({
        args,
        allowPositionals: true,
        options: { page: { type: "string" } },
      });
      if (positionals.length > 2) throw new Error(`export takes a file and an output\n\n${USAGE}`);
      console.log(
        "wrote " +
          (await exportLibrary(
            { file: positionals[0], target: positionals[1], ...values },
            progress
          ))
      );
      return 0;
    }
    case "call":
      console.log(JSON.stringify(await call(parseCall(args)), null, 1));
      return 0;
    case "recipe": {
      const { name, list, options } = parseRecipeArgs(args);
      if (list) {
        console.log(JSON.stringify(listRecipes(), null, 1));
        return 0;
      }
      console.log(JSON.stringify(await runRecipe(name, options), null, 1));
      return 0;
    }
    case "help":
    case "--help":
    case "-h":
      console.log(USAGE);
      return 0;
    default:
      throw new Error(`unknown command "${command}"\n\n${USAGE}`);
  }
}

export async function runCli([command, ...args]: string[]): Promise<never> {
  try {
    process.exit(await run(command, args));
  } catch (error) {
    console.error("error: " + (error instanceof Error ? error.message : String(error)));
    process.exit(1);
  }
}
