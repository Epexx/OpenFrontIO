import { GameMap, TileRef } from "@openfront/engine-api/game/GameMap";
import { PlayerType, UnitType } from "@openfront/engine-api/game/GameTypes";
import {
  zInt,
  zPlayerRef,
  zRef,
  zTile,
} from "@openfront/engine-lib/snapshot/SnapshotType";
import { z } from "zod";
import {
  Execution,
  Game,
  isUnit,
  OwnerComp,
  Player,
  Unit,
  UnitParams,
} from "../game/Game";
import { PathFinding } from "../pathfinding/PathFinder";
import { PathStatus, SteppingPathFinder } from "../pathfinding/types";
import { execSnapshotType } from "../snapshot/ExecutionSnapshot";
import {
  restoreLandPathFinder,
  TileStepperSchema,
  tileStepperState,
} from "../snapshot/PathfinderSnapshots";
import type {
  ExecRecord,
  SnapshotReader,
  SnapshotWriter,
} from "../snapshot/SnapshotContext";
import { conquerRemains, INSTANT_CONQUEST_TILES } from "./AttackExecution";
import { ShellExecution } from "./ShellExecution";

/** Ticks without firing or being hit before a tank counts as out of combat. */
const REPAIR_DELAY = 50;

const TANK_TARGETS = [
  UnitType.Tank,
  UnitType.TransportShip,
  UnitType.DefensePost,
] as const;

// Spots around a rally point, for tanks sent to the same tile: rings of 7-tile
// steps, so sprites don't stack.
const FORMATION: readonly (readonly [number, number])[] = [
  [0, 0],
  [7, 0],
  [-7, 0],
  [0, 7],
  [0, -7],
  [7, 7],
  [-7, -7],
  [7, -7],
  [-7, 7],
  [14, 0],
  [-14, 0],
  [0, 14],
  [0, -14],
];

/** Tile offsets inside a tank's capture radius, closest first. */
function captureOffsets(radius: number): [number, number][] {
  const offsets: [number, number][] = [];
  for (let dy = -radius; dy <= radius; dy++) {
    for (let dx = -radius; dx <= radius; dx++) {
      if (dx * dx + dy * dy <= radius * radius + 1) offsets.push([dx, dy]);
    }
  }
  const dist = ([x, y]: [number, number]) => x * x + y * y;
  return offsets.sort((a, b) => dist(a) - dist(b));
}

/**
 * A tank: drives overland to the tile it is ordered to and holds there. Sent
 * into another player's land it takes the tiles it passes over, which costs it
 * health by how densely that player's troops stand, and it shells enemy tanks,
 * landing boats and defense posts on the way.
 */
export class TankExecution implements Execution {
  private mg: Game;
  private map: GameMap;
  private tank: Unit;
  private pathfinder: SteppingPathFinder<TileRef>;
  private offsets: [number, number][];

  /** The order being carried out (the unit's patrolTile when last read). */
  private order: TileRef | undefined;
  /** Where this tank goes for it: the ordered tile or a spot beside it. */
  private destination: TileRef | null = null;
  /** The player whose land the order is in; the tank takes nobody else's. */
  private enemy: Player | null = null;
  private lastMoveTick = 0;
  private lastShellAttack = 0;
  private lastCombatTick = -REPAIR_DELAY;

  constructor(private input: (UnitParams<UnitType.Tank> & OwnerComp) | Unit) {}

  init(mg: Game, ticks: number): void {
    this.mg = mg;
    this.map = mg.map();
    this.pathfinder = PathFinding.Land(mg);
    this.offsets = captureOffsets(mg.config().tankCaptureRadius());
    if (isUnit(this.input)) {
      this.tank = this.input;
      return;
    }
    const { owner, patrolTile } = this.input;
    const spawn = owner.canBuild(UnitType.Tank, patrolTile);
    if (spawn === false) {
      console.warn(`Failed to build tank for ${owner.name()} at ${patrolTile}`);
      return;
    }
    this.tank = owner.buildUnit(UnitType.Tank, spawn, { patrolTile });
  }

  tick(ticks: number): void {
    if (!this.tank.isActive()) return;
    const order = this.tank.warshipState().patrolTile;
    if (order !== this.order) this.takeOrder(order);

    this.repair(ticks);
    this.shoot(ticks);
    this.drive(ticks);
  }

