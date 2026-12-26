# Plugin relaunch automation

Restarts the figma-bridge plugin without asking the user to press anything:
closes any running instance, then launches it. Use it on `No plugin connected`
or whenever the plugin seems stuck. `open.mjs` does the same but starts Figma
first when it is closed.

```bash
just relaunch   # = node tools/relaunch-plugin/relaunch.mjs (run from the bridge repo root)
just open       # = node tools/relaunch-plugin/open.mjs
```

Usage, setup and failures: `docs/figma-desktop.md`. This file is how the scripts work; read it only
when they need a change.

## Open vs relaunch

`open.mjs` is for "Figma is not running (with the port) yet":

- CDP already answers on the port -> it just runs `relaunch.mjs`.
- No Figma.exe process -> starts `Figma (bridge).lnk` (or `Figma.exe
--remote-debugging-port=9222` when the shortcut is missing), polls
  `/json/version` for up to `--wait` seconds (default 30), then relaunches.
- Figma.exe runs without the port -> exits 1 and asks you to close it; the flag
  cannot be added to a live process and killing Figma could drop unsaved work.

It still needs a design tab open, because that is the only page the relaunch
sequence can drive (exit 3 otherwise). `setup.mjs` stays the installer: it
prepares the patched asar and the shortcut, `open.mjs` only launches.

Close: for each file the bridge leader lists, it sends a `run_script` that
defers `figma.closePlugin()` by 300 ms (immediate close would tear down the
WebSocket before the reply leaves), then waits up to 10 s for the file to drop.
There is no close API from outside Figma. This needs run_script enabled on the
leader (`FIGMA_BRIDGE_ENABLE_RUN_SCRIPT=1`); otherwise the close is skipped
with a message and the launch still runs. All connected files are closed, but
only the open design tab is relaunched.

Launch: it brings the design tab to front and presses Escape (clears a stale menu),
then clicks Main menu > Plugins > (Development >) the plugin name through CDP,
retrying the whole sequence up to 3 times, and exits 0 once the bridge leader reports a connected file on two checks 1.5 s apart
(`list_files` RPC on the bridge port; counting sockets was wrong because
follower MCP servers also hold connections to it). Options: `--port <cdp-port>` (default 9222 or `FIGMA_PORT`),
`--name "<plugin name>"` (default `Figma MCP Bridge`),
`--file <link, file key or title part>` (default: the first design tab; a link is opened through
`figma://` when no tab has it). The bridge port is 1994,
overridable with `FIGMA_BRIDGE_PORT`.

## Portability

The script itself is OS-neutral and dependency-free: Node 22+ globals (`fetch`,
`WebSocket`), CDP, and the bridge leader's `/rpc` for the connection check. It
works for any user on any OS **after the setup below**, which is per-install and
OS-specific. It does not need figma-use.

If no bridge server is running, the check degrades to "not connected": the
script still relaunches, but cannot confirm the connection and exits 1 after 30 s.

## Why this exists

Figma has no launch API and no deep link. OS-level input does not work either:
`SendKeys` and scan-code `SendInput` are ignored even with the Figma window
focused and keyboard focus sunk into `Chrome_RenderWidgetHostHWND` (tested
2026-10-24). CDP is the only working route, and Chromium browser-level
accelerators ignore CDP-dispatched keys, so the script clicks DOM elements
instead of sending `Ctrl+Alt+P`.

## Setup internals (`setup.mjs`)

Idempotent; `--check` writes nothing, `--port` and `--figma` override the port and the executable. It
finds both layouts: scoop (resources beside `Figma.exe`) and Squirrel, i.e. winget or the official
setup (`%LOCALAPPDATA%\Figma\app-<version>`, newest folder; `figma-use patch` only knows
`%LOCALAPPDATA%\Figma`).

1. **Patched app.** Figma strips `--remote-debugging-port` from argv, so in `app.asar`
   `removeSwitch("remote-debugging-port")` becomes `removeSwitch("remote-debugXing-port")` (same
   length; `app.asar.bak` stays beside it). On macOS use `figma-use patch` and re-sign the bundle.
2. **Launch flag.** It goes on a separate `Figma (bridge).lnk`; the everyday shortcut stays clean. A
   scoop update replaces the version folder and the everyday shortcut: unhold, update, re-run, re-hold.

## Caveats

- Quick Actions is not used: an unmatched query there is sent to Figma's AI agent.
- A web page cannot reach the debug port: the endpoint rejects foreign `Host` headers (DNS rebinding)
  and WebSocket origins. Local processes can.
