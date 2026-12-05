/**
 * Switch the image textures of chosen materials to nearest-neighbour sampling
 * and back. With SHAG's `r_picmip` this gives the "picmipped" pixel look: the
 * texture loads smaller and each texel is drawn as a hard square instead of a
 * blurred one. Lightmaps (the material's own `lightmapTexture` and the
 * textures of SHAG's `BspBakedLighting` plugin) keep their filtering, so light
 * stays smooth across the blocky texels.
 *
 * Covers merged map surfaces too: their image arrays come from the
 * `BspSurfaceArray` plugin's active textures. Nothing changes until `apply`
 * is called; `restore` puts every texture back to the mode it had.
 */

import { Constants } from "@babylonjs/core/Engines/constants";
import type { Material } from "@babylonjs/core/Materials/material";
import type { BaseTexture } from "@babylonjs/core/Materials/Textures/baseTexture";

type Samplable = BaseTexture & { updateSamplingMode?: (mode: number) => void };

/** Mag, min and mip all nearest: hard texels near and far. */
export const NEAREST_TEXELS = Constants.TEXTURE_NEAREST_NEAREST_MIPNEAREST;

export class TextureSampling {
  private readonly original = new Map<BaseTexture, number>();

  /** The image textures of these materials, lightmaps left out. */
  static imagesOf(materials: Iterable<Material>): Set<BaseTexture> {
    const images = new Set<BaseTexture>();
    for (const material of materials) {
      const skip = new Set<BaseTexture>();
      const lightmap = (material as Material & { lightmapTexture?: BaseTexture | null }).lightmapTexture;
      if (lightmap) skip.add(lightmap);
      const baked = material.pluginManager?.getPlugin("BspBakedLighting");
      if (baked) {
        const list: BaseTexture[] = [];
        baked.getActiveTextures(list);
        for (const t of list) skip.add(t);
      }
      for (const texture of material.getActiveTextures()) {
        if (!skip.has(texture) && !texture.isCube && !texture.isRenderTarget) images.add(texture);
      }
    }
    return images;
  }

  /** Set `mode` on each texture, remembering its first mode for `restore`. */
  apply(textures: Iterable<BaseTexture>, mode = NEAREST_TEXELS): number {
    let changed = 0;
    for (const texture of textures) {
      const t = texture as Samplable;
      const current = texture.getInternalTexture()?.samplingMode ?? texture.samplingMode;
      if (!t.updateSamplingMode || current === undefined) continue;
      if (!this.original.has(texture)) this.original.set(texture, current);
      if (current !== mode) {
        t.updateSamplingMode(mode);
        changed++;
      }
    }
    return changed;
  }

  /** Put every texture `apply` touched back to its own mode. */
  restore(): void {
    for (const [texture, mode] of this.original) {
      if (!texture.getInternalTexture()) continue;
      (texture as Samplable).updateSamplingMode?.(mode);
    }
    this.original.clear();
  }

  /** Forget the textures without touching them (after a map unload disposed them). */
  forget(): void {
    this.original.clear();
  }
}
