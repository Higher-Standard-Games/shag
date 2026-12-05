# Game Modules

Optional engine modules a game can build on: small helpers, render pieces and
sprite materials that are not tied to any one game. They came from the
research game (an isometric HD-2D game on SHAG) and are moved here in waves so
other games can share them.

Every module here does nothing until a game imports and calls it. None is
re-exported from an engine barrel, none registers a cvar, a command or a
material plugin when it is imported, and Washiki Washoi! uses none of them.
Import them by path.

## Core helpers

| Module | What it gives |
| --- | --- |
| `src/engine/core/Random.ts` | `seededRandom(seed)`, a small seeded generator (the same sequence for the same seed, in Node and the browser); `hash01(x)` and `placeHash01(x, y)`, stable 0..1 hashes for placing things by position. |
| `src/engine/core/Color.ts` | `Rgb` byte triples: `hexRgb`, `clampByte`, `shadeRgb`, `mixRgb`. |
| `src/engine/core/SafeStorage.ts` | `localStorage` that never throws (private windows, full quota, no `window`): `safeStorage()`, `readText`/`writeText`, `readJson`/`writeJson`, `removeKey`. Each takes an optional `KeyValueStore`, so tests pass a plain object. |
| `src/engine/core/CvarTable.ts` | `registerFloatCvars(specs, onChange)`: registers a table of unsaved float cvars (name, default, help) in one call and calls `onChange` when any changes. Names already registered are left alone. |

## UI

| Module | What it gives |
| --- | --- |
| `src/engine/ui/Dom.ts` | `el(tag, className, text)` to build an element; `guardPointer(root, onBackdrop)` keeps pointer presses and the wheel inside a panel from reaching the game canvas; `keyCloser(codes, action)` closes a panel on one of the given keys and keeps the key from the game. |

## Rendering

| Module | What it gives |
| --- | --- |
| `src/engine/rendering/WorldVertex.ts` | `WORLD_POSITION_VERTEX`, a GLSL vertex shader that passes the world position to the fragment shader, for custom `ShaderMaterial`s. |
| `src/engine/rendering/FilteredRenderList.ts` | `filterRenderList(target, keep)`: a render target draws only the meshes `keep` accepts from the camera's own frustum-culled list, without refilling its list from the whole scene each frame. |
| `src/engine/rendering/TextureSampling.ts` | `TextureSampling`: switch a scene's material textures between nearest (pixel art) and their own sampling, merged map surfaces' texture arrays included, and back. `NEAREST_TEXELS` is the sampling mode used. |
| `src/engine/sprites/SpriteMaterials.ts` | `cutoutMaterial` (alpha-tested, unlit sprite material that writes depth), `shadowMaterial` (a soft blob shadow) and `FRAME_SHEET_FRAGMENT` with the `FrameSheet` layout, for billboards drawn from a sheet of frames. |

## Command-line tools

| Module | What it gives |
| --- | --- |
| `src/cli/core/Args.ts` | `cliOption(name)` and `cliOptionOr(name, fallback)` read `--name value` from the command line. |
| `src/cli/pixel/` | `pixelgen`: palettes, characters, tiles, props and 3D models baked to pixel sprite sheets. See [Pixel generator](../tools/pixelgen.md). |
| `src/cli/paint/Watercolor.ts` | Procedural watercolour textures: noise fields (`valueNoise`, `fbm`, `warp`, `voronoi`) and a `Painting` that lays washes with wet edges, granulation and blooms, for texture generators. |
