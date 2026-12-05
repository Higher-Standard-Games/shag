# Pixel Generator

`pixelgen` makes pixel-art content from seeds and palettes: palette swatches,
characters, tiles with transitions, props, and 3D models baked to pixel
sprite sheets. The code is in `src/cli/pixel/`.

```bash
npm run tools:pixelgen -- palettes
npm run tools:pixelgen -- chars --seed 7 --count 4
npm run tools:pixelgen -- tiles --seed 3 --palette wintry
npm run tools:pixelgen -- props --seed 5
npm run tools:pixelgen -- bake models/hero.glb --clip Walking
```

Output goes to `--out <dir>`, or by default to `public/data/<game>/gen/` for
the game `SHAG_APP` selects (`public/data/gen/` without one), each command in
its own folder. Every image also gets a `-preview.png`, scaled up on a dark
background for looking at. Paths resolve against the engine root.

## Palettes

A palette is a set of named colour ramps (`skin`, `cloth_red`, `grass`,
`stone`, `light`, ...), each dark to light. Generators paint with ramp names
and steps, never raw colours, so another palette with the same ramp names
recolours everything. `ramp()` builds a ramp as pixel artists do: lightness in
even steps, saturation strongest in the mid tones, and the hue turning towards
blue-violet in the shadows and yellow in the lights.

`--palette` takes `village`, `wintry`, or `seed<N>` for a generated palette.

## Commands

| Command | Options | Output |
| --- | --- | --- |
| `palettes` | | Swatches of every built-in palette and three generated ones. |
| `chars` | `--seed`, `--count`, `--palette` | Character sheets rolled from genes (body, hair, clothes), villager rows and a gallery. |
| `tiles` | `--seed`, `--palette` | Material tiles and transition sets between them, with a demo field. |
| `props` | `--seed`, `--palette` | Trees, bushes, lanterns, fences, crates and more, several of each kind. |
| `bake` | see below | A 3D model rendered from every direction and frame, downsampled and snapped to a palette. |

## Baking models

`bake <model.glb>` takes a model under `public/` or a `/data/...` URL. It
starts its own Vite server and drives a page (`src/cli/pixel/bake/`) in
headless Chromium through Playwright, which must be installed. Frames are
rendered larger and box-downsampled (alpha by coverage, colour by the mean of
the covered samples), then matched to the palette and outlined. The sheet's
rows are directions and its columns frames; a JSON file beside it records the
layout and clips.

| Option | Default | Meaning |
| --- | --- | --- |
| `--clip` | first clip | Animation clip, or `none` for the bind pose (buildings) |
| `--size` | 48 | Frame size in pixels (square) |
| `--dirs` | 8 | Directions |
| `--frames` | 6 | Frames per direction |
| `--elevation` | 30 | Camera angle above the horizon, degrees |
| `--supersample` | 4 | Render this many times larger, then downsample |
| `--dither` | 0 | Ordered dither when snapping to the palette |
| `--outline` | 1 | `0` skips the outline |
| `--palette` | `village` | Palette to snap to |
| `--port` | 3124 | Port of the bake's Vite server |
| `--name` | model and clip | Output file name |
