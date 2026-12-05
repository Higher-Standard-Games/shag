/**
 * The vertex shader the flat world-space materials share (water, ground
 * light, the see-through ghost): position through world and view-projection,
 * the world position passed on as `vWorld`.
 */
export const WORLD_POSITION_VERTEX = `
precision highp float;
attribute vec3 position;
uniform mat4 world;
uniform mat4 viewProjection;
varying vec3 vWorld;
void main(void) {
  vec4 w = world * vec4(position, 1.0);
  vWorld = w.xyz;
  gl_Position = viewProjection * w;
}
`;
