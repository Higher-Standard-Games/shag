/**
 * Neighbour tiles: a world cut into maps on a grid, each named
 * `<stem>_<row>_<col>`, drawn side by side. The loaded map is SHAG's (with
 * collision, entities and the rest); its neighbours are drawn round it for
 * the eye only: geometry, textures and lightmaps, each moved by its offset
 * on the grid. No collision, entities, PVS or sky come with them.
 *
 * Rows run down the grid (south, -Y in Quake axes) and columns across it
 * (east, +X), each `tileSize` Quake units apart, unless `offsetOf` says
 * otherwise. A tile the PK3 index does not know is skipped; a known one has
 * its own package fetched first, as SHAG's MapLoader does for the main map.
 * Every tile's package is fetched and parsed at once; the tiles of a ring
 * load side by side, nearest ring first, each drawn as soon as it is ready.
 *
 * Options can pack each tile's lightmap pages into an atlas and merge its
 * plain surfaces into texture-array draws, as the loaded map's are
 * (`mergeBspSurfaceArrays`, at most `MAX_ARRAY_LAYERS` surfaces per array), which
 * takes a district tile from hundreds of draws to tens.
 *
 * Every neighbour mesh carries `metadata.tileNeighbour` (its map name), so
 * passes that work on the loaded map's meshes can tell them apart.
 */

import type { Material } from "@babylonjs/core/Materials/material";
import type { Scene } from "@babylonjs/core/scene";
import { MAX_ARRAY_LAYERS } from "../../lighting/LightmapMixer";
import { RenderVars } from "../../rendering/RenderVars";
import { lightmapIntensityFor } from "../map/MapLoader";
import { PK3Index } from "../pk3/PK3Index";
import { PK3Loader } from "../pk3/PK3Loader";
import { type BspFile, BspLoader } from "./BspLoader";
import { BspMeshBuilder, type BspMeshBuildResult } from "./BspMeshBuilder";
import { mergeBspSurfaceArrays } from "./BspSurfaceArrays";
import { atlasBspLightmaps, type LightmapAtlasLayout } from "./LightmapAtlas";
import { q3ToBabylonVec3 } from "./mesh/coordinates";

export interface TileName {
  stem: string;
  row: number;
  col: number;
}

/** `<stem>_<row>_<col>`, or null. */
export function parseTileName(name: string): TileName | null {
  const match = /^(.+)_(\d+)_(\d+)$/.exec(name);
  if (!match) return null;
  return { stem: match[1], row: Number(match[2]), col: Number(match[3]) };
}

export const tileName = (tile: TileName): string => `${tile.stem}_${tile.row}_${tile.col}`;

export interface TileNeighbourOptions {
  /** Distance between tile centres, Quake units. */
  tileSize: number;
  /** How many rings of tiles round the loaded one (1 = the eight round it). */
  rings?: number;
  /** Quake-axes offset of a tile `rows` and `cols` away from the loaded one. */
  offsetOf?: (rows: number, cols: number, size: number) => [number, number, number];
  /**
   * The map name of the tile `rows` and `cols` away from `here`, or null when
   * there is none: for worlds whose grids join (one district's edge tiles
   * next to another's). Left out, the same stem with the row and column
   * moved, rows and columns from 0 up.
   */
  resolve?: (here: TileName, rows: number, cols: number) => string | null;
  /**
   * Pack each Q3 tile's lightmap pages into one atlas (`atlasBspLightmaps`),
   * so surfaces on different pages can share a draw. Off by default.
   */
  atlasLightmaps?: boolean;
  /**
   * Merge each tile's plain surfaces into texture-array draws, as SHAG's
   * MapLoader does for the loaded map (`mergeBspSurfaceArrays`). Off by default.
   */
  mergeSurfaces?: boolean;
  /**
   * Let the merge take alpha-tested surfaces too (`SurfaceArrayOptions`): for
   * looks whose depth passes draw world surfaces without the alpha test. Off
   * by default.
   */
  mergeAlphaTested?: boolean;
  /**
   * Freeze each tile's world materials once built, as SHAG's MapLoader does
   * for the loaded map: a frozen material skips its define check and its
   * uniforms on every draw. Track them with SHAG's
   * `trackFrozenWorldMaterials` so light changes still reach them. Off by default.
   */
  freezeMaterials?: boolean;
}

/** Milliseconds per load phase, for finding what to cache. */
export interface TileTimings {
  read: number;
  build: number;
  textures: number;
  lightmaps: number;
  /** Atlas and texture-array merge. */
  merge: number;
}

export interface NeighbourTile {
  name: string;
  timings: TileTimings;
  rows: number;
  cols: number;
  result: BspMeshBuildResult;
  /** The tile's BSP and its Quake-axes offset (for collision, buildings). */
  bsp: BspFile;
  offset: [number, number, number];
  /** The lightmap atlas its surfaces read, when `atlasLightmaps` made one. */
  atlas: LightmapAtlasLayout | null;
  /** Surfaces merged away into texture-array draws. */
  merged: number;
}

