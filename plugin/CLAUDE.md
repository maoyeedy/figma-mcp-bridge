# plugin/ development

- `src/main/` runs in Figma's plugin sandbox (`documentAccess: "dynamic-page"`): use `await figma.getNodeByIdAsync(id)` and `await page.loadAsync()` before reading non-current pages, and never rely on sync `figma.getNodeById`.
- Implement handlers as one file per domain in `src/main/<domain>/`: return what changed and throw `Error` naming the tool and node. Never re-check what the Zod schema already enforces.
- Apply FigJam and Design guards from `src/main/figma/editor.ts` (`write` registry kind is already blocked in Dev Mode).
- Register handlers in `src/main/registry.ts` as `read`, `session` or `write` and add them to the matching list in `src/main/registry.test.ts`.
- Model Figma host-array immutability in test fakes: `GridTrackSize` properties are non-configurable and `delete` throws, so plain-object fakes pass tests that fail in Figma.
- API traps and instance/slot differences: `docs/plugin-api-traps.md` and `skills/figma-bridge/SKILL.md`.
