/**
 * The relief texture: two smooth bytes per tile that light the terrain.
 *
 *   R  hillshade: 128 is level ground, brighter slopes face the light in the
 *      north-west, darker ones face away
 *   G  depth of the water (0 at a coast, 255 far out; 0 on land)
 *
 * Baked once from the terrain bytes (layout in ColorUtils) and sampled with
 * linear filtering, so shading costs the shader a single texture read.
 */

const LAND = 0x80;
const MAGNITUDE = 0x1f;
const IMPASSABLE = 31;

/** Hillshade per unit of slope, over the two tiles it is measured across. */
const SLOPE_GAIN = 8;
/** Magnitude 0-31 is half the distance to the coast; this tops out at 60 tiles. */
const DEPTH_GAIN = 8;

/** Bakes a w x h block of terrain bytes; neighbors past its edge repeat it. */
export function buildRelief(
  terrain: Uint8Array,
  w: number,
  h: number,
): Uint8Array {
  const out = new Uint8Array(w * h * 2);

  // Heights summed over 3 x 3 tiles: single odd tiles would light up as
  // pimples. Row sums first, then three rows at a time.
  const rows = [0, 1, 2].map(() => new Int32Array(w));
  const height = new Int32Array(w);
  const depth = new Int32Array(w);
  const heightRows = [0, 1, 2, 3, 4].map(() => new Int32Array(w));
  const depthRows = [0, 1, 2].map(() => new Int32Array(w));

  const loadRow = (
    y: number,
    intoHeight: Int32Array,
    intoDepth: Int32Array,
  ) => {
    const base = Math.max(0, Math.min(h - 1, y)) * w;
    for (let x = 0; x < w; x++) {
      const b = terrain[base + x];
      const m = b & MAGNITUDE;
      const land = (b & LAND) !== 0;
      height[x] = land && m !== IMPASSABLE ? m : 0;
      depth[x] = land ? 0 : m;
    }
    for (let x = 0; x < w; x++) {
      const l = x > 0 ? x - 1 : x;
      const r = x < w - 1 ? x + 1 : x;
      intoHeight[x] = height[l] + height[x] + height[r];
      intoDepth[x] = depth[l] + depth[x] + depth[r];
    }
  };

  // Sliding window: heightRows[i] is row y - 2 + i, depthRows[i] row y - 1 + i.
  const scratch = rows[0];
  for (let i = 0; i < 5; i++) loadRow(i - 2, heightRows[i], scratch);
  for (let i = 0; i < 3; i++) loadRow(i - 1, rows[1], depthRows[i]);

  const up = new Int32Array(w); // 3 x 3 sums centered one row up, here, down
  const here = new Int32Array(w);
  const down = new Int32Array(w);

  let o = 0;
  for (let y = 0; y < h; y++) {
    const [a, b, c, d, e] = heightRows;
    for (let x = 0; x < w; x++) {
      up[x] = a[x] + b[x] + c[x];
      here[x] = b[x] + c[x] + d[x];
      down[x] = c[x] + d[x] + e[x];
    }
    const [da, db, dc] = depthRows;
    const row = y * w;
    for (let x = 0; x < w; x++) {
      const land = (terrain[row + x] & LAND) !== 0;
      let shade = 128;
      if (land) {
        const l = x > 0 ? x - 1 : x;
        const r = x < w - 1 ? x + 1 : x;
        // Rising toward the south-east = facing the light.
        const slope = (here[r] - here[l] + down[x] - up[x]) / 9;
        shade = 128 + slope * SLOPE_GAIN;
      }
      out[o++] = shade < 0 ? 0 : shade > 255 ? 255 : shade;
      const deep = land ? 0 : ((da[x] + db[x] + dc[x]) / 9) * DEPTH_GAIN;
      out[o++] = deep > 255 ? 255 : deep;
    }
    // Slide down one row.
    const recycledHeight = heightRows.shift()!;
    const recycledDepth = depthRows.shift()!;
    loadRow(y + 3, recycledHeight, scratch);
    heightRows.push(recycledHeight);
    loadRow(y + 2, rows[2], recycledDepth);
    depthRows.push(recycledDepth);
  }
  return out;
}
