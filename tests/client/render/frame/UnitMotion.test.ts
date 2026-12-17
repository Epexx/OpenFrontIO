import { describe, expect, it } from "vitest";
import { UnitMotion } from "../../../../src/client/render/frame/UnitMotion";
import type { UnitState } from "../../../../src/client/render/types";

const MAP_W = 200;
const ref = (x: number, y: number) => y * MAP_W + x;

function unit(over: Partial<UnitState>): UnitState {
  const pos = over.pos ?? 0;
  return {
    id: 1,
    unitType: "Tank",
    isActive: true,
    lastPos: pos,
    ...over,
    pos,
  } as UnitState;
}

/** Runs one tick per position, 100 ms apart, and stops on the last one. */
function drive(u: UnitState, path: [number, number][]) {
  let now = 0;
  const motion = new UnitMotion(MAP_W, 100, () => now);
  const units = new Map([[u.id, u]]);
  path.forEach(([x, y], i) => {
    now = (i + 1) * 100;
    u.pos = ref(x, y);
    motion.update(units, i);
  });
  return { motion, units, wait: (ms: number) => (now += ms) };
}

describe("UnitMotion", () => {
  it("eases a unit from its last tile to its new one over a tick", () => {
    const u = unit({});
    const { motion, wait } = drive(u, [
      [10, 10],
      [12, 10],
    ]);
    expect(motion.x(u, motion.progress())).toBeCloseTo(10);
    wait(50);
    expect(motion.x(u, motion.progress())).toBeCloseTo(11);
    wait(500); // a late tick: it waits on its tile
    expect(motion.x(u, motion.progress())).toBeCloseTo(12);
    expect(motion.y(u, 1)).toBe(10);
  });

  it("places a unit that jumped instead of sliding it over the map", () => {
    const u = unit({});
    const { motion } = drive(u, [
      [10, 10],
      [150, 90],
    ]);
    expect(motion.x(u, 0)).toBe(150);
    expect(motion.y(u, 0)).toBe(90);
  });

  it("points units the way they go, clockwise from north", () => {
    const along = (dx: number, dy: number) =>
      drive(
        unit({}),
        Array.from({ length: 20 }, (_, i) => [100 + dx * i, 100 + dy * i]),
      ).motion.heading(1);
    expect(along(0, -1)).toBeCloseTo(0, 3);
    expect(along(1, 0)).toBeCloseTo(Math.PI / 2, 3);
    expect(Math.abs(along(0, 1))).toBeCloseTo(Math.PI, 3);
    expect(along(-1, 0)).toBeCloseTo(-Math.PI / 2, 3);
  });

  it("turns the short way round", () => {
    // From just west of south to just east of south: through south.
    const south = Array.from({ length: 12 }, (_, i): [number, number] => [
      100 - i,
      50 + 6 * i,
    ]);
    const path = [...south, [90, 122] as [number, number]];
    const { motion } = drive(unit({}), path);
    expect(Math.abs(motion.heading(1))).toBeGreaterThan(2.5);
  });

  it("knows a unit that stands from one that moves, slowly or not", () => {
    const path: [number, number][] = [
      [10, 10],
      [11, 10],
      [11, 10],
      [11, 10],
    ];
    expect(drive(unit({}), path).motion.isMoving(1)).toBe(true);
    const stand = [...path, ...path.slice(1), ...path.slice(1)];
    expect(drive(unit({}), stand).motion.isMoving(1)).toBe(false);
  });

  it("parks planes of one airfield side by side", () => {
    const spots = [1, 2, 3].map((id) => {
      const u = unit({ id, unitType: "Fighter", docked: true });
      const { motion } = drive(u, [[50, 50]]);
      return [motion.x(u, 1), motion.y(u, 1)];
    });
    for (const [i, a] of spots.entries()) {
      expect(Math.hypot(a[0] - 50, a[1] - 50)).toBeLessThan(10);
      for (const b of spots.slice(i + 1)) {
        expect(Math.hypot(a[0] - b[0], a[1] - b[1])).toBeGreaterThan(5);
      }
    }
  });

  it("forgets dead units and starts over when a replay is rewound", () => {
    const u = unit({});
    const { motion, units } = drive(u, [
      [10, 10],
      [12, 10],
      [14, 10],
    ]);
    u.pos = ref(30, 10);
    motion.update(units, 0);
    expect(motion.x(u, 0)).toBe(30);
    units.clear();
    motion.update(units, 1);
    expect(motion.isMoving(1)).toBe(false);
    expect(motion.heading(1)).toBe(0);
  });
});
