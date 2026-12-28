import { sendKey, treeSnapshot } from "./dom.ts";
import type { CdpSession } from "./types.ts";

export interface MenuRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface MenuItemMatch {
  found: boolean;
  selector?: string | null;
  rect?: MenuRect | null;
  isSubmenu: boolean;
  matchedLabel: string;
  candidates: string[];
  inMenu?: boolean;
  /** True for native <button> menubar triggers (role=null, outside role=menu), which open on click. */
  nativeButton?: boolean;
}

export interface MenuRunStep {
  label: string;
  matched: string;
  action: "click" | "hover" | "dry-run";
}

export function stripIconPrefix(label: string): string {
  return String(label ?? "")
    .split("\n")[0]
    .replace(/^[^\p{L}\p{N}]+/u, "")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Self-contained page script that finds visible menu / menubar items matching `label`
 * after stripping leading icon glyphs. Prefers items inside role="menu" when multiple
 * visible menus exist, and falls back to a unique prefix match on startsWith.
 */
const FIND_MENU_ITEM_BODY = String.raw`
    var targetLabel = cfg.target;
    function stripIcons(s) {
      return String(s || "").split("\n")[0].replace(/^[^\p{L}\p{N}]+/u, "").replace(/\s+/g, " ").trim().slice(0, 80);
    }
    function cleanLabel(el) {
      return stripIcons(el.innerText || el.textContent || "") || stripIcons(el.getAttribute("aria-label") || "");
    }
    function cleanId(id) {
      return typeof id === "string" && /^[A-Za-z][A-Za-z0-9_-]*$/.test(id);
    }
    function uniqSel(el) {
      if (el.id && cleanId(el.id)) {
        var byId = "#" + el.id;
        try { if (document.querySelectorAll(byId).length === 1) return byId; } catch (e) {}
      }
      var parts = [];
      var cur = el;
      while (cur && cur.nodeType === 1 && parts.length < 8) {
        if (cur.id && cleanId(cur.id)) { parts.unshift("#" + cur.id); break; }
        var tag = cur.tagName.toLowerCase();
        var cls = [];
        if (cur.classList) {
          for (var i = 0; i < cur.classList.length && cls.length < 2; i++) {
            var c = cur.classList[i];
            if (/^[A-Za-z_-][A-Za-z0-9_-]*$/.test(c)) cls.push(c);
          }
        }
        var piece = tag + (cls.length ? "." + cls.join(".") : "");
        var parent = cur.parentElement;
        if (parent) {
          var same = [];
          for (var j = 0; j < parent.children.length; j++) if (parent.children[j].tagName === cur.tagName) same.push(parent.children[j]);
          if (same.length > 1) piece += ":nth-of-type(" + (same.indexOf(cur) + 1) + ")";
        }
        parts.unshift(piece);
        try { if (document.querySelectorAll(parts.join(" > ")).length === 1) return parts.join(" > "); } catch (e) {}
        cur = parent;
      }
      return parts.join(" > ");
    }
    function vis(el) {
      var r = el.getBoundingClientRect();
      var st = window.getComputedStyle ? window.getComputedStyle(el) : el.style || {};
      return r.width > 0 && r.height > 0 && st.visibility !== "hidden" && st.display !== "none";
    }
    var sel = '[role="menuitem"],[role="menuitemradio"],[role="menuitemcheckbox"],[role="button"],button,a,[aria-haspopup="menu"]';
    var nodes = Array.prototype.slice.call(document.querySelectorAll(sel)).filter(function (el) {
      return vis(el) && !(el.disabled === true || el.getAttribute("aria-disabled") === "true");
    });
    var labels = nodes.map(function (el) { return cleanLabel(el); });
    var exact = nodes.filter(function (el, i) { return labels[i].toLowerCase() === targetLabel; });
    var pool = exact.length ? exact : nodes.filter(function (el, i) { return labels[i].toLowerCase().indexOf(targetLabel) === 0 && targetLabel.length > 0; });
    if (!exact.length && pool.length !== 1) pool = exact;
    var inMenuPool = pool.filter(function (el) { return !!el.closest('[role="menu"]'); });
    var chosenList = inMenuPool.length ? inMenuPool : pool;
    if (chosenList.length !== 1) {
      return { found: false, isSubmenu: false, matchedLabel: "", candidates: labels.filter(Boolean).slice(0, 30) };
    }
    var el = chosenList[0];
    var r = el.getBoundingClientRect();
    var hp = el.getAttribute("aria-haspopup");
    return {
      found: true,
      selector: uniqSel(el),
      rect: { x: Math.round(r.x * 10) / 10, y: Math.round(r.y * 10) / 10, w: Math.round(r.width * 10) / 10, h: Math.round(r.height * 10) / 10 },
      isSubmenu: hp === "menu" || hp === "true",
      matchedLabel: cleanLabel(el),
      candidates: labels.filter(Boolean).slice(0, 30),
      inMenu: !!el.closest('[role="menu"]'),
      nativeButton: el.tagName === "BUTTON" && !el.getAttribute("role") && !el.closest('[role="menu"]')
    };
`;

export function buildFindMenuItemScript(label: string): string {
  return `(function(cfg){\n${FIND_MENU_ITEM_BODY}\n})(${JSON.stringify({ target: label.toLowerCase() })})`;
}

export async function findMenuItemInPage(
  session: CdpSession,
  label: string
): Promise<MenuItemMatch> {
  const res = (await session.evaluate(buildFindMenuItemScript(label))) as MenuItemMatch | null;
  return res ?? { found: false, isSubmenu: false, matchedLabel: "", candidates: [] };
}

export async function runMenuPath(opts: {
  tabSession: CdpSession;
  path: string[];
  allTargets?: Array<{ name: string; session: CdpSession }>;
  dryRun?: boolean;
  sleep?: (ms: number) => Promise<void>;
  onFailureSnapshot?: (reason: string) => Promise<void>;
}): Promise<{ ok: boolean; steps: MenuRunStep[] }> {
  const session = opts.tabSession;
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const steps: MenuRunStep[] = [];

  for (let i = 0; i < opts.path.length; i++) {
    const label = opts.path[i];
    const match = await findMenuItemInPage(session, label);
    if (!match.found || !match.rect) {
      const reason =
        `Menu step "${label}" (${i + 1}/${opts.path.length}) not found. ` +
        `Visible candidates: ${match.candidates.slice(0, 15).join(" | ")}`;
      let visibleContext = "";
      try {
        const snap = await treeSnapshot(session, {
          selector:
            '[role="menu"],[role="menuitem"],[role="menuitemradio"],[role="menubar"] [role="menuitem"],button',
          depth: 4,
        });
        visibleContext = `\nVisible menu tree snapshot: ${JSON.stringify(
          snap
            .filter((n) => n.visible)
            .slice(0, 25)
            .map((n) => ({ depth: n.depth, role: n.role, cleanText: n.cleanText }))
        )}`;
      } catch {
        // snapshot is best-effort on the failure path
      }
      if (opts.onFailureSnapshot) await opts.onFailureSnapshot(reason);
      const err = new Error(`${reason}${visibleContext}`) as Error & { steps?: MenuRunStep[] };
      err.steps = steps;
      throw err;
    }

    const isLast = i === opts.path.length - 1;
    if (opts.dryRun) {
      steps.push({ label, matched: match.matchedLabel, action: "dry-run" });
      continue;
    }

    // Click near the left half: right-edge chevrons on menuitems swallow pointer events.
    const x = match.rect.x + Math.min(match.rect.w / 2, 40);
    const y = match.rect.y + match.rect.h / 2;
    // Top-level menubar trigger buttons (native <button> like 'Main menu') open on click, not hover.
    // Menu items inside role=menu (role=menuitem) are submenus and expand on hover.
    const isMenubarTrigger = match.nativeButton === true && i === 0 && !isLast;
    if (isMenubarTrigger) {
      await session.send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
      await sleep(60);
      await session.send("Input.dispatchMouseEvent", {
        type: "mousePressed",
        x,
        y,
        button: "left",
        buttons: 1,
        clickCount: 1,
      });
      await session.send("Input.dispatchMouseEvent", {
        type: "mouseReleased",
        x,
        y,
        button: "left",
        buttons: 0,
        clickCount: 1,
      });
      steps.push({ label, matched: match.matchedLabel, action: "click" });
      await sleep(250);
      const nextLabel = opts.path[i + 1];
      let nextMatch = await findMenuItemInPage(session, nextLabel);
      if (!nextMatch.found) {
        await session.send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
        await sleep(250);
        nextMatch = await findMenuItemInPage(session, nextLabel);
      }
      if (!nextMatch.found) {
        const reason =
          `Menubar "${label}" did not open expected item "${nextLabel}". ` +
          `Visible candidates: ${nextMatch.candidates.slice(0, 15).join(" | ")}`;
        if (opts.onFailureSnapshot) await opts.onFailureSnapshot(reason);
        throw new Error(reason);
      }
      continue;
    }
    if (!isLast || match.isSubmenu) {
      await session.send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
      steps.push({ label, matched: match.matchedLabel, action: "hover" });
      await sleep(300);
      // For intermediate steps, verify the next item is reachable; if hover alone did not
      // expand the submenu, send ArrowRight and verify again before advancing.
      // (Skip the lookahead when the hover target is itself the terminal submenu step.)
      const nextLabel = !isLast ? opts.path[i + 1] : undefined;
      if (nextLabel) {
        let nextMatch = await findMenuItemInPage(session, nextLabel);
        if (!nextMatch.found && match.isSubmenu) {
          await sendKey(session, "ArrowRight");
          await sleep(200);
          nextMatch = await findMenuItemInPage(session, nextLabel);
        }
        if (!nextMatch.found) {
          // Menubar / main menu buttons open on click; last-resort click fallback.
          await session.send("Input.dispatchMouseEvent", {
            type: "mousePressed",
            x,
            y,
            button: "left",
            buttons: 1,
            clickCount: 1,
          });
          await session.send("Input.dispatchMouseEvent", {
            type: "mouseReleased",
            x,
            y,
            button: "left",
            buttons: 0,
            clickCount: 1,
          });
          steps.push({ label, matched: match.matchedLabel, action: "click" });
          await sleep(250);
          nextMatch = await findMenuItemInPage(session, nextLabel);
        }
        if (!nextMatch.found) {
          const reason =
            `Submenu "${label}" did not reveal expected next item "${nextLabel}". ` +
            `Visible candidates: ${nextMatch.candidates.slice(0, 15).join(" | ")}`;
          if (opts.onFailureSnapshot) await opts.onFailureSnapshot(reason);
          let visibleContext = "";
          try {
            const snap = await treeSnapshot(session, {
              selector: '[role="menu"],[role="menuitem"],[role="menuitemradio"]',
              depth: 4,
            });
            visibleContext = `\nVisible menu tree snapshot: ${JSON.stringify(
              snap
                .filter((n) => n.visible)
                .slice(0, 25)
                .map((n) => ({ depth: n.depth, role: n.role, cleanText: n.cleanText }))
            )}`;
          } catch {
            // best-effort
          }
          const err = new Error(`${reason}${visibleContext}`) as Error & { steps?: MenuRunStep[] };
          err.steps = steps;
          throw err;
        }
      }
    } else {
      await session.send("Input.dispatchMouseEvent", {
        type: "mousePressed",
        x,
        y,
        button: "left",
        buttons: 1,
        clickCount: 1,
      });
      await session.send("Input.dispatchMouseEvent", {
        type: "mouseReleased",
        x,
        y,
        button: "left",
        buttons: 0,
        clickCount: 1,
      });
      steps.push({ label, matched: match.matchedLabel, action: "click" });
    }
  }

  return { ok: true, steps };
}
