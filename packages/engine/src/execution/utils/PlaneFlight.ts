import { GameMap, TileRef } from "@openfront/engine-api/game/GameMap";
import { zFinite } from "@openfront/engine-lib/snapshot/SnapshotType";
import { z } from "zod";

/**
 * Where a plane is between tiles and which way it points. It turns toward its
 * goal a little each tick, so it flies arcs rather than corners. Only + - * /
 * and sqrt, which are exact everywhere, so every client flies the same arc.
 */
export class PlaneFlight {
  constructor(
    private x: number,
    private y: number,
    private dx: number,
    private dy: number,
  ) {}

  static at(map: GameMap, tile: TileRef): PlaneFlight {
    return new PlaneFlight(map.x(tile), map.y(tile), 0, -1);
  }

  /** Puts the plane down on `tile`; it keeps its heading. */
  land(map: GameMap, tile: TileRef): void {
    this.x = map.x(tile);
    this.y = map.y(tile);
  }

  distanceTo(map: GameMap, tile: TileRef): number {
    return length(map.x(tile) - this.x, map.y(tile) - this.y);
  }

  /** Turns toward `tile` by `turn` (0 = straight on, 1 = at once) and flies. */
  flyTo(map: GameMap, tile: TileRef, speed: number, turn: number): TileRef {
    return this.fly(
      map,
      map.x(tile) - this.x,
      map.y(tile) - this.y,
      speed,
      turn,
    );
  }

  /** Circles `center`, closing in on or backing off to `radius`. */
  circle(
    map: GameMap,
    center: TileRef,
    radius: number,
    speed: number,
    turn: number,
  ): TileRef {
    const rx = this.x - map.x(center);
    const ry = this.y - map.y(center);
    const r = Math.max(length(rx, ry), 0.001);
    // Along the circle, plus a pull toward it that grows with the error.
    const pull = Math.max(-1, Math.min(1, (radius - r) / radius)) * 1.5;
    return this.fly(
      map,
      (-ry + rx * pull) / r,
      (rx + ry * pull) / r,
      speed,
      turn,
    );
  }

  private fly(
    map: GameMap,
    wantX: number,
    wantY: number,
    speed: number,
    turn: number,
  ): TileRef {
    const want = length(wantX, wantY);
    if (want > 0) {
      let nx = this.dx + (wantX / want - this.dx) * turn;
      let ny = this.dy + (wantY / want - this.dy) * turn;
      let n = length(nx, ny);
      if (n < 0.2) {
        // The goal is dead astern: break right instead of stalling.
        nx = -this.dy;
        ny = this.dx;
        n = 1;
      }
      this.dx = nx / n;
      this.dy = ny / n;
    }
    this.x = clamp(this.x + this.dx * speed, map.width() - 1);
    this.y = clamp(this.y + this.dy * speed, map.height() - 1);
    return map.ref(Math.round(this.x), Math.round(this.y));
  }

  /** The tile `distance` ahead, kept on the map. */
  ahead(map: GameMap, distance: number): TileRef {
    return map.ref(
      Math.round(clamp(this.x + this.dx * distance, map.width() - 1)),
      Math.round(clamp(this.y + this.dy * distance, map.height() - 1)),
    );
  }

  getState(): PlaneFlightState {
    return { x: this.x, y: this.y, dx: this.dx, dy: this.dy };
  }

  static fromState(s: PlaneFlightState): PlaneFlight {
    return new PlaneFlight(s.x, s.y, s.dx, s.dy);
  }
}

function length(x: number, y: number): number {
  return Math.sqrt(x * x + y * y);
}

function clamp(v: number, max: number): number {
  return Math.max(0, Math.min(max, v));
}

export const PlaneFlightSchema = z.object({
  x: zFinite(),
  y: zFinite(),
  dx: zFinite(),
  dy: zFinite(),
});
export type PlaneFlightState = z.infer<typeof PlaneFlightSchema>;
