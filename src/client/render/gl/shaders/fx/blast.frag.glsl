#version 300 es
precision highp float;

// A flash, a fireball that boils and cools, sparks, and smoke that drifts off.

in vec2 vLocal;
flat in float vProgress;
flat in float vSeed;
flat in float vSmoke;
out vec4 fragColor;

const float TAU = 6.2831853;
const int SPARKS = 14;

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

float billows(vec2 p) {
  return noise(p) * 0.55 + noise(p * 2.1 + 7.3) * 0.3 + noise(p * 4.3 + 3.1) * 0.15;
}

// Color of fire from barely glowing (0) to white hot (1)
vec3 fire(float heat) {
  vec3 c = mix(vec3(0.30, 0.05, 0.02), vec3(0.93, 0.30, 0.04), smoothstep(0.0, 0.4, heat));
  c = mix(c, vec3(1.0, 0.76, 0.22), smoothstep(0.35, 0.7, heat));
  return mix(c, vec3(1.0, 0.98, 0.86), smoothstep(0.7, 1.0, heat));
}

void over(inout vec4 under, vec3 color, float alpha) {
  alpha = clamp(alpha, 0.0, 1.0);
  under.rgb = mix(under.rgb, color, alpha); // premultiplied
  under.a = under.a + (1.0 - under.a) * alpha;
}

void main() {
  float t = vProgress;
  vec2 p = vLocal;
  float r = length(p);
  vec2 offset = vec2(vSeed * 41.0, vSeed * 17.0);
  float grow = 1.0 - pow(1.0 - min(t / 0.45, 1.0), 3.0);
  vec4 color = vec4(0.0);

  // Smoke drifts north-east on the wind as it spreads
  vec2 drift = vec2(0.28, -0.22) * t;
  vec2 sp = p - drift;
  float sn = billows(sp * 2.3 + offset - t * 0.7);
  float smokeRadius = mix(0.35, 1.2, grow) + t * 0.15;
  float smoke = smoothstep(0.0, 0.45, smokeRadius - length(sp) + (sn - 0.5) * 0.9);
  // Lit from the north-west, like the hills
  float light = billows((sp - vec2(0.12)) * 2.3 + offset - t * 0.7) - sn;
  vec3 smokeColor = vec3(mix(0.20, 0.46, t)) * vec3(1.0, 0.97, 0.94) * (1.0 - light * 1.8);
  float fade = smoothstep(0.02, 0.2, t) * (1.0 - smoothstep(0.35, 1.0, t));
  over(color, smokeColor, smoke * fade * vSmoke);

  // Fireball
  float burn = 1.0 - smoothstep(0.18, 0.62, t);
  if (burn > 0.0) {
    float fn = billows(p * 3.0 + offset * 1.7 - t * 2.2);
    float edge = grow * 0.92 - r + (fn - 0.5) * 0.8;
    float body = smoothstep(0.0, 0.16, edge);
    float heat = clamp(edge * 0.75 + fn * 0.75, 0.0, 1.0) * burn;
    over(color, fire(heat), body * smoothstep(0.02, 0.3, heat));
  }

  // Sparks thrown clear
  float flying = 1.0 - smoothstep(0.25, 0.7, t);
  if (flying > 0.0) {
    float a = atan(p.y, p.x) / TAU + 0.5 + vSeed;
    float slot = floor(a * float(SPARKS));
    float which = hash(vec2(mod(slot, float(SPARKS)), vSeed * 91.0));
    float across = abs(fract(a * float(SPARKS)) - (0.25 + 0.5 * which)) * TAU * r / float(SPARKS);
    float tip = grow * (0.9 + 0.7 * which);
    float along = smoothstep(tip - 0.35, tip, r) * (1.0 - smoothstep(tip, tip + 0.03, r));
    over(color, vec3(1.0, 0.8, 0.4), along * smoothstep(0.035, 0.0, across) * flying);
  }

  // Flash
  float flash = (1.0 - smoothstep(0.0, 0.16, t)) * exp(-r * r * 2.6);
  over(color, vec3(1.0, 0.96, 0.82), flash);

  if (color.a < 0.004) discard;
  fragColor = vec4(color.rgb / color.a, color.a);
}