const DEFAULT_OFFSET = (rows: number, cols: number, size: number): [number, number, number] => [
  cols * size,
  -rows * size,
  0,
];

export class TileNeighbours {
  private tiles: NeighbourTile[] = [];
  private loading = 0;

  constructor(
    private readonly scene: Scene,
    private readonly options: TileNeighbourOptions,
  ) {}

  get loaded(): readonly NeighbourTile[] {
    return this.tiles;
  }

  /**
   * Draw the tiles round `mapName` (none if the name is not on a grid).
   * `onTile` runs as each one is ready (for example to give it the clock).
   * Returns how many were drawn.
   */
  async load(mapName: string, onTile?: (tile: NeighbourTile) => void | Promise<void>): Promise<number> {
    this.dispose();
    const ticket = ++this.loading;
    const here = parseTileName(mapName);
    if (!here) return 0;
    const rings = Math.max(0, Math.floor(this.options.rings ?? 1));
    const offsetOf = this.options.offsetOf ?? DEFAULT_OFFSET;
    const pk3 = PK3Loader.getInstance();
    const wanted = this.wanted(mapName);
    // Ring by ring, nearest first; the tiles of a ring load side by side, each
    // drawn as soon as it is ready. Texturing a tile waits on the frames drawn
    // in between more than it works, so loading tiles one after another took
    // the sum of those waits. Every package is fetched at once (or was, by `prefetch`)
    const ringOf = (tile: { rows: number; cols: number }) => Math.max(Math.abs(tile.rows), Math.abs(tile.cols));
    const early = this.prefetched?.map === mapName ? this.prefetched.reads : null;
    this.prefetched = null;
    const reads = new Map(wanted.map((tile) => [tile.name, early?.get(tile.name) ?? this.read(tile.name, pk3)]));
    for (let ring = 1; ring <= rings; ring++) {
      const loads = wanted
        .filter((tile) => ringOf(tile) === ring)
        .map(async ({ name, rows, cols }) => {
          const offset = offsetOf(rows, cols, this.options.tileSize);
          const tile = await this.loadOne(name, rows, cols, offset, ticket, reads.get(name));
          if (!tile) return;
          if (ticket !== this.loading) {
            this.disposeResult(tile.result);
            return;
          }
          this.tiles.push(tile);
          await onTile?.(tile);
        });
      await Promise.all(loads);
      if (ticket !== this.loading) break;
    }
    return this.tiles.length;
  }

  private prefetched: { map: string; reads: Map<string, ReturnType<TileNeighbours["read"]>> } | null = null;

  /**
   * Start fetching and reading the packages of the tiles round `mapName` now
   * (while the loaded map is still being set up), for the next `load` of
   * that map to build from.
   */
  prefetch(mapName: string): void {
    if (this.prefetched?.map === mapName) return;
    const pk3 = PK3Loader.getInstance();
    const reads = new Map<string, ReturnType<TileNeighbours["read"]>>();
    for (const { name } of this.wanted(mapName)) reads.set(name, this.read(name, pk3));
    this.prefetched = { map: mapName, reads };
  }

  /** The tiles round `mapName` within the rings, by name and grid step. */
  private wanted(mapName: string): { name: string; rows: number; cols: number }[] {
    const here = parseTileName(mapName);
    if (!here) return [];
    const rings = Math.max(0, Math.floor(this.options.rings ?? 1));
    const wanted: { name: string; rows: number; cols: number }[] = [];
    for (let rows = -rings; rows <= rings; rows++) {
      for (let cols = -rings; cols <= rings; cols++) {
        if (rows === 0 && cols === 0) continue;
        let name: string | null;
        if (this.options.resolve) name = this.options.resolve(here, rows, cols);
        else {
          const row = here.row + rows;
          const col = here.col + cols;
          name = row < 0 || col < 0 ? null : tileName({ stem: here.stem, row, col });
        }
        if (name) wanted.push({ name, rows, cols });
      }
    }
    return wanted;
  }

  /**
   * Draw named maps at given offsets (Quake axes) instead of a grid round the
   * loaded map, for example a district tile seen from somewhere else. Adds to
   * what is loaded; `onTile` runs as each one is ready. Returns how many were drawn.
   */
  async loadPlaced(
    maps: readonly { name: string; offset: [number, number, number] }[],
    onTile?: (tile: NeighbourTile) => void | Promise<void>,
  ): Promise<number> {
    const ticket = this.loading;
    let count = 0;
    for (const { name, offset } of maps) {
      const tile = await this.loadOne(name, 0, 0, offset, ticket);
      if (!tile) continue;
      if (ticket !== this.loading) {
        this.disposeResult(tile.result);
        return count;
      }
      this.tiles.push(tile);
      count++;
      await onTile?.(tile);
    }
    return count;
  }

