/** Non-blocking static preflight checks for `run_script` bodies. Never rejects a script. */

export interface ScriptLintWarning {
  line: number;
  rule:
    | "unload-page-children"
    | "sync-get-node-by-id"
    | "delete-host-property"
    | "remove-without-allow"
    | "page-without-switch";
  message: string;
}

/** Strips comments and string/template literals so regexes never fire inside text or comments. */
function stripCommentsAndStrings(code: string): string {
  let out = "";
  let i = 0;
  const n = code.length;
  const blank = (ch: string) => (ch === "\n" ? "\n" : " ");
  while (i < n) {
    const ch = code[i];
    const next = code[i + 1];
    if (ch === "/" && next === "/") {
      while (i < n && code[i] !== "\n") out += blank(code[i++]);
      continue;
    }
    if (ch === "/" && next === "*") {
      out += "  ";
      i += 2;
      while (i < n && !(code[i] === "*" && code[i + 1] === "/")) {
        out += blank(code[i++]);
      }
      if (i < n) {
        out += "  ";
        i += 2;
      }
      continue;
    }
    if (ch === "'" || ch === '"' || ch === "`") {
      const quote = ch;
      out += " ";
      i++;
      while (i < n) {
        if (code[i] === "\\") {
          out += "  ";
          i += 2;
          continue;
        }
        if (code[i] === quote) {
          out += " ";
          i++;
          break;
        }
        out += blank(code[i++]);
      }
      continue;
    }
    out += ch;
    i++;
  }
  return out;
}

export function lintRunScript(
  code: string,
  options: { allowRemove?: boolean } = {}
): ScriptLintWarning[] {
  const clean = stripCommentsAndStrings(code);
  const warnings: ScriptLintWarning[] = [];
  const lineOf = (index: number): number => {
    let line = 1;
    for (let i = 0; i < index; i++) if (clean[i] === "\n") line++;
    return line;
  };
  const push = (index: number, rule: ScriptLintWarning["rule"], message: string) => {
    warnings.push({ line: lineOf(index), rule, message: `line ${lineOf(index)}: ${message}` });
  };

  const hasLoadAsync = /\bloadAsync\s*\(/.test(clean);
  const hasLoadAllPagesAsync = /\bloadAllPagesAsync\s*\(/.test(clean);

  for (const match of clean.matchAll(/\bfigma\.getNodeById\s*\(/g)) {
    push(
      match.index ?? 0,
      "sync-get-node-by-id",
      "figma.getNodeById throws under documentAccess: dynamic-page; use await figma.getNodeByIdAsync(id) instead"
    );
  }

  for (const match of clean.matchAll(
    /\bdelete\s+[A-Za-z_$][\w$]*(?:\??\.\s*[A-Za-z_$][\w$]*|\s*\[[^\]]*\])+/g
  )) {
    push(
      match.index ?? 0,
      "delete-host-property",
      `avoid '${match[0].trim()}' -- Figma host arrays (e.g. GridTrackSize) have non-configurable properties and throw "could not delete property"; assign properties instead`
    );
  }

  if (!hasLoadAsync && !hasLoadAllPagesAsync) {
    // Variables assigned from createPage() are freshly loaded in memory; currentPage is always loaded.
    const freshPages = new Set<string>(["currentPage"]);
    for (const m of clean.matchAll(
      /\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*[^;\n]*\bcreatePage\s*\(/g
    )) {
      freshPages.add(m[1]);
    }
    for (const match of clean.matchAll(/\b([A-Za-z_$][\w$]*)\.children\b/g)) {
      const obj = match[1];
      if (freshPages.has(obj)) continue;
      if (!/page/i.test(obj)) continue;
      push(
        match.index ?? 0,
        "unload-page-children",
        `reading '${match[0].trim()}' without loadAsync() in this script can throw on non-current pages under dynamic-page; await ${obj}.loadAsync() first`
      );
    }
  }

  if (options.allowRemove !== true) {
    for (const match of clean.matchAll(/\.remove\s*(?:\?\.)?\s*\(/g)) {
      push(
        match.index ?? 0,
        "remove-without-allow",
        "code calls .remove(); pass allowRemove: true to confirm deletions"
      );
    }
  }

  for (const match of clean.matchAll(/figma\.createPage\s*\(/g)) {
    const window = clean.slice((match.index ?? 0) + match[0].length, (match.index ?? 0) + 600);
    if (!/\bsetCurrentPageAsync\s*\(/.test(window) && !/\bopenPage\b/.test(clean)) {
      push(
        match.index ?? 0,
        "page-without-switch",
        "figma.createPage() leaves subsequent creations on the previous current page unless you await page.setCurrentPageAsync(newPage) or pass run_script `page`"
      );
    }
  }

  return warnings;
}
