import { TileRef } from "@openfront/engine-api/game/GameMap";
import {
  Difficulty,
  Gold,
  Planes,
  UnitType,
} from "@openfront/engine-api/game/GameTypes";
import { PseudoRandom } from "@openfront/engine-lib/PseudoRandom";
import {
  readVersioned,
  snapshotType,
  Versioned,
  zRandom,
} from "@openfront/engine-lib/snapshot/SnapshotType";
import { findClosestBy } from "@openfront/engine-lib/Util";
import { z } from "zod";
import { Game, Player, Unit } from "../../game/Game";
import type {
  SnapshotReader,
  SnapshotWriter,
} from "../../snapshot/SnapshotContext";
import { ConstructionExecution } from "../ConstructionExecution";
import { MoveWarshipExecution } from "../MoveWarshipExecution";
import { NukeFund, randTerritoryTileArray } from "./NationUtils";

/** Most tanks a nation keeps, keyed by difficulty */
const MAX_TANKS: Record<Difficulty, number> = {
  [Difficulty.Easy]: 1,
  [Difficulty.Medium]: 2,
  [Difficulty.Hard]: 4,
  [Difficulty.Impossible]: 6,
};

/** Most planes a nation keeps, keyed by difficulty */
const MAX_PLANES: Record<Difficulty, number> = {
  [Difficulty.Easy]: 1,
  [Difficulty.Medium]: 2,
  [Difficulty.Hard]: 4,
  [Difficulty.Impossible]: 6,
};

/** City levels a nation wants before it spends on an airfield */
const CITIES_BEFORE_AIRFIELD = 3;

/** Gold a nation needs, in multiples of the price, before it buys a unit: cities and nukes come first */
const SPARE_GOLD_FACTOR = 2n;

/** Health percent below which a tank is called back to a factory */
const TANK_RECALL_HEALTH = 40;

/**
 * Buys and commands a nation's tanks, fighters and bombers: tanks and bombers
 * go at whoever the nation is at war with, fighters cover its cities.
 */
export class NationArmyBehavior {
  /**
   * @param random - its own generator, not the nation's shared one: drawing
   *   from that would change every other decision the nation makes.
   */
  constructor(
    private random: PseudoRandom,
    private game: Game,
    private player: Player,
    private nukeFund: NukeFund,
  ) {}

  snapshot(w: SnapshotWriter): Versioned {
    return w.versioned(NationArmyBehaviorSnapshot, {
      random: w.random(this.random),
    });
  }

  /** Fills a prototype-only shell; only assigns (see README). */
  restoreSnapshot(
    raw: unknown,
    r: SnapshotReader,
    player: Player,
    nukeFund: NukeFund,
  ): void {
    const s = readVersioned(NationArmyBehaviorSnapshot, raw);
    this.random = r.random(s.random);
    this.game = r.game;
    this.player = player;
    this.nukeFund = nukeFund;
  }

  act(): void {
    const enemy = this.findEnemy();
    this.commandTanks(enemy);
    this.commandPlanes(enemy);
    // At most one purchase at a time, and not on every turn.
    if (!this.random.chance(3)) return;
    if (enemy !== null && this.maybeBuildTank(enemy)) return;
    if (this.maybeBuildAirfield()) return;
    this.maybeBuildPlane(enemy);
  }

  /** Whoever the nation is fighting: the target of its biggest attack, else its biggest attacker. */
  private findEnemy(): Player | null {
    let enemy: Player | null = null;
    let most = 0;
    for (const attack of this.player.outgoingAttacks()) {
      const target = attack.target();
      if (target.isPlayer() && attack.troops() > most) {
        enemy = target as Player;
        most = attack.troops();
      }
    }
    if (enemy === null) {
      for (const attack of this.player.incomingAttacks()) {
        if (attack.troops() > most) {
          enemy = attack.attacker();
          most = attack.troops();
        }
      }
    }
    return enemy !== null && this.player.canAttackPlayer(enemy, true)
      ? enemy
      : null;
  }

  private commandTanks(enemy: Player | null): void {
    for (const tank of this.player.units(UnitType.Tank)) {
      if (tank.health() * 100 < tank.maxHealth() * TANK_RECALL_HEALTH) {
        const factory = findClosestBy(
          this.player.units(UnitType.Factory),
          (f) => this.game.manhattanDist(f.tile(), tank.tile()),
        );
        if (factory !== null) this.order(tank, factory.tile());
        continue;
      }
      // Still on the way to its last orders
      if (tank.targetTile() !== undefined || enemy === null) continue;
      const goal = this.enemyTile(enemy, tank.tile());
      if (goal !== null) this.order(tank, goal);
    }
  }