  /** Build one tile at `offset`; `read` is its package read when already started. */
  private async loadOne(
    name: string,
    rows: number,
    cols: number,
    offset: [number, number, number],
    ticket: number,
    read?: ReturnType<TileNeighbours["read"]>,
  ): Promise<NeighbourTile | null> {
    const vars = RenderVars.getInstance();
    const deluxe = (vars.get("r_deluxe") ?? 0) >= 0.5;
    const pbr = (vars.get("r_bsp_pbr") ?? 0) >= 0.5;
    let mark = performance.now();
    const lap = () => {
      const now = performance.now();
      const spent = now - mark;
      mark = now;
      return Math.round(spent);
    };
    const bsp = await (read ?? this.read(name, PK3Loader.getInstance()));
    // With a read started early, the time spent waiting for it while other tiles build
    const readTime = lap();
    if (ticket !== this.loading || !bsp) return null;
    const result = BspMeshBuilder.build(bsp, this.scene, { filterTextures: true, deluxe });
    const world = result.worldMesh;
    const build = lap();
    world.setEnabled(false);
    world.position = q3ToBabylonVec3(offset);
    for (const mesh of [world, ...world.getChildMeshes()]) {
      mesh.metadata = { ...(mesh.metadata ?? {}), tileNeighbour: name };
    }
    // The builder's stand-in materials, which texturing replaces without disposing
    const standIns = new Set<Material>();
    for (const mesh of world.getChildMeshes()) if (mesh.material) standIns.add(mesh.material);
    await BspMeshBuilder.applyTextures(result, bsp, this.scene, undefined, { deluxe, pbr });
    for (const material of standIns) if (material.getBindedMeshes().length === 0) material.dispose(false, false);
    const textures = lap();
    if (ticket !== this.loading) {
      this.disposeResult(result);
      return null;
    }
    const { bspLightingProfile } = await import("./BspLightingProfile");
    BspMeshBuilder.applyLightmaps(result, {
      intensity: lightmapIntensityFor(bsp.header.isFBSP, vars.get("r_lightmapscale"), bspLightingProfile(bsp).gain),
    });
    const lightmaps = lap();
    const atlas = this.options.atlasLightmaps ? atlasBspLightmaps(result, bsp, this.scene) : null;
    let merged = 0;
    if (this.options.mergeSurfaces) {
      try {
        merged = mergeBspSurfaceArrays(result, {
          alphaTested: this.options.mergeAlphaTested,
          maxLayers: MAX_ARRAY_LAYERS,
        }).merged;
      } catch (error) {
        console.warn(`[TileNeighbours] ${name}: texture-array merge failed, surfaces keep their own draws`, error);
      }
    }
    const merge = lap();
    if (this.options.freezeMaterials) {
      for (const mesh of world.getChildMeshes()) {
        const material = mesh.material;
        if (material && !material.isFrozen && !mesh.name.startsWith("skybox")) material.freeze();
      }
    }
    // Meshes the texture pass and the merge added (glow layers, arrays) carry the tag too
    for (const mesh of world.getChildMeshes()) {
      if (!mesh.metadata?.tileNeighbour) mesh.metadata = { ...(mesh.metadata ?? {}), tileNeighbour: name };
    }
    world.setEnabled(true);
    return {
      name,
      rows,
      cols,
      result,
      bsp,
      offset,
      atlas: atlas?.layout ?? null,
      merged,
      timings: { read: readTime, build, textures, lightmaps, merge },
    };
  }

  /** The tile's BSP, fetching the package that holds it first; null if there is none. */
  private async read(name: string, pk3: PK3Loader): Promise<Awaited<ReturnType<typeof BspLoader.loadFromPK3>> | null> {
    const index = PK3Index.getInstance();
    const owner = index.findMap(name);
    if (!owner) return null;
    try {
      const path = index.getPK3Path(owner);
      if (path) await pk3.ensurePK3FromUrl(path);
      else await pk3.ensurePK3(owner);
      return await BspLoader.loadFromPK3(pk3, `maps/${name}.bsp`);
    } catch (error) {
      console.warn(`[TileNeighbours] ${name} could not be read`, error);
      return null;
    }
  }

  private disposeResult(result: BspMeshBuildResult): void {
    // The tile's own materials go with it; their images stay in SHAG's texture cache
    const materials = new Set<Material>();
    for (const mesh of result.worldMesh.getChildMeshes()) if (mesh.material) materials.add(mesh.material);
    result.worldMesh.dispose(false, false);
    for (const material of materials) if (material.getBindedMeshes().length === 0) material.dispose(false, false);
    for (const texture of result.lightmapTextures) texture.dispose();
  }

  dispose(): void {
    this.loading++;
    for (const tile of this.tiles) this.disposeResult(tile.result);
    this.tiles = [];
  }
}
