import { describe, expect, it } from "vitest";
import { buildRelief } from "../../../../src/client/render/gl/utils/TerrainRelief";

const LAND = 0x80;
const OCEAN = 0x20;

function relief(w: number, h: number, byte: (x: number, y: number) => number) {
  const terrain = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) terrain[y * w + x] = byte(x, y);
  }
  const out = buildRelief(terrain, w, h);
  expect(out).toHaveLength(w * h * 2);
  return {
    shade: (x: number, y: number) => out[(y * w + x) * 2],
    depth: (x: number, y: number) => out[(y * w + x) * 2 + 1],
  };
}

describe("buildRelief", () => {
  it("leaves flat land and water level", () => {
    const flat = relief(12, 12, () => LAND | 14);
    const sea = relief(12, 12, () => OCEAN | 5);
    for (let i = 0; i < 12; i++) {
      expect(flat.shade(i, 11 - i)).toBe(128);
      expect(sea.shade(i, i)).toBe(128);
    }
  });

  it("lights a hill from the north-west and shades its far side", () => {
    const hill = relief(
      21,
      21,
      (x, y) => LAND | Math.max(0, 20 - Math.abs(x - 10) - Math.abs(y - 10)),
    );
    expect(hill.shade(6, 6)).toBeGreaterThan(150);
    expect(hill.shade(14, 14)).toBeLessThan(106);
    expect(hill.shade(10, 10)).toBe(128);
    // Slopes across the light are even
    expect(Math.abs(hill.shade(14, 6) - 128)).toBeLessThanOrEqual(1);
  });

  it("deepens the water away from the coast", () => {
    const coast = relief(40, 8, (x) =>
      x < 4 ? LAND : OCEAN | Math.min(31, x - 4),
    );
    expect(coast.depth(2, 4)).toBe(0);
    expect(coast.depth(12, 4)).toBeGreaterThan(coast.depth(6, 4));
    expect(coast.depth(39, 4)).toBeGreaterThan(220);
  });

  it("does not raise cliffs at impassable land", () => {
    const wall = relief(12, 12, (x) => LAND | (x > 6 ? 31 : 0));
    for (let x = 0; x < 12; x++) expect(wall.shade(x, 5)).toBe(128);
  });

  it("copes with regions smaller than its window", () => {
    expect(relief(1, 1, () => LAND | 9).shade(0, 0)).toBe(128);
    expect(relief(2, 1, () => OCEAN | 9).depth(1, 0)).toBe(72);
  });
});
