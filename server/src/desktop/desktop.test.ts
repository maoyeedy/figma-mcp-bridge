import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { VERSION } from "../version.js";
import { CALL_USAGE, parseCall } from "./client.js";
import { newestApp, patchBuffer, patchFigma, patchState, portBlockers } from "./figma.js";
import { canonicalTabUrl, findNewPage, parseFigmaLink, shows } from "./open.js";
import {
  bundledPluginHash,
  isNewer,
  pluginOutdated,
  registerPlugin,
  saveSettings,
  type FigmaSettings,
} from "./plugin.js";

const dir = mkdtempSync(path.join(tmpdir(), "figma-desktop-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const put = (name: string, content: string): string => {
  const file = path.join(dir, name);
  writeFileSync(file, content);
  return file;
};
const get = (file: string): string => readFileSync(file, "utf8");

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

  test("the original stays beside the patched archive, also after a second run", () => {
    const asar = put("app.asar", strips);
    for (let i = 0; i < 2; i++) patchFigma({ exe: "", version: "", asar });
    expect(patchState(readFileSync(asar))).toBe("patched");
    expect(get(asar + ".bak")).toBe(strips);
  });

  test("an archive with neither string is refused and left alone", () => {
    const asar = put("other.asar", "something else");
    expect(() => patchFigma({ exe: "", version: "", asar })).toThrow("does not fit");
    expect(get(asar)).toBe("something else");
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

test.each([
  ["0.0.1", true],
  ["999.0.0", false],
])("an installed plugin %s is outdated: %p", (version, outdated) => {
  put("version.txt", version + "\n");
  expect(pluginOutdated(dir)).toBe(outdated);
});

describe("plugin content-hash stamp", () => {
  const bundledDir = mkdtempSync(path.join(tmpdir(), "figma-bundled-"));
  const installedDir = mkdtempSync(path.join(tmpdir(), "figma-installed-"));
  afterAll(() => {
    rmSync(bundledDir, { recursive: true, force: true });
    rmSync(installedDir, { recursive: true, force: true });
  });
  const writePluginFiles = (root: string, code: string) => {
    mkdirSync(path.join(root, "dist"), { recursive: true });
    writeFileSync(path.join(root, "dist", "code.js"), code);
    writeFileSync(path.join(root, "dist", "index.html"), "<html></html>");
    writeFileSync(path.join(root, "manifest.json"), "{}");
  };
  writePluginFiles(bundledDir, "rebuilt bundle");
  const hash = bundledPluginHash(bundledDir);

  test("same version + different installed content is outdated", () => {
    writePluginFiles(installedDir, "old bundle");
    writeFileSync(path.join(installedDir, "version.txt"), `${VERSION} ${hash}\n`);
    expect(pluginOutdated(installedDir, bundledDir)).toBe(false);
    writeFileSync(path.join(installedDir, "version.txt"), `${VERSION} deadbeef\n`);
    expect(pluginOutdated(installedDir, bundledDir)).toBe(true);
  });

  test("same version + matching stamp hash is not outdated", () => {
    writePluginFiles(installedDir, "rebuilt bundle");
    writeFileSync(path.join(installedDir, "version.txt"), `${VERSION} ${hash}\n`);
    expect(pluginOutdated(installedDir, bundledDir)).toBe(false);
  });

  test("same version with legacy stamp falls back to comparing installed bytes", () => {
    writePluginFiles(installedDir, "rebuilt bundle");
    writeFileSync(path.join(installedDir, "version.txt"), VERSION + "\n");
    expect(pluginOutdated(installedDir, bundledDir)).toBe(false);
    writePluginFiles(installedDir, "rebuilt bundle v2");
    expect(pluginOutdated(installedDir, bundledDir)).toBe(true);
  });

  test("a strictly newer installed version is never outdated", () => {
    writeFileSync(path.join(installedDir, "version.txt"), `999.0.0 deadbeef\n`);
    expect(pluginOutdated(installedDir, bundledDir)).toBe(false);
  });
});

test("FigJam board and design links parse, and shows() matches board tabs", () => {
  expect(parseFigmaLink("https://www.figma.com/board/AbC123/My-Board?node-id=1")).toEqual({
    key: "AbC123",
    kind: "board",
  });
  expect(parseFigmaLink("https://figma.com/design/XYZ/my-file")).toEqual({
    key: "XYZ",
    kind: "design",
  });
  expect(parseFigmaLink("part of a title")).toEqual({});
  expect(
    shows(
      { title: "Board \u2013 Figma", url: "https://www.figma.com/board/k1/My-Board" },
      { fileName: "Other", fileKey: "k1" }
    )
  ).toBe(true);
});

describe("findNewPage (create new file)", () => {
  const oldBoard = {
    type: "page",
    title: "Untitled - FigJam",
    url: "https://www.figma.com/board/OldBoard11111/Untitled?t=abc",
    webSocketDebuggerUrl: "ws://old",
  };

  test("picks only the newly appeared tab of the requested kind, never by title", () => {
    const newBoard = {
      ...oldBoard,
      url: "https://www.figma.com/board/NewBoard22222/Untitled?t=def&localFileKey=LOCAL_abc",
      webSocketDebuggerUrl: "ws://new",
    };
    const designTab = {
      ...oldBoard,
      title: "Untitled - Figma",
      url: "https://www.figma.com/design/NewDesign33333/Untitled?localFileKey=LOCAL_def",
    };
    const pages = [oldBoard, designTab, newBoard];
    expect(findNewPage(new Set([oldBoard.url]), pages, "board")?.webSocketDebuggerUrl).toBe(
      "ws://new"
    );
    expect(findNewPage(new Set([oldBoard.url]), pages, "design")?.url).toBe(designTab.url);
  });

  test("never returns an intermediate /board/new or /design/new redirect URL", () => {
    const before = new Set<string>();
    const boardNew = {
      ...oldBoard,
      url: "https://www.figma.com/board/new?t=xyz&localFileKey=LOCAL_1",
    };
    const designNew = { ...oldBoard, url: "https://www.figma.com/design/new?t=abc" };
    expect(findNewPage(before, [boardNew], "board")).toBeUndefined();
    expect(findNewPage(before, [designNew], "design")).toBeUndefined();
    const ready = { ...oldBoard, url: "https://www.figma.com/board/ReadyBoard12345/Untitled" };
    expect(findNewPage(before, [boardNew, ready], "board")?.url).toBe(ready.url);
  });

  test("ignores t/viewport/node-id query rotation so baseline tabs are never mistaken for new tabs", () => {
    expect(canonicalTabUrl(oldBoard.url)).toBe(
      "https://www.figma.com/board/OldBoard11111/Untitled"
    );
    const rotatedOld = {
      ...oldBoard,
      url: "https://www.figma.com/board/OldBoard11111/Untitled?t=rotated99&node-id=2-4&viewport=10%2C20%2C1",
    };
    const realNew = {
      ...oldBoard,
      url: "https://www.figma.com/board/BrandNew55555/Untitled?localFileKey=LOCAL_xyz",
    };
    expect(findNewPage(new Set([oldBoard.url]), [rotatedOld, realNew], "board")?.url).toBe(
      realNew.url
    );
    expect(findNewPage(new Set([oldBoard.url]), [rotatedOld], "board")).toBeUndefined();
  });
});

test("only a font helper whose parent owns the debug port is ended", () => {
  const agents = [
    { id: 21, parent: 10 },
    { id: 22, parent: 11 },
  ];
  expect(portBlockers({ owners: [10], agents })).toEqual([21]);
  expect(portBlockers({ owners: [], agents })).toEqual([]);
});

test.each([
  ["Library", "k1", true],
  ["Lib", "k1", false],
  ["Renamed", "AbC", true],
])("the tab of Library shows file %s (%s): %p", (fileName, fileKey, shown) => {
  const page = { title: "Library \u2013 Figma", url: "https://www.figma.com/design/AbC/Library" };
  expect(shows(page, { fileName, fileKey })).toBe(shown);
});

describe("plugin import in Figma's settings", () => {
  test("saving keeps the previous settings beside the new ones", () => {
    const file = put("settings.json", '{"old":1}');
    saveSettings({ localFileExtensions: [] }, file);
    expect(get(file)).toBe('{"localFileExtensions":[]}');
    expect(get(file + ".bak")).toBe('{"old":1}');
  });

  const target = "C:\\data\\plugin";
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
    expect(registerPlugin(settings, target)).toBe(true);
    const [other, manifest, code, ui] = settings.localFileExtensions ?? [];
    expect(other.manifestPath).toBe("D:\\other");
    expect([manifest, code, ui].map((file) => file.manifestPath)).toEqual(paths);
    expect(manifest.fileMetadata).toEqual({ type: "manifest", codeFileId: 6, uiFileIds: [7] });
    expect(code.fileMetadata).toEqual({ type: "code", manifestFileId: 5 });
    expect(ui.fileMetadata).toEqual({ type: "ui", manifestFileId: 5 });
    expect(registerPlugin(settings, target)).toBe(false);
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
    expect(registerPlugin(settings, target)).toBe(true);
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