  private takeOrder(order: TileRef | undefined): void {
    this.order = order;
    this.enemy = null;
    this.destination = null;
    if (order === undefined || !this.mg.isValidRef(order)) return;
    const target = this.mg.owner(order);
    if (target.isPlayer() && target !== this.tank.owner()) {
      this.enemy = target as Player;
    }
    this.destination = this.formationTile(order);
    this.tank.setTargetTile(this.destination);
  }

  private formationTile(order: TileRef): TileRef {
    let rank = 0;
    for (const other of this.tank.owner().units(UnitType.Tank)) {
      if (
        other.id() < this.tank.id() &&
        other.warshipState().patrolTile === order
      ) {
        rank++;
      }
    }
    const [dx, dy] = FORMATION[rank % FORMATION.length];
    const x = this.map.x(order) + dx;
    const y = this.map.y(order) + dy;
    if (!this.map.isValidCoord(x, y)) return order;
    const tile = this.map.ref(x, y);
    return this.map.isLand(tile) &&
      !this.map.isImpassable(tile) &&
      this.map.ownerID(tile) === this.map.ownerID(order)
      ? tile
      : order;
  }

  private canFight(player: Player): boolean {
    return this.tank.owner().canAttackPlayer(player, true);
  }

  private repair(ticks: number): void {
    const config = this.mg.config();
    if (
      ticks - this.lastCombatTick < REPAIR_DELAY ||
      this.tank.health() >= this.tank.maxHealth() ||
      this.mg.owner(this.tank.tile()) !== this.tank.owner()
    ) {
      return;
    }
    if (
      this.mg.hasUnitNearby(
        this.tank.tile(),
        config.tankRepairRange(),
        UnitType.Factory,
        this.tank.owner().id(),
      )
    ) {
      this.tank.modifyHealth(config.tankRepair());
    }
  }

  private shoot(ticks: number): void {
    const config = this.mg.config();
    if (ticks - this.lastShellAttack < config.tankShellAttackRate()) return;
    const target = this.findTarget();
    this.tank.setTargetUnit(target);
    if (target === undefined) return;
    this.lastShellAttack = ticks;
    this.lastCombatTick = ticks;
    this.tank.updateWarshipState({ isInCombat: true });
    this.mg.addExecution(
      new ShellExecution(
        this.tank.tile(),
        this.tank.owner(),
        this.tank,
        target,
      ),
    );
  }

  private findTarget(): Unit | undefined {
    let best: Unit | undefined;
    let bestRank = Infinity;
    let bestDist = Infinity;
    for (const { unit, distSquared } of this.mg.nearbyUnits(
      this.tank.tile(),
      this.mg.config().tankTargettingRange(),
      TANK_TARGETS,
    )) {
      if (
        unit.owner() === this.tank.owner() ||
        !this.canFight(unit.owner()) ||
        // A post is only a target on the way into its owner's land: tanks
        // parked at a quiet border don't open fire on it.
        (unit.type() === UnitType.DefensePost && unit.owner() !== this.enemy)
      ) {
        continue;
      }
      const rank = TANK_TARGETS.indexOf(
        unit.type() as (typeof TANK_TARGETS)[number],
      );
      if (rank < bestRank || (rank === bestRank && distSquared < bestDist)) {
        best = unit;
        bestRank = rank;
        bestDist = distSquared;
      }
    }
    return best;
  }

  private drive(ticks: number): void {
    if (this.destination === null) return;
    const tile = this.tank.tile();
    if (tile === this.destination) {
      this.destination = null;
      this.tank.setTargetTile(undefined);
      this.tank.touch();
      return;
    }
    const atHome = this.mg.owner(tile) === this.tank.owner();
    const pace = this.mg
      .config()
      .tankTicksPerTile(this.map.terrainType(tile), atHome);
    if (ticks - this.lastMoveTick < pace) return;
    this.lastMoveTick = ticks;

    const step = this.pathfinder.next(tile, this.destination);
    if (step.status === PathStatus.NOT_FOUND) {
      this.destination = null;
      this.tank.setTargetTile(undefined);
      return;
    }
    this.tank.move(step.node);
    this.captureAround(step.node, ticks);
  }

