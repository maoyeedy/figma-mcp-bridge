import { describe, expect, test } from "bun:test";
import { CALL_USAGE, parseCall } from "./client.js";
import { newestApp, patchBuffer, patchState } from "./figma.js";
import { isNewer, registerPlugin, type FigmaSettings } from "./plugin.js";

describe("debug-port patch", () => {
  const strips = 'a;app.commandLine.removeSwitch("remote-debugging-port");b';

  test("patches every occurrence without changing the archive length", () => {
    const asar = Buffer.from(strips + strips);
    expect(patchState(asar)).toBe("unpatched");
    patchBuffer(asar);
    expect(patchState(asar)).toBe("patched");
    expect(asar.length).toBe(strips.length * 2);
    expect(asar.toString()).not.toContain('"remote-debugging-port"');
  });

  test("an archive with neither string is unknown, never patched", () => {
    expect(patchState(Buffer.from("something else"))).toBe("unknown");
  });
});

test.each([
  [["app-126.9.9", "app-126.13.5", "app-126.13.7", "packages"], "app-126.13.7"],
  [["packages"], undefined],
])("the newest app folder of %p is %p", (names, newest) => {
  expect(newestApp(names)).toBe(newest);
});

test.each([
  ["0.2.0", "0.1.0", true],
  ["0.10.0", "0.9.0", true],
  ["0.2.0", "0.2.0", false],
  ["0.2.0", "0.3.0", false],
])("plugin %s replaces an installed %s: %p", (candidate, installed, newer) => {
  expect(isNewer(candidate, installed)).toBe(newer);
});

describe("plugin import in Figma's settings", () => {
  const dir = "C:\\data\\plugin";
  const paths = [
    "C:\\data\\plugin\\manifest.json",
    "C:\\data\\plugin\\dist\\code.js",
    "C:\\data\\plugin\\dist\\index.html",
  ];

  test("imports the plugin with unused ids, then has nothing left to do", () => {
    const settings: FigmaSettings = {
      localFileExtensions: [
        { id: 4, manifestPath: "D:\\other", fileMetadata: { type: "code", manifestFileId: 3 } },
      ],
    };
    expect(registerPlugin(settings, dir)).toBe(true);
    const [other, manifest, code, ui] = settings.localFileExtensions ?? [];
    expect(other.manifestPath).toBe("D:\\other");
    expect([manifest, code, ui].map((file) => file.manifestPath)).toEqual(paths);
    expect(manifest.fileMetadata).toEqual({ type: "manifest", codeFileId: 6, uiFileIds: [7] });
    expect(code.fileMetadata).toEqual({ type: "code", manifestFileId: 5 });
    expect(ui.fileMetadata).toEqual({ type: "ui", manifestFileId: 5 });
    expect(registerPlugin(settings, dir)).toBe(false);
  });

  test("repoints an earlier import and leaves other plugins alone", () => {
    const settings: FigmaSettings = {
      localFileExtensions: [
        { id: 2, manifestPath: "D:\\x\\c.js", fileMetadata: { type: "code", manifestFileId: 9 } },
        {
          id: 1,
          manifestPath: "E:\\old\\manifest.json",
          lastKnownPluginId: "figma-mcp-bridge",
          fileMetadata: { type: "manifest", codeFileId: 6, uiFileIds: [7] },
        },
        { id: 6, manifestPath: "E:\\old\\c.js", fileMetadata: { type: "code", manifestFileId: 1 } },
        { id: 7, manifestPath: "E:\\old\\i.html", fileMetadata: { type: "ui", manifestFileId: 1 } },
      ],
    };
    expect(registerPlugin(settings, dir)).toBe(true);
    expect(settings.localFileExtensions?.map((file) => file.manifestPath)).toEqual([
      "D:\\x\\c.js",
      ...paths,
    ]);
  });
});

describe("call arguments", () => {
  test("become one request, with codePath read into code", () => {
    expect(parseCall(["list_files"])).toEqual({ tool: "list_files", params: {} });
    expect(parseCall(["get_layout_tree", '{"depth":2}', "-n", "1:2,3:4", "-f", "key"])).toEqual({
      tool: "get_layout_tree",
      params: { depth: 2 },
      nodeIds: ["1:2", "3:4"],
      fileKey: "key",
    });
    expect(
      parseCall(["run_script", '{"codePath":"a.js","args":{"x":1}}'], (file) => `// ${file}`)
    ).toEqual({ tool: "run_script", params: { code: "// a.js", args: { x: 1 } } });
  });

  test.each([[[]], [["list_files", "{"]], [["get_node", "{}", "--bad"]], [["get_node", "-n"]]])(
    "%p is rejected with the usage",
    (args) => {
      expect(() => parseCall(args)).toThrow(CALL_USAGE);
    }
  );
});