  private commandPlanes(enemy: Player | null): void {
    if (enemy === null) return;
    for (const bomber of this.player.units(UnitType.Bomber)) {
      const target = bomber.warshipState().patrolTile;
      const worthBombing =
        target !== undefined && this.game.owner(target) === enemy;
      if (worthBombing && !this.random.chance(4)) continue;
      const goal = this.bombingTarget(enemy, bomber.tile());
      if (goal !== null) this.order(bomber, goal);
    }
  }

  private bombingTarget(enemy: Player, from: TileRef): TileRef | null {
    const post = findClosestBy(enemy.units(UnitType.DefensePost), (p) =>
      this.game.euclideanDistSquared(p.tile(), from),
    );
    return post?.tile() ?? this.enemyTile(enemy, from);
  }

  /** The closest of a few random tiles of the enemy's. */
  private enemyTile(enemy: Player, from: TileRef): TileRef | null {
    return findClosestBy(
      randTerritoryTileArray(this.random, this.game, enemy, 6),
      (t) => this.game.euclideanDistSquared(t, from),
    );
  }

  private order(unit: Unit, tile: TileRef): void {
    if (unit.warshipState().patrolTile === tile) return;
    this.game.addExecution(
      new MoveWarshipExecution(this.player, [unit.id()], tile),
    );
  }

  private maybeBuildTank(enemy: Player): boolean {
    const factory = this.player.units(UnitType.Factory)[0];
    if (
      factory === undefined ||
      this.player.units(UnitType.Tank).length >= MAX_TANKS[this.difficulty()] ||
      !this.canSpare(UnitType.Tank)
    ) {
      return false;
    }
    const goal = this.enemyTile(enemy, factory.tile());
    return goal !== null && this.build(UnitType.Tank, goal);
  }

  private maybeBuildAirfield(): boolean {
    if (
      this.player.unitsOwned(UnitType.Airfield) > 0 ||
      this.player.unitsOwned(UnitType.City) < CITIES_BEFORE_AIRFIELD ||
      !this.canSpare(UnitType.Airfield)
    ) {
      return false;
    }
    for (const tile of randTerritoryTileArray(
      this.random,
      this.game,
      this.player,
      10,
    )) {
      if (this.build(UnitType.Airfield, tile)) return true;
    }
    return false;
  }

  private maybeBuildPlane(enemy: Player | null): boolean {
    const fighters = this.player.units(UnitType.Fighter).length;
    const bombers = this.player.units(UnitType.Bomber).length;
    if (
      this.player.units(UnitType.Airfield).length === 0 ||
      fighters + bombers >= MAX_PLANES[this.difficulty()]
    ) {
      return false;
    }
    if (this.isBombed()) {
      if (fighters <= bombers && this.buildFighter()) return true;
    }
    if (enemy !== null && bombers <= fighters) {
      const airfield = this.player.units(UnitType.Airfield)[0];
      const goal = this.bombingTarget(enemy, airfield.tile());
      return (
        goal !== null &&
        this.canSpare(UnitType.Bomber) &&
        this.build(UnitType.Bomber, goal)
      );
    }
    return bombers > fighters && this.buildFighter();
  }

  /** Whether anyone the nation isn't friends with flies planes. */
  private isBombed(): boolean {
    return this.game
      .units(Planes.types)
      .some((plane) => this.player.canAttackPlayer(plane.owner(), true));
  }

  private buildFighter(): boolean {
    const cities = this.player.units(UnitType.City);
    if (cities.length === 0 || !this.canSpare(UnitType.Fighter)) return false;
    const city = this.random.randElement([...cities]);
    return this.build(UnitType.Fighter, city.tile());
  }

  private build(type: UnitType, tile: TileRef): boolean {
    if (this.player.canBuild(type, tile) === false) return false;
    this.game.addExecution(new ConstructionExecution(this.player, type, tile));
    return true;
  }

  private canSpare(type: UnitType): boolean {
    if (this.game.config().isUnitDisabled(type)) return false;
    const price: Gold = this.game.unitInfo(type).cost(this.game, this.player);
    const spare = this.player.gold() - this.nukeFund.nukeFund();
    return spare >= price * SPARE_GOLD_FACTOR;
  }

  private difficulty(): Difficulty {
    return this.game.config().gameConfig().difficulty;
  }
}

export const NationArmyBehaviorSnapshot = snapshotType({
  name: "NationArmyBehavior",
  version: 1,
  schema: z.object({ random: zRandom() }),
});
