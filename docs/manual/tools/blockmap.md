# Block Map Compiler

`blockmap` compiles a map made of axis-aligned boxes into a Quake 3 `IBSP`
(or `FBSP`) file that SHAG loads like any other map: textured faces, baked
lightmaps with shadows, a light grid, solid collision brushes, water volumes,
a sky and a BSP tree. It needs no native tools, and the same input always
gives the same bytes. The code is in `src/cli/blockmap/`.

It is a prototyping compiler for box-built worlds (dioramas, tiled cities,
indoor floors), not a replacement for SHAGGED: there is no CSG and no
visibility computation. Nothing in Washoi uses it.

```bash
npm run tools:blockmap -- build src/cli/blockmap/examples/tiny.json /tmp/tiny.bsp
npm run tools:blockmap -- info src/cli/blockmap/examples/tiny.json
```

`build` writes `<name>.bsp` next to the input unless an output path is given;
`info` counts boxes, shapes, lights, textures and entities. Paths resolve
against the current folder.

## Input

The input is a JSON `BlockMap` (`MapSpec.ts`) or Q3 `.map` source whose
brushes are boxes (`MapReader.ts`, for maps drawn in NetRadiant or SHAGGED).

| Field | Meaning |
| --- | --- |
| `name`, `title` | The map name (`maps/<name>.bsp`) and its worldspawn message. |
| `boxes` | `Box` entries: `mins`, `maxs`, `textures` (`top`, `side`, `bottom`). Options: `liquid`, `solid`, `clip`, `decal`, `shadowOnly`, `textureLift` (how far the box was raised after it was laid out: its wall textures move up with it), `slope` (four corner heights), `half` (a triangle), `wire`. |
| `shapes` | Stairs and arches, expanded into boxes (`Shapes.ts`). |
| `lighting` | Sun direction and colour, sky and ground ambient, point lights; optional ambient occlusion, bounce light, smoothing and a `dayCycle` (see below). `smooth: true` on `bounce` or `macroOcclusion` blends their samples over a surface instead of one value per `cell` cube, so the cubes do not show as patches in shade. |
| `entities` | Entity key/value records, written as they are. |
| `luxelSize`, `gridSize`, `textureScale` | Lightmap texel size, light grid spacing and texture scale, in world units. |
| `sky`, `worldspawn`, `albedo` | Sky shader, extra worldspawn keys, per-texture colours for bounce light. |
| `chamfer`, `chamferStyle` | Soften box edges by cutting them or bending their normals (`Chamfer.ts`). |
| `format`, `deluxe` | `ibsp` or `fbsp` (layered lightmaps), and deluxe (light direction) pages. |

## Day and night bakes

With `lighting.dayCycle`, the compiler also bakes each light source on its own
(sky, lamps, the sun at `sunHours`, the moon) on the main bake's lightmap
pages, in the IBSP byte encoding or, with `dayCycle.even`, in even steps that
keep dim light smooth. `encodeDayCycle` writes them as a `DCYC` sidecar, which
`src/engine/lighting/LightmapMixer.ts` mixes live by the hour. See
[Game Modules](../guides/game-modules.md#day-and-night-lighting).

## Library use

| Module | What it gives |
| --- | --- |
| `BspWriter.ts` | `compileBlockMap(map)`: the BSP bytes, stats and day-cycle bakes. |
| `Lighting.ts` | `LightBaker`: ambient with occlusion, sun and point lights with ray-cast shadows, light grid samples. |
| `MapReader.ts`, `MapWriter.ts` | `.map` source in and out. |
| `MapCheck.ts` | Checks before compiling: coplanar faces that would z-fight (`coplanarFaces`, `separateCoplanar`) and boxes that touch nothing leading to the ground (`floatingGroups`). |
| `PlanImage.ts` | `drawPlan(map)`: a top-down plan image of a map. |
| `Slope.ts`, `Shapes.ts`, `Chamfer.ts`, `LeafTree.ts` | Sloped boxes, stairs and arches, edge softening, and the BSP tree. |

`Chamfer.ts` follows the idea of makebsp's edge bending but is written from
scratch; no makebsp code is used.
