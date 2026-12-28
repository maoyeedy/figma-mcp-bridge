# skills/ development (never put CLAUDE.md inside skills/<name>/; skill folders ship to users)

- `SKILL.md` and `recipes/*.js` are bundled into `dist/skills/` by `server/scripts/bundle-plugin.ts`. Keep `SKILL.md` and `recipes/README.md` in sync when adding recipes or changing tool behavior; never add recipe or tool tables to `README.md`.
- Recipes are plain async function bodies with `figma` and `args` in scope (no `import`/`export`). Return JSON-serializable values without `Symbol`, and do not call `.remove(` unless run with `allowRemove: true`.
- `server/src/recipes.test.ts` runs every recipe offline against fake `figma` trees and checks the `.remove(` guard; update it for every recipe change.
