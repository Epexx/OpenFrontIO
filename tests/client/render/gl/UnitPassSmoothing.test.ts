/**
 * Placing units between ticks (UnitPass).
 *
 * Each frame `placeInstances` writes every unit's eased position (UnitMotion)
 * into the instance buffer's x/y, leaving the packed per-instance bytes
 * untouched. `flickerHashByte` reproduces (CPU-side) the per-instance flicker
 * phase the vertex shader used to derive from its rendered position.
 *
 * The GL pass is exercised directly via its prototype with stubbed GL calls —
 * the real method runs, only the two WebGL calls it makes are captured.
 */

import { describe, expect, it, vi } from "vitest";
import { UnitMotion } from "../../../../src/client/render/frame/UnitMotion";
import {
  flickerHashByte,
  UnitPass,
} from "../../../../src/client/render/gl/passes/UnitPass";
import type { UnitState } from "../../../../src/client/render/types";

const FLOATS_PER_INSTANCE = 4;
const TICK_MS = 100;
const MAP_W = 1000;

/** Units flying `from` → `to` in one tick, `elapsedMs` into it. */
function place(
  flights: { type?: string; from: [number, number]; to: [number, number] }[],
  elapsedMs: number,
  offsets = flights.flatMap(() => [0, 0]),
) {
  const units = flights.map(
    ({ type = "Atom Bomb", from, to }, id) =>
      ({
        id,
        unitType: type,
        isActive: true,
        lastPos: from[1] * MAP_W + from[0],
        pos: to[1] * MAP_W + to[0],
      }) as UnitState,
  );
  let now = 1000;
  const motion = new UnitMotion(MAP_W, TICK_MS, () => now);
  motion.update(new Map(units.map((u) => [u.id, u])), 1);
  now += elapsedMs;

  const f32 = new Float32Array((units.length + 1) * FLOATS_PER_INSTANCE);
  f32.fill(777);
  const bufferSubData = vi.fn();
  const pass = Object.create(UnitPass.prototype) as UnitPass;
  Object.assign(pass, {
    gl: { ARRAY_BUFFER: 0x8892, bindBuffer: vi.fn(), bufferSubData },
    motion,
  });
  (
    pass as unknown as {
      placeInstances(
        buf: object,
        units: UnitState[],
        offsets: number[],
        count: number,
      ): void;
    }
  ).placeInstances({ float32: f32, buffer: {} }, units, offsets, units.length);
  return { f32, bufferSubData };
}

describe("UnitPass.placeInstances", () => {
  it("lerps lastPos→pos by wall-clock progress through the tick", () => {
    const { f32 } = place([{ from: [10, 20], to: [30, 40] }], 50);
    expect(f32[0]).toBeCloseTo(20); // 10 + (30-10)*0.5
    expect(f32[1]).toBeCloseTo(30); // 20 + (40-20)*0.5
  });

  it("sits at lastPos at the start of the tick", () => {
    const { f32 } = place([{ from: [10, 20], to: [30, 40] }], 0);
    expect([f32[0], f32[1]]).toEqual([10, 20]);
  });

  it("stops at pos when the next tick is late", () => {
    const { f32 } = place([{ from: [10, 20], to: [30, 40] }], 200);
    expect([f32[0], f32[1]]).toEqual([30, 40]);
  });

  it("places each unit in its own slot, with the offset it is drawn at", () => {
    const { f32 } = place(
      [
        { from: [0, 0], to: [10, 10] },
        { from: [100, 100], to: [200, 200] },
      ],
      50,
      [0, 0, 3, -2],
    );
    expect(f32[0]).toBeCloseTo(5);
    expect(f32[1]).toBeCloseTo(5);
    expect(f32[FLOATS_PER_INSTANCE]).toBeCloseTo(153);
    expect(f32[FLOATS_PER_INSTANCE + 1]).toBeCloseTo(148);
  });

  it("overwrites only x/y, preserving the packed ownerID/atlas/flags floats", () => {
    const { f32 } = place([{ from: [10, 20], to: [30, 40] }], 50);
    expect([...f32.slice(2)]).toEqual([777, 777, 777, 777, 777, 777]);
  });

  it("uploads exactly the active instances", () => {
    const { bufferSubData } = place(
      [
        { from: [0, 0], to: [10, 10] },
        { from: [0, 0], to: [10, 10] },
      ],
      50,
    );
    expect(bufferSubData).toHaveBeenCalledTimes(1);
    const args = bufferSubData.mock.calls[0];
    // gl.bufferSubData(ARRAY_BUFFER, dstOffset, srcData, srcOffset, length)
    expect(args[1]).toBe(0);
    expect(args[3]).toBe(0);
    expect(args[4]).toBe(2 * FLOATS_PER_INSTANCE);
  });
});

describe("flickerHashByte", () => {
  const fract = (x: number, y: number) => {
    const v = x * 0.1731 + y * 0.3179;
    return v - Math.floor(v);
  };

  it("returns an integer byte in [0, 254]", () => {
    for (const [x, y] of [
      [0, 0],
      [3, 5],
      [40, 80],
      [127, 255],
    ]) {
      const h = flickerHashByte(x, y);
      expect(Number.isInteger(h)).toBe(true);
      expect(h).toBeGreaterThanOrEqual(0);
      expect(h).toBeLessThanOrEqual(254);
    }
  });

  it("is deterministic for a given tile position", () => {
    expect(flickerHashByte(12, 34)).toBe(flickerHashByte(12, 34));
  });

  it("matches the shader's fract(worldX*0.1731 + worldY*0.3179) phase", () => {
    for (const [x, y] of [
      [3, 5],
      [17, 42],
      [80, 9],
    ]) {
      // byte/255 should reproduce the original fract phase to within one step.
      expect(flickerHashByte(x, y) / 255).toBeCloseTo(fract(x, y), 2);
    }
  });
});
