import { GameMap } from "@openfront/engine-api/game/GameMap";
import { TerrainType } from "@openfront/engine-api/game/GameTypes";
import { DebugSpan } from "../../utilities/DebugSpan";
import { PathFinder } from "../types";
import { AStar, AStarAdapter } from "./AStar";

/** Land, or water beside land: a tank fords rivers but not open water. */
function isDrivable(map: GameMap, tile: number): boolean {
  if (map.isImpassable(tile)) return false;
  return !map.isWater(tile) || map.isShoreline(tile);
}

/**
 * Labels the tiles a tank can drive between, so an order across the sea is
 * refused without a search that would explore the whole landmass first.
 * Relabels after any terrain write.
 */
export class LandComponents {
  private labels: Int32Array | null = null;
  private version = -1;

  constructor(private readonly gameMap: GameMap) {}

  connected(a: number, b: number): boolean {
    const labels = this.current();
    const label = this.labelNear(labels, a);
    return label !== 0 && label === this.labelNear(labels, b);
  }

  /** `tile`, or the closest drivable one beside it: a shore may halve to sea. */
  drivableNear(tile: number): number | null {
    const labels = this.current();
    if (labels[tile] !== 0) return tile;
    const map = this.gameMap;
    const x = map.x(tile);
    const y = map.y(tile);
    for (let r = 1; r <= 2; r++) {
      for (let dy = -r; dy <= r; dy++) {
        for (let dx = -r; dx <= r; dx++) {
          if (Math.max(Math.abs(dx), Math.abs(dy)) !== r) continue;
          if (!map.isValidCoord(x + dx, y + dy)) continue;
          const t = map.ref(x + dx, y + dy);
          if (labels[t] !== 0) return t;
        }
      }
    }
    return null;
  }

  private labelNear(labels: Int32Array, tile: number): number {
    const near = this.drivableNear(tile);
    return near === null ? 0 : labels[near];
  }

  private current(): Int32Array {
    const version = this.gameMap.terrainVersion();
    if (this.labels === null || this.version !== version) {
      this.labels = DebugSpan.wrap("AStar.Land:components", () => this.label());
      this.version = version;
    }
    return this.labels;
  }

  // 0 = not drivable, otherwise a component number from 1.
  private label(): Int32Array {
    const map = this.gameMap;
    const width = map.width();
    const numTiles = width * map.height();
    const labels = this.labels ?? new Int32Array(numTiles);
    const UNLABELED = -1;
    for (let t = 0; t < numTiles; t++) {
      labels[t] = isDrivable(map, t) ? UNLABELED : 0;
    }
    const queue = new Int32Array(numTiles);
    let label = 0;
    for (let seed = 0; seed < numTiles; seed++) {
      if (labels[seed] !== UNLABELED) continue;
      label++;
      labels[seed] = label;
      queue[0] = seed;
      let tail = 1;
      const visit = (tile: number) => {
        if (labels[tile] !== UNLABELED) return;
        labels[tile] = label;
        queue[tail++] = tile;
      };
      for (let head = 0; head < tail; head++) {
        const tile = queue[head];
        const x = tile % width;
        if (tile >= width) visit(tile - width);
        if (tile < numTiles - width) visit(tile + width);
        if (x !== 0) visit(tile - 1);
        if (x !== width - 1) visit(tile + 1);
      }
    }
    return labels;
  }
}

export class AStarLand implements PathFinder<number> {
  private readonly aStar: AStar;

  constructor(
    gameMap: GameMap,
    private readonly components: LandComponents,
  ) {
    this.aStar = new AStar({ adapter: new LandAdapter(gameMap) });
  }

  findPath(from: number | number[], to: number): number[] | null {
    if (Array.isArray(from)) {
      throw new Error("AStarLand does not support multiple start points");
    }
    const start = this.components.drivableNear(from);
    const goal = this.components.drivableNear(to);
    if (start === null || goal === null) return null;
    if (!this.components.connected(start, goal)) return null;
    return DebugSpan.wrap("AStar.Land:findPath", () =>
      this.aStar.findPath(start, goal),
    );
  }
}

// Straight and diagonal step costs, in fifths of a tile: 7/5 is close to √2
// and keeps priorities whole for the bucket queue.
const STRAIGHT = 5;
const DIAGONAL = 7;
/** Roughly what the terrain does to a tank's speed. */
const HIGHLAND_FACTOR = 1.5;
const MOUNTAIN_FACTOR = 2;
const FORD_FACTOR = 5;

class LandAdapter implements AStarAdapter {
  private readonly width: number;
  private readonly height: number;
  private readonly _numNodes: number;

  constructor(private readonly map: GameMap) {
    this.width = map.width();
    this.height = map.height();
    this._numNodes = this.width * this.height;
  }

  numNodes(): number {
    return this._numNodes;
  }

  maxNeighbors(): number {
    return 8;
  }

  maxPriority(): number {
    return (this.width + this.height) * DIAGONAL * FORD_FACTOR;
  }

  neighbors(node: number, buffer: Int32Array): number {
    const w = this.width;
    const x = node % w;
    let count = 0;
    const n = node >= w && isDrivable(this.map, node - w);
    const s = node < this._numNodes - w && isDrivable(this.map, node + w);
    const west = x !== 0 && isDrivable(this.map, node - 1);
    const east = x !== w - 1 && isDrivable(this.map, node + 1);
    if (n) buffer[count++] = node - w;
    if (s) buffer[count++] = node + w;
    if (west) buffer[count++] = node - 1;
    if (east) buffer[count++] = node + 1;
    // No cutting corners, so diagonals never join what LandComponents splits.
    if (n && west) count = this.diagonal(node - w - 1, buffer, count);
    if (n && east) count = this.diagonal(node - w + 1, buffer, count);
    if (s && west) count = this.diagonal(node + w - 1, buffer, count);
    if (s && east) count = this.diagonal(node + w + 1, buffer, count);
    return count;
  }

  private diagonal(to: number, buffer: Int32Array, count: number): number {
    if (!isDrivable(this.map, to)) return count;
    buffer[count] = to;
    return count + 1;
  }

  cost(from: number, to: number): number {
    const d = Math.abs(to - from);
    const base = d === 1 || d === this.width ? STRAIGHT : DIAGONAL;
    if (this.map.isWater(to)) return base * FORD_FACTOR;
    switch (this.map.terrainType(to)) {
      case TerrainType.Highland:
        return Math.floor(base * HIGHLAND_FACTOR);
      case TerrainType.Mountain:
        return base * MOUNTAIN_FACTOR;
      default:
        return base;
    }
  }

  heuristic(node: number, goal: number): number {
    const dx = Math.abs((node % this.width) - (goal % this.width));
    const dy = Math.abs(((node / this.width) | 0) - ((goal / this.width) | 0));
    const diagonal = Math.min(dx, dy);
    return DIAGONAL * diagonal + STRAIGHT * (Math.max(dx, dy) - diagonal);
  }
}
