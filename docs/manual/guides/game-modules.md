# Game Modules

Optional engine modules a game can build on: small helpers, render pieces and
sprite materials that are not tied to any one game. They came from the
research game (an isometric HD-2D game on SHAG) and are moved here in waves so
other games can share them. Paths below are under `src/engine/` unless they
start with `src/`.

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
| `src/engine/core/CvarConfig.ts` | Config files in the console's `name value` format. `CvarConfig.defaults(text)` makes each line its cvar's default (only unsaved cvars, so a game's `default.cfg` never writes saved ones); `exec(text)` runs an autoexec, cvar lines setting values and other lines as console commands. Lines for cvars not registered yet wait for `applyPending()`. `parseCvarConfig` reads the format. |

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

## The HD-2D look

Modules for an HD-2D ("diorama") look on BSP maps: pixel-art sprites lit by
the map's light grid, sprite stacks, pixel effects, live lights over baked
ones, and full-screen passes. All are off until a game makes one; the game
owns the tuning (its cvars, values and when to turn things on).

### Sprites

| Module | What it gives |
| --- | --- |
| `sprites/LitSprite.ts` | `LitSprite`: an upright, alpha-tested pixel-art quad that turns to the camera and is lit every frame from the BSP light grid (ambient plus directional, half-Lambert), with a planar shadow along the sun. `fitSpriteLight` and `usePixelSampling` are its helpers. Unlike `sprites/BillboardSprite`, it is lit per sprite from the grid and writes depth. |
| `sprites/LitSpriteBatch.ts` | Many still `LitSprite`s (trees, bushes) in a few draws. |
| `sprites/SpriteEdgePlugin.ts` | The dark one-pixel outline and a rim light for sprite materials. |
| `sprites/SpriteGlow.ts` | A soft drop shadow or coloured glow behind a sprite: its silhouette grown, blurred and filled with one colour. |
| `sprites/ModelSprite.ts` | A 3D model (skinned or not) rendered each frame from the main camera's direction into a small texture and shown as a pixel-art sprite. |
| `sprites/RigSprite.ts`, `sprites/rig/RigFigure.ts`, `animation/RigClip.ts`, `animation/RigPoseTools.ts` | Pixel figures on skeletons: `RigClip` reads a skeleton clip from a GLB as plain numbers; `RigFigure` hangs solid shapes on its joints and rasterises them into an indexed pixel buffer from any view; `RigPoseTools` edits poses (`relaxUpperBody`, `bendJoint`, `seatPose`); `RigSprite` shows a figure on a `LitSprite`. |
| `sprites/StackedSprite.ts`, `sprites/StackBatch.ts`, `sprites/VoxelGrid.ts` | Sprite stacks: solid-looking objects drawn as piles of pixel slices that turn with the camera. `VoxelGrid` sculpts and bakes the slices off line (`bakeStack`); `StackBatch` draws many still stacks of one model in one draw. |
| `sprites/ScatterSprites.ts` | Thousands of small ground sprites (grass, litter, rubble) in one draw. |
| `sprites/CritterSprites.ts`, `sprites/WalkMask.ts` | Birds, strays, rats and paper that react to a threat point; `WalkMask` is the grid of cells they may walk. |

### Effects and lights

| Module | What it gives |
| --- | --- |
| `effects/PixelParticles.ts` | Dust motes, rain or snow, and embers as glowing pixel specks, moved in the vertex shader (one draw). |
| `effects/SmokePlumes.ts` | Chimney smoke puffs that rise, drift with the wind and fade, one draw for all plumes. |
| `effects/Searchlight.ts`, `effects/LightShafts.ts` | Sweeping searchlight cones and placed sun shafts, both additive glows (no real light). |
| `effects/LowMist.ts` | Low mist layers over water or a hollow, in pixel steps. |
| `effects/Flutter.ts` | A material plugin that ripples cloth (washing, flags) along the wind. |
| `effects/GlowMarker.ts` | A glowing ring on the ground with a column of light, to mark a usable place. |
| `effects/SnowCover.ts` | A material plugin that whitens sky-facing surfaces, so settled snow needs no modelling. |
| `effects/StylizedWater.ts` | A stylised, pixel-snapped water surface with shallows, foam, shore ripples and glints, as a replacement material for chosen water meshes. |
| `effects/PixelBeams.ts`, `effects/PixelSnow.ts` | Dithered searchlight beams and falling snow drawn into an RGBA buffer, for 2D backdrops. |
| `lighting/FlickerLights.ts`, `lighting/SwitchedLights.ts` | Live point lights (through `DynamicLightCluster`) over a map's baked lamps: lamps that flicker, and lamps that switch on during play. |
| `lighting/GridLitMeshes.ts` | Lights static meshes placed at run time from the light grid, per vertex, as Quake 3 lights models. |
| `lighting/CasterShadowMap.ts`, `loader/bsp/BspCasterShadowPlugin.ts` | A sun shadow map of moving casters only, and a plugin that lays it on lightmapped BSP surfaces (`attachCasterShadows`). |
| `lighting/ReflectionVolumes.ts`, `loader/bsp/BspReflectionPlugin.ts` | Boxes whose surfaces reflect a cubemap of the static world, captured once per volume. |
| `rendering/GroundLight.ts` | Soft light shapes and columns on a board of square cells (a tactics grid). |
| `rendering/InteriorRooms.ts` | "Interior mapping": a window quad shows a room behind the glass that shifts with the view. |
| `rendering/WindowViews.ts` | Surfaces that show a captured outside (a cubemap) with parallax, for cutaway interiors. |
| `rendering/SkyBackdrop.ts` | A painted sky: a gradient with up to three pixel-art skyline rings. |

### Full-screen passes and view helpers

| Module | What it gives |
| --- | --- |
| `effects/DioramaPostProcess.ts` | One pass on the HDR scene colour: tilt-shift depth of field, mist, height haze, grade (with `GradeProfiles`), a spotlight box and a shade field, and the hand-held cone light from `lighting/PixelConeLight.ts`. It attaches to the camera and then calls `PostProcessingManager.rebuild()`, so SHAG's pipeline runs after it. |
| `effects/GradeProfiles.ts` | Named colour-grade looks (matrix, lift/gamma/gain, tint, lookup table) that blend by zones or layers (`GradeMixer`). |
| `effects/InkPostProcess.ts`, `effects/KuwaharaPostProcess.ts` | Ink outlines from depth (pixel or pencil style) and a Kuwahara filter. |
| `rendering/PixelLayer.ts` | Chosen meshes drawn at a fraction of the screen resolution and composited back as big outlined pixels, by depth. |
| `rendering/SeeThrough.ts`, `rendering/SeeThroughBlockers.ts` | A dithered cut round a target (the player) through whatever stands between it and the camera, with the cut geometry drawn back as ink lines; `SeeThroughBlockers` picks the buildings a line of sight passes through. |

## Tiled worlds, walking and cameras

For games whose world is several BSP maps side by side, characters that
walk to a clicked point, and cameras other than first person. None of these
replace SHAG's `CameraSystem`, `CollisionManager` or movement; a game uses
them beside those.

| Module | What it gives |
| --- | --- |
| `physics/TiledCollision.ts` | Collision over several maps laid side by side: one `SweepCollisionBackend` per tile, moved by its offset; a trace or move is asked of the tile its start point stands in. `GroundCollision` is the trace and step-slide interface the walkers use. |
| `movement/GroundPath.ts` | A* over ground cells probed against collision (`GroundProbe`), so a path only goes where a walk can. |
| `movement/GroundWalker.ts` | A character that walks the ground with Q3 step-slide moves: to a clicked point by a `GroundPath`, or steered at a moving point; gravity off ledges, and hops up onto low ledges. `CollisionGroundProbe` gives the path search the same collision and box. |
| `movement/SideWalk.ts` | Walking in a side view: floors as lanes, stairs walked for the character, lifts as cars between stops (`SideWalkMap`, `SideWalker`, `SideLift`). Plain numbers, no scene. |
| `movement/ArcadeCar.ts` | An arcade car on the ground plane: throttle, brake, steering and handbrake in, speed and heading out. The game moves the body through its own collision. |
| `camera/IsometricCamera.ts` | A locked isometric rig over an `ArcRotateCamera`: fixed pitch and distance, yaw at one of four corners, quarter turns with an eased spin or a hand swing that settles, a held peek, and a soft follow. `take` and `release` hand the camera over and back. |
| `camera/SideViewCamera.ts` | A side-view rig for cutaway interiors and side-scrolling arenas: looks along the depth axis, follows a point within the arena's bounds, wheel zoom and a peek. |
| `loader/bsp/EntityKeys.ts` | Reading BSP entity keys: `parseVec3`, `entityOrigin` and `entityPosition` (in Babylon axes), and `worldspawnKeys`. |

## Pixel UI pieces

DOM and canvas pieces for a pixel-art interface. Colours and sizes are CSS
variables or options with neutral grey defaults, so a game sets its own look
without touching the code. Nothing shows until a game creates one.

| Module | What it gives |
| --- | --- |
| `ui/PixelFont.ts` | A 5 by 7 capital pixel font for canvas or RGBA-buffer menus: `plotPixelText`, `pixelTextWidth`, `PIXEL_GLYPHS`. |
| `ui/FogOfWar.ts` | A coarse grid of seen and unseen cells over a map sheet; revealing is permanent, and the grid saves and loads. |
| `ui/Cutscene.ts` | A short full-screen cutscene: a small pixel canvas between letterbox bars, faded in and out, drawn by the caller each frame. |
| `ui/ParallaxBackdrop.ts` | A title-screen backdrop from PNG layers that slide with the pointer, with searchlight beams and snow (`effects/PixelBeams`, `effects/PixelSnow`). |
| `ui/CursorSet.ts` | Mouse cursors drawn in code from a palette at 1x and 2x; `install()` sets the `--ui-cursor-*` variables SHAG's UI already reads. |
| `ui/GuideCard.ts` | Tutorial cards: a bobbing pixel hand pointing at a screen point, an element or off screen, joined by a dotted line to a card with a key cap or mouse button and a short line (`GuideLayer`). Styled by `--guide-*` variables. |
| `ui/PixelSwitch.ts` | A pixel toggle switch with a word beside it, a `<button role="switch">`. Styled by `--switch-*` variables. |
| `ui/SpeechBubbles.ts` | Pixel speech bubbles that follow points in the world, drawn at art resolution and scaled up; `DEFAULT_BUBBLE` is the neutral style a game overrides (colours, font, size). |
| `ui/MapOverlay.ts` | A full-screen map screen that does not pause the game: a pixel-crisp map sheet, `FogOfWar` over it, names, marker icons, mission rings and the player drawn on top, two zoom levels (Z, wheel, drag to pan), Esc or a button to close. Themes `"dark"` and `"paper"` (a printed sheet with a cartouche and compass). `colors` (`MapOverlayColors`) and `font` set the look; unset, neutral greys and the browser's monospace. `fitMissionText` (off by default) puts a mission's text to the left of its ring where it would run past the right edge. |
| `ui/Minimap.ts` | A round minimap of the same sheet and fog, centred on the player, turning with the camera or held north up (`northUp`), with markers and a pointer to the tracked goal. `colors` (`MinimapColors`) set the look; unset, neutral greys. |

## Generated sound and music

Sound made in code with Web Audio, no recordings.

| Module | What it gives |
| --- | --- |
| `audio/RetroSfx.ts` | Lo-fi one-shot sounds (power down, burst, click, whistle, crank siren, horn) on one shared `AudioContext`; silent without an audio device. |
| `audio/RetroAmbience.ts` | A background soundscape through a lo-fi chain: wind, rain, hum, birds and spots by kind (generator, fire, water), each following the state the game sets. |
| `audio/music/` | Generated music. `Composer` writes a song from a style (`swing`, `ballad`, `jazz`, `tango`, `waltz`, `drift`, `tension`) and a seed, always the same song for the same pair; `Renderer` plays a score through instruments, a room and a medium (`clean`, `record`, `tape`, `radio`); `MusicPlayer` renders songs in workers (`MusicWorker`) and crossfades them; `MusicDirector` picks playlists by mood and rules from where the player is; `Theory`, `Instruments`, `Dsp` and `Wav` are the parts under them. |

## Day and night lighting

For maps whose baked light follows a clock. A map compiler bakes the map's
light once per light source (sky, lamps, the sun at several hours, the moon)
into a sidecar file next to the BSP (`DCYC`, version 1); these modules mix
those bakes live on the GPU. Nothing here runs unless a game creates a
`LightmapMixer`; Washoi does not.

| Module | What it gives |
| --- | --- |
| `lighting/LightmapMixer.ts` | `parseLightmapSets` reads the sidecar; `LightmapMixer` puts every baked set of a page in texture arrays (at most `MAX_ARRAY_LAYERS`, 256, layers each) and mixes up to `MIX_SLOTS` of them per surface, on plain and layered (FBSP) lightmaps alike. Glow surfaces are redrawn as standard materials with the glow added after the light (`GlowAddPlugin`), so the mix reaches them too. |
| `lighting/DayCycle.ts` | The mix for an hour: which sets, at what weight and tint, from `DEFAULT_DAY_CURVES` and the weather (`dayCycleMix`), and the sun's direction at that hour (`sunDirectionAt`). |
| `lighting/GlowSurfaceArrays.ts` | `mergeGlowSurfaces` merges the mixed glow surfaces into texture-array draws, as `mergeBspSurfaceArrays` does for plain ones. |
| `loader/bsp/TileNeighbours.ts` | The maps around the loaded one in a grid of tiles named `<stem>_<row>_<col>`, loaded ring by ring and drawn beside it, each with its lightmaps in an atlas and its surfaces merged into arrays if asked. Every neighbour mesh carries `metadata.tileNeighbour`. |

Three SHAG hooks serve these modules and change nothing on their own:
`mergeBspSurfaceArrays` takes `maxLayers` (unset, each group is one array, as
before); `glowOverlayTextures(material)` returns a glow overlay's base, glow
and lightmap images; and `BspBakedLightingPlugin` exposes its `direction` and
`layers` pages read-only.

## Command-line tools

| Module | What it gives |
| --- | --- |
| `src/cli/core/Args.ts` | `cliOption(name)` and `cliOptionOr(name, fallback)` read `--name value` from the command line. |
| `src/cli/blockmap/` | `blockmap`: box maps (JSON or `.map`) compiled to a lit BSP, with day and night bakes for `LightmapMixer`. See [Block map compiler](../tools/blockmap.md). |
| `src/cli/pixel/` | `pixelgen`: palettes, characters, tiles, props and 3D models baked to pixel sprite sheets. See [Pixel generator](../tools/pixelgen.md). |
| `src/cli/paint/Watercolor.ts` | Procedural watercolour textures: noise fields (`valueNoise`, `fbm`, `warp`, `voronoi`) and a `Painting` that lays washes with wet edges, granulation and blooms, for texture generators. |
