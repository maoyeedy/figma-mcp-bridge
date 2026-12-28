import { describe, expect, test } from "bun:test";
import { canonicalFigmaUrl, figmaTabIdentity, sameFigmaDocument } from "./url.ts";

describe("Figma URL canonicalization and identity", () => {
  test("canonicalFigmaUrl strips t, viewport, node-id, p and view but keeps file path and meaningful params", () => {
    const a =
      "https://www.figma.com/design/AbCdEf123456/Untitled?t=XYZ&node-id=1-2&viewport=10%2C20%2C1&p=f&view=variables&localFileKey=LOCAL_1";
    expect(canonicalFigmaUrl(a)).toBe(
      "https://www.figma.com/design/AbCdEf123456/Untitled?localFileKey=LOCAL_1"
    );
  });

  test("sameFigmaDocument treats t/viewport/node-id rotation as the same document", () => {
    const u1 =
      "https://www.figma.com/design/AbCdEf123456/Untitled?t=T1&viewport=464%2C438%2C1&node-id=0-1";
    const u2 =
      "https://www.figma.com/design/AbCdEf123456/Untitled?t=T2&viewport=900%2C500%2C1.4&node-id=3-12&p=f";
    expect(sameFigmaDocument(u1, u2)).toBe(true);
    expect(sameFigmaDocument(u1, "https://www.figma.com/design/DifferentKey999/Untitled")).toBe(
      false
    );
  });

  test("draft with localFileKey does not falsely match another draft or mismatched key", () => {
    const draft = "https://www.figma.com/design/AbCdEf123456/Untitled?localFileKey=LOCAL_a";
    const draft2 = "https://www.figma.com/design/AbCdEf123456/Untitled?localFileKey=LOCAL_b";
    expect(sameFigmaDocument(draft, draft2)).toBe(false);
    expect(sameFigmaDocument(draft, draft)).toBe(true);
    expect(figmaTabIdentity(draft)).toBe("key:AbCdEf123456");
  });
});
