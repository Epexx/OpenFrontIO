#version 300 es
precision highp float;

layout(location = 0) in vec2 aPos;
layout(location = 1) in vec4 aBlast; // x, y, radius (world tiles), progress 0-1
layout(location = 2) in vec2 aLook;  // seed, share of smoke 0-1

uniform mat3 uCamera;

out vec2 vLocal; // blast-local, 1 = its radius
flat out float vProgress;
flat out float vSeed;
flat out float vSmoke;

// Room around the fireball for smoke to spread and drift into
const float EXTENT = 1.7;

void main() {
  vLocal = (aPos - 0.5) * 2.0 * EXTENT;
  vProgress = aBlast.w;
  vSeed = aLook.x;
  vSmoke = aLook.y;
  vec2 world = aBlast.xy + 0.5 + vLocal * aBlast.z;
  vec3 clip = uCamera * vec3(world, 1.0);
  gl_Position = vec4(clip.xy, 0.0, 1.0);
}
