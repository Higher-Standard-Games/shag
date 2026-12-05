/**
 * A rig-driven pixel figure in the world: a `RigFigure` drawn on the CPU
 * into a small RGBA texture, shown on a `LitSprite` standing at the figure's
 * feet. The sprite then gets the light grid, the shadow, the outline and the
 * rim light like a drawn sprite.
 *
 * The caller decides when the picture changes (a pose step, a new view
 * angle) and hands over RGBA pixels with `upload`; the drawing itself is
 * `rasterizeFigure` + `colorizeFigure` (engine/sprites/rig/RigFigure.ts),
 * so pictures can be cached and shared between figures.
 *
 * The picture is drawn looking down at `pitch`, while the sprite stands
 * upright; the sprite is stretched by 1 / cos(pitch) so the picture lands on
 * screen at the size it was drawn (as `ModelSprite` does).
 */

import { Constants } from "@babylonjs/core/Engines/constants";
import { RawTexture } from "@babylonjs/core/Materials/Textures/rawTexture";
import type { Texture } from "@babylonjs/core/Materials/Textures/texture";
import type { Vector3 } from "@babylonjs/core/Maths/math.vector";
import type { Scene } from "@babylonjs/core/scene";
import { LitSprite, type LitSpriteOptions } from "./LitSprite";

export class RigSprite {
  readonly sprite: LitSprite;
  readonly texture: RawTexture;
  readonly width: number;
  readonly height: number;
  private readonly footMargin: number;
  private readonly unitsPerPixel: number;
  /**
   * Art pixels to raise the figure by. The quad stands upright at the feet,
   * but the picture is drawn looking down, so a foot stepping towards the
   * camera lands below the feet point and the ground hides it; a lift of a
   * few pixels keeps feet on the ground. 0 = off.
   */
  lift = 0;

  constructor(
    name: string,
    scene: Scene,
    width: number,
    height: number,
    options: { footMargin?: number; sprite: LitSpriteOptions },
  ) {
    this.width = width;
    this.height = height;
    this.footMargin = options.footMargin ?? 1;
    this.unitsPerPixel = options.sprite.unitsPerPixel;
    this.texture = RawTexture.CreateRGBATexture(
      new Uint8Array(width * height * 4),
      width,
      height,
      scene,
      false,
      true,
      Constants.TEXTURE_NEAREST_SAMPLINGMODE,
    );
    this.texture.name = `${name}-texture`;
    this.texture.hasAlpha = true;
    this.texture.wrapU = Constants.TEXTURE_CLAMP_ADDRESSMODE;
    this.texture.wrapV = Constants.TEXTURE_CLAMP_ADDRESSMODE;
    this.sprite = new LitSprite(
      `${name}-sprite`,
      { texture: this.texture as unknown as Texture, frameWidth: width, frameHeight: height, columns: 1, rows: 1 },
      scene,
      options.sprite,
    );
    this.sprite.setFrame(0, 0);
  }

  /** New pixels (RGBA, row 0 at the top, width x height). */
  upload(rgba: Uint8Array): void {
    this.texture.update(rgba);
  }

  /** Stand at `feet`, stretched for a picture drawn looking down at `pitch` radians. */
  place(feet: Vector3, pitch: number): void {
    const cosPitch = Math.max(0.2, Math.cos(pitch));
    const sprite = this.sprite;
    sprite.position.copyFrom(feet);
    sprite.mesh.scaling.y = 1 / cosPitch;
    sprite.position.y += ((this.lift - this.footMargin) * this.unitsPerPixel) / cosPitch;
  }

  dispose(): void {
    this.sprite.dispose();
    this.texture.dispose();
  }
}