  /** Takes wilderness and the enemy's tiles around the tank, for its health. */
  private captureAround(center: TileRef, ticks: number): void {
    const me = this.tank.owner();
    const enemy =
      this.enemy !== null && this.enemy.isAlive() && this.canFight(this.enemy)
        ? this.enemy
        : null;
    // Only an order into someone else's land or the wilderness takes tiles.
    const orderOwner = this.mg.owner(this.order!);
    if (enemy === null && orderOwner.isPlayer() && orderOwner !== me) return;

    const config = this.mg.config();
    const cx = this.map.x(center);
    const cy = this.map.y(center);
    const perTile =
      enemy === null
        ? 0
        : enemy.type() === PlayerType.Bot
          ? 1
          : config.tankDamagePerTile(
              enemy,
              this.mg.hasUnitNearby(
                center,
                config.defensePostRange(),
                UnitType.DefensePost,
                enemy.id(),
              ),
            );
    let damage = 0;
    for (const [dx, dy] of this.offsets) {
      if (!this.map.isValidCoord(cx + dx, cy + dy)) continue;
      const t = this.map.ref(cx + dx, cy + dy);
      if (!this.map.isLand(t) || this.map.isImpassable(t)) continue;
      const ownerID = this.map.ownerID(t);
      if (ownerID === me.smallID()) continue;
      const fromEnemy = enemy !== null && ownerID === enemy.smallID();
      if (!fromEnemy && (ownerID !== 0 || this.map.hasFallout(t))) continue;
      if (!this.touchesOwnLand(t, me)) continue;
      if (fromEnemy) {
        enemy.removeTroops(enemy.troops() / enemy.numTilesOwned());
        damage += perTile;
      }
      me.conquer(t);
      if (fromEnemy && enemy.numTilesOwned() < INSTANT_CONQUEST_TILES) {
        conquerRemains(this.mg, me, enemy);
        break;
      }
    }
    if (damage > 0) {
      this.lastCombatTick = ticks;
      this.tank.updateWarshipState({ isInCombat: true });
      this.tank.modifyHealth(-damage, enemy!);
    }
  }

  // Captures stay joined to the owner's land, as an attack's do: a tank that
  // crossed an ally's or a river leaves no islands behind.
  private touchesOwnLand(tile: TileRef, me: Player): boolean {
    let touches = false;
    this.map.forEachNeighbor(tile, (n) => {
      if (this.map.ownerID(n) === me.smallID()) touches = true;
    });
    return touches;
  }

  isActive(): boolean {
    return this.tank?.isActive() ?? false;
  }

  activeDuringSpawnPhase(): boolean {
    return false;
  }

  snapshot(w: SnapshotWriter): ExecRecord {
    return TankExecutionSnapshot.write({
      input: isUnit(this.input)
        ? { unit: w.unit(this.input) }
        : {
            owner: w.player(this.input.owner),
            patrolTile: this.input.patrolTile,
          },
      tank: this.tank === undefined ? null : w.unit(this.tank),
      pathfinder:
        this.mg === undefined ? null : tileStepperState(this.pathfinder),
      order: this.order,
      destination: this.destination,
      enemy: w.playerOrNull(this.enemy),
      lastMoveTick: this.lastMoveTick,
      lastShellAttack: this.lastShellAttack,
      lastCombatTick: this.lastCombatTick,
    });
  }

  restoreSnapshot(s: TankExecutionState, r: SnapshotReader): void {
    this.input =
      "unit" in s.input
        ? r.unit(s.input.unit)
        : { owner: r.player(s.input.owner), patrolTile: s.input.patrolTile };
    if (s.pathfinder !== null) {
      this.mg = r.game;
      this.map = r.game.map();
      this.pathfinder = restoreLandPathFinder(r.game, s.pathfinder);
      this.offsets = captureOffsets(r.game.config().tankCaptureRadius());
    }
    if (s.tank !== null) this.tank = r.unit(s.tank);
    this.order = s.order;
    this.destination = s.destination;
    this.enemy = r.playerOrNull(s.enemy);
    this.lastMoveTick = s.lastMoveTick;
    this.lastShellAttack = s.lastShellAttack;
    this.lastCombatTick = s.lastCombatTick;
  }
}

const TankExecutionStateSchema = z.object({
  /** An existing tank, or the params to build one in init(). */
  input: z.union([
    z.object({ unit: zRef() }),
    z.object({ owner: zPlayerRef(), patrolTile: zInt() }),
  ]),
  /** Null before init() or when the build failed. */
  tank: zRef().nullable(),
  /** Null before init(). */
  pathfinder: TileStepperSchema.nullable(),
  order: zTile().optional(),
  destination: zTile().nullable(),
  enemy: zPlayerRef().nullable(),
  lastMoveTick: zInt(),
  lastShellAttack: zInt(),
  lastCombatTick: zInt(),
});
type TankExecutionState = z.infer<typeof TankExecutionStateSchema>;

export const TankExecutionSnapshot = execSnapshotType({
  name: "Tank",
  version: 1,
  schema: TankExecutionStateSchema,
  cls: () => TankExecution,
});
