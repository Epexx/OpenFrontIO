#version 300 es
precision highp float;

uniform sampler2D uTerrain;        // RGB = tile color, A = raw terrain byte; crisp
uniform sampler2D uTerrainSmooth;  // the same texture, filtered
uniform sampler2D uRelief;         // R = hillshade (0.5 = level), G = water depth
uniform int   uDetail;             // 0 = one flat color per tile
uniform float uTime;               // seconds
uniform float uPxPerTile;          // zoom

in vec2 vUV;
out vec4 fragColor;

const ivec2 MAP = ivec2(MAP_W, MAP_H);
const vec3 SUN = vec3(1.0, 0.96, 0.84);
const vec3 SHADE = vec3(0.56, 0.58, 0.72);

float hash(vec2 p) {
  vec3 q = fract(vec3(p.xyx) * 0.1031);
  q += dot(q, q.yzx + 33.33);
  return fract((q.x + q.y) * q.z);
}

float noise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = p - i;
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), f.x),
             mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), f.x), f.y);
}

int terrainByte(ivec2 tile) {
  tile = clamp(tile, ivec2(0), MAP - 1);
  return int(texelFetch(uTerrain, tile, 0).a * 255.0 + 0.5);
}

bool isLand(ivec2 tile) {
  return (terrainByte(tile) & 0x80) != 0;
}

vec3 water(vec2 p, ivec2 tile, bool shoreline, vec3 base, float close) {
  float depth = texture(uRelief, vUV).g;

  // Pale over the shelf, darker and bluer out at sea
  vec3 shelf = base * vec3(0.98, 1.10, 1.06) + vec3(0.01, 0.05, 0.04);
  vec3 sea = base * vec3(0.66, 0.74, 0.84);
  vec3 color = mix(shelf, sea, smoothstep(0.0, 0.75, depth));

  // Broad currents, visible from afar
  float current = noise(p * 0.035 + vec2(uTime * 0.02, uTime * -0.013));
  color *= 0.95 + 0.1 * current;

  // Ripples and glints, once there are pixels to show them
  if (close > 0.0) {
    float a = noise(p * vec2(0.45, 0.8) + vec2(uTime * 0.22, uTime * 0.1));
    float b = noise(p * vec2(0.7, 1.1) - vec2(uTime * 0.17, uTime * -0.13));
    float ripple = a * b;
    color += close * (ripple - 0.25) * 0.10;
    color += close * smoothstep(0.55, 0.75, ripple) * 0.16;
  }

  // Surf washing up the coast. Rivers have no open water beside them, which
  // the filtered depth shows, so they stay calm.
  if (shoreline) {
    vec2 f = p - vec2(tile);
    float d = 1.0;
    if (isLand(tile + ivec2(-1, 0))) d = min(d, f.x);
    if (isLand(tile + ivec2(1, 0))) d = min(d, 1.0 - f.x);
    if (isLand(tile + ivec2(0, -1))) d = min(d, f.y);
    if (isLand(tile + ivec2(0, 1))) d = min(d, 1.0 - f.y);
    float swell = 0.45 + 0.35 * sin(uTime * 1.1 + noise(p * 0.3) * 9.0);
    float foam = smoothstep(swell + 0.25, swell * 0.4, d);
    float open = smoothstep(0.004, 0.02, depth);
    color = mix(color, vec3(0.93, 0.97, 1.0), foam * open * mix(0.25, 0.6, close));
  }
  return color;
}

vec3 land(vec2 p, vec3 base, int magnitude, float close) {
  // Fields and woods: wide, faint patches of warmer and cooler ground
  float patches = noise(p * 0.06) * 0.6 + noise(p * 0.21 + 17.0) * 0.4;
  base *= mix(vec3(0.94, 0.97, 0.92), vec3(1.05, 1.03, 1.02), patches);
  // Grain, up close
  base *= 1.0 + close * (noise(p * 2.7) + noise(p * 6.1) - 1.0) * 0.06;

  float light = (texture(uRelief, vUV).r - 0.5) * 2.0;
  // Rock catches more light than grass
  float strength = magnitude >= 20 ? 0.75 : magnitude >= 10 ? 0.6 : 0.5;
  // Gentler from afar, where every hill is in view at once
  strength *= mix(0.65, 1.0, close);
  vec3 lit = base + (SUN - base) * 0.55;
  vec3 shaded = base * SHADE;
  // Steep ground levels off, so mountains don't turn into zebra stripes
  light = light / (0.8 + abs(light));
  return light > 0.0
    ? mix(base, lit, light * strength)
    : mix(base, shaded, -light * strength);
}

void main() {
  vec2 p = vUV * vec2(MAP);
  ivec2 tile = clamp(ivec2(floor(p)), ivec2(0), MAP - 1);
  vec4 crisp = texelFetch(uTerrain, tile, 0);
  if (uDetail == 0) {
    fragColor = vec4(crisp.rgb, 1.0);
    return;
  }

  // Zoomed out a tile is less than a pixel, and filtering takes over.
  vec3 smoothed = texture(uTerrainSmooth, vUV).rgb;
  float far = 1.0 - smoothstep(0.7, 1.4, uPxPerTile);
  float close = smoothstep(1.2, 3.5, uPxPerTile);

  int byte = int(crisp.a * 255.0 + 0.5);
  int magnitude = byte & 0x1f;
  bool landTile = (byte & 0x80) != 0;
  bool shoreline = (byte & 0x40) != 0;
  if (landTile && magnitude == 31) {
    // Impassable: exactly the color outside the map
    fragColor = vec4(crisp.rgb, 1.0);
    return;
  }

  // Blending across a coast would blur it, so the tiles along it keep their
  // own color until they are too small to tell.
  vec3 base = shoreline ? mix(crisp.rgb, smoothed, far) : smoothed;
  vec3 color = landTile
    ? land(p, base, magnitude, close)
    : water(p, tile, shoreline, base, close);
  fragColor = vec4(color, 1.0);
}
