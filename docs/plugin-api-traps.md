# Instance and slot-content traps

Verified on Figma desktop 126.13.5 with `@figma/plugin-typings` 1.140. The behaviors are
Figma's, not the bridge's, but rediscovering them costs bulk-edit passes hours. Two node
classes behave differently, and mixing them up is where edits get lost:

- **Slot content** (children appended into a SLOT) is owned by the frame: geometry edits,
  `resize`, reparenting and `remove()` all work. The node ids carry the instance prefix
  (`I<instance>;<slotId>;<ownId>`), which makes them easy to mistake for sublayers.
- **Instance sublayers** (children of an INSTANCE proper) are not editable geometry:
  `resize()` is silently ignored (no error, no effect), `x`/`y` and `layoutPositioning`
  throw "cannot be overridden in an instance", and `componentPropertyReferences` is
  settable on component (variant) sublayers only. Only `HUG`/`FILL` sizing works there --
  size the instance root, or draw the component at the natural size its instances keep.
- `setComponentProperty` does not exist in this API. A per-instance nested swap is:
  `swapComponent(component)` on the sublayer, then re-fetch the node before further
  writes -- the pre-swap reference goes stale and edits through it are lost.
- Children appended into slot content render in flow, but an `ABSOLUTE`-pinned child of
  slot content did not render at all (exports show empty space). Pin with layout instead:
  a fixed-size column with `SPACE_BETWEEN` and a bottom row beats absolute positioning.
- A `FILL` child on an auto-layout primary axis consumes all leftover space, so
  `itemSpacing` and `SPACE_BETWEEN` read back as set but never engage. Use fixed-size
  children plus `SPACE_BETWEEN`. Related: `FILL` requires the node to already sit in an
  auto-layout parent, `HUG` is invalid on layout-NONE frames, `counterAxisAlignItems` has
  no `STRETCH` value, and `Group.resize()` scales the children with the group.
- After heavy slot edits, sublayer reads can go stale (children mirroring the parent
  instance's name and size). `get_layout_tree` and exports of the containing frame are the
  reliable reads; `exportAsync` on an INSTANCE node itself can serve a stale render after
  slot-content edits, while the frame-level export is fresh.

## Layout and grid host properties

- `GridTrackSize` properties (`type`, `value`) are non-configurable host accessors: `delete tracks[i].value` throws `"could not delete property"`. Set `tracks[i].type = "HUG"` (Figma keeps `value: 1` on HUG tracks) and assign `.value` only for `FIXED`/`FLEX`. Set `gridAutoTracks = "NONE"` before setting `gridRowCount`/`gridRowSizes`.
- Iconify SVGs default to `width="1em" height="1em"` (imported at 12 px); pass explicit width/height to `create_svg` or request Iconify with `?width=24&height=24` (the tool already requests 24 px by default).
