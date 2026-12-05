/**
 * A render target's meshes chosen by a filter, without Babylon's
 * `renderListPredicate`.
 *
 * A predicate refills the target's observed `renderList` on every render, and
 * each refill from empty marks the lights of every mesh in the scene dirty:
 * every material then rebuilds its defines and looks its effect up again, each
 * frame. `getCustomRenderList` with a plain array refilled in place does not
 * touch the observed list.
 *
 * The filter runs over the target's default list, which for a target with no
 * `renderList` is the scene's active meshes: what the scene's camera already
 * kept after frustum culling. Use it for targets drawn from that camera (depth
 * and ink passes); a target with its own view needs its own list.
 */

import type { RenderTargetTexture } from "@babylonjs/core/Materials/Textures/renderTargetTexture";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh";

export function filterRenderList(target: RenderTargetTexture, keep: (mesh: AbstractMesh) => boolean): void {
  const drawn: AbstractMesh[] = [];
  target.renderList = null;
  target.getCustomRenderList = (_pass, list, length) => {
    drawn.length = 0;
    if (!list) return drawn;
    for (let i = 0; i < length; i++) {
      const mesh = list[i];
      if (mesh && keep(mesh)) drawn.push(mesh);
    }
    return drawn;
  };
}
