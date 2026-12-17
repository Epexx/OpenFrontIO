/**
 * Where units are between two ticks, and which way they point.
 *
 * The simulation moves units ten times a second, in whole tiles. Drawn as is,
 * they hop; so everything drawn on a unit (its sprite, health bar, selection
 * box) asks here for a position eased from the last tick's tile to this one's.
 *
 * Headings come from the last few tiles a unit passed through: a single step
 * is one of eight directions, which would make a ship on a slanted course
 * twitch between two of them.
 *
 * Positions are in tiles; headings are radians clockwise from up.
 */

import { PLANE_TYPES, SMOOTHED_NUKE_TYPES, type UnitState } from "../types";

/** Ticks of path a heading is taken from: longer for slow units. */
const HISTORY = 6;
const PLANE_HISTORY = 3;

/** A longer jump than this in one tick is a unit being placed, not moving. */
const MAX_STEP = 40;

/** How far from its airfield's icon a parked plane stands. */
const PARKING_DISTANCE = 8.5;

interface Track {
  fromX: number;
  fromY: number;
  x: number;
  y: number;
  heading: number;
  /** Ring of recent positions, oldest at `head`. */
  xs: number[];
  ys: number[];
  /** Ticks since the unit last changed tile. */
  idle: number;
  seen: number;
}

export class UnitMotion {
  private readonly tracks = new Map<number, Track>();
  private tick = -1;
  private tickMs = 0;
  /** Time between ticks: shorter than msPerTick when a game is sped up. */
  private interval: number;

  constructor(
    private readonly mapW: number,
    private readonly msPerTick: number,
    private readonly now: () => number = () => performance.now(),
  ) {
    this.interval = msPerTick;
  }

  /** Call with every mobile unit, once per tick; repeats are ignored. */
  update(units: ReadonlyMap<number, UnitState>, gameTick: number): void {
    if (gameTick === this.tick) return;
    const restarted = gameTick < this.tick;
    this.tick = gameTick;
    const now = this.now();
    const elapsed = Math.min(this.msPerTick, now - this.tickMs);
    this.interval += (elapsed - this.interval) * 0.2;
    this.tickMs = now;
    if (restarted) this.tracks.clear(); // a replay was rewound

    for (const unit of units.values()) {
      if (!unit.isActive) continue;
      const x = unit.pos % this.mapW;
      const y = (unit.pos - x) / this.mapW;
      const track = this.tracks.get(unit.id);
      if (track === undefined) {
        this.tracks.set(unit.id, this.newTrack(unit, x, y, gameTick));
      } else {
        this.advance(track, unit, x, y);
        track.seen = gameTick;
      }
    }
    for (const [id, track] of this.tracks) {
      if (track.seen !== gameTick) this.tracks.delete(id);
    }
  }

  private newTrack(unit: UnitState, x: number, y: number, seen: number): Track {
    // A nuke's first update already has the step it has flown.
    const lx = unit.lastPos % this.mapW;
    const ly = (unit.lastPos - lx) / this.mapW;
    const flying = SMOOTHED_NUKE_TYPES.has(unit.unitType);
    return {
      fromX: flying ? lx : x,
      fromY: flying ? ly : y,
      x,
      y,
      heading: lx === x && ly === y ? 0 : Math.atan2(x - lx, ly - y),
      xs: [lx, x],
      ys: [ly, y],
      idle: 0,
      seen,
    };
  }

  private advance(t: Track, unit: UnitState, x: number, y: number): void {
    const jump = Math.abs(x - t.x) + Math.abs(y - t.y) > MAX_STEP;
    t.fromX = jump ? x : t.x;
    t.fromY = jump ? y : t.y;
    if (x === t.x && y === t.y) {
      t.idle++;
      return; // keeps pointing where it last went
    }
    t.x = x;
    t.y = y;
    t.idle = 0;
    if (jump) {
      t.xs.length = 0;
      t.ys.length = 0;
    }
    t.xs.push(x);
    t.ys.push(y);
    const keep = PLANE_TYPES.has(unit.unitType) ? PLANE_HISTORY : HISTORY;
    while (t.xs.length > keep) {
      t.xs.shift();
      t.ys.shift();
    }
    const dx = x - t.xs[0];
    const dy = y - t.ys[0];
    if (dx === 0 && dy === 0) return;
    // Ease toward the course instead of snapping to it.
    const turn = wrapAngle(Math.atan2(dx, -dy) - t.heading);
    t.heading = wrapAngle(t.heading + turn * 0.6);
  }

  /** How far through the current tick the wall clock is, 0 to 1. */
  progress(): number {
    if (this.interval <= 0) return 1;
    return Math.min(1, (this.now() - this.tickMs) / this.interval);
  }

  x(unit: UnitState, progress: number): number {
    const t = this.tracks.get(unit.id);
    const x =
      t === undefined
        ? unit.pos % this.mapW
        : t.fromX + (t.x - t.fromX) * progress;
    return isParkedPlane(unit)
      ? x + Math.sin(parkingAngle(unit.id)) * PARKING_DISTANCE
      : x;
  }

  y(unit: UnitState, progress: number): number {
    const t = this.tracks.get(unit.id);
    const y =
      t === undefined
        ? Math.floor(unit.pos / this.mapW)
        : t.fromY + (t.y - t.fromY) * progress;
    return isParkedPlane(unit)
      ? y - Math.cos(parkingAngle(unit.id)) * PARKING_DISTANCE
      : y;
  }

  heading(unitId: number): number {
    return this.tracks.get(unitId)?.heading ?? 0;
  }

  /** Whether the unit changed tile lately; slow tanks do every few ticks. */
  isMoving(unitId: number): boolean {
    const t = this.tracks.get(unitId);
    return t !== undefined && t.idle < 5 && t.xs.length > 1;
  }
}

/** Planes all stand on their airfield's tile; spread them around its icon. */
export function isParkedPlane(unit: UnitState): boolean {
  return unit.docked === true && PLANE_TYPES.has(unit.unitType);
}

/** The same angle between -PI and PI. */
function wrapAngle(a: number): number {
  return a - Math.round(a / (2 * Math.PI)) * 2 * Math.PI;
}

function parkingAngle(unitId: number): number {
  return Math.PI / 6 + ((unitId % 6) * Math.PI) / 3;
}
