import { GameMap, TileRef } from "@openfront/engine-api/game/GameMap";
import {
  Planes,
  PlayerType,
  UnitType,
} from "@openfront/engine-api/game/GameTypes";
import {
  zInt,
  zPlayerRef,
  zRef,
  zTile,
} from "@openfront/engine-lib/snapshot/SnapshotType";
import { z } from "zod";
import { Execution, Game, Player, Unit } from "../game/Game";
import { execSnapshotType } from "../snapshot/ExecutionSnapshot";
import type {
  ExecRecord,
  SnapshotReader,
  SnapshotWriter,
} from "../snapshot/SnapshotContext";
import { isParked } from "./utils/PlaneBase";

/** Ticks a bomb falls for. */
const FALL_TICKS = 5;

/** What one bomb does to how the bombed player feels about the bomber. */
const RELATION_PER_BOMB = -10;

const HIT_UNITS = [
  UnitType.Tank,
  UnitType.Warship,
  UnitType.DefensePost,
  UnitType.TransportShip,
  ...Planes.types,
] as const;

/**
 * One conventional bomb: falls from a bomber, then kills troops of the enemies
 * whose land it lands in and damages their units there. It takes no land,
 * leaves no fallout and spares buildings other than defense posts.
 */
export class BombExecution implements Execution {
  private active = true;
  private mg: Game;
  private map: GameMap;
  private bomb: Unit | undefined;
  private age = 0;

  constructor(
    private owner: Player,
    private from: TileRef,
    private target: TileRef,
  ) {}

  init(mg: Game, ticks: number): void {
    this.mg = mg;
    this.map = mg.map();
  }

  tick(ticks: number): void {
    if (this.bomb === undefined) {
      this.bomb = this.owner.buildUnit(UnitType.Bomb, this.from, {});
      this.bomb.setTargetTile(this.target);
      return;
    }
    if (!this.bomb.isActive()) {
      this.active = false;
      return;
    }
    this.age++;
    if (this.age < FALL_TICKS) {
      this.bomb.move(this.tileAt(this.age));
      return;
    }
    this.bomb.move(this.target);
    this.explode();
    this.bomb.setReachedTarget();
    this.bomb.delete(false);
    this.active = false;
  }

  private tileAt(age: number): TileRef {
    const at = (a: number, b: number) =>
      Math.round(a + ((b - a) * age) / FALL_TICKS);
    return this.map.ref(
      at(this.map.x(this.from), this.map.x(this.target)),
      at(this.map.y(this.from), this.map.y(this.target)),
    );
  }

  private canHit(player: Player): boolean {
    return player !== this.owner && this.owner.canAttackPlayer(player, true);
  }

  private explode(): void {
    const config = this.mg.config();
    const radius = config.bombRadius();

    const tilesHit = new Map<Player, number>();
    this.map.forEachTileInCircle(this.target, radius, (t) => {
      const owner = this.mg.owner(t);
      if (!owner.isPlayer()) return;
      const player = owner as Player;
      tilesHit.set(player, (tilesHit.get(player) ?? 0) + 1);
    });
    for (const [player, tiles] of tilesHit) {
      if (!this.canHit(player)) continue;
      player.removeTroops(config.bombTroopDeaths(player, tiles));
      if (player.type() !== PlayerType.Bot) {
        player.updateRelation(this.owner, RELATION_PER_BOMB);
      }
    }

    for (const { unit } of this.mg.nearbyUnits(
      this.target,
      radius,
      HIT_UNITS,
    )) {
      if (!unit.isActive() || !this.canHit(unit.owner())) continue;
      if (Planes.has(unit.type()) && !isParked(unit)) continue;
      unit.modifyHealth(-config.bombUnitDamage(), this.owner);
    }
  }

  isActive(): boolean {
    return this.active;
  }

  activeDuringSpawnPhase(): boolean {
    return false;
  }

  snapshot(w: SnapshotWriter): ExecRecord {
    return BombExecutionSnapshot.write({
      active: this.active,
      initialized: this.mg !== undefined,
      owner: w.player(this.owner),
      from: this.from,
      target: this.target,
      bomb: this.bomb === undefined ? null : w.unit(this.bomb),
      age: this.age,
    });
  }

  restoreSnapshot(s: BombExecutionState, r: SnapshotReader): void {
    this.active = s.active;
    if (s.initialized) {
      this.mg = r.game;
      this.map = r.game.map();
    }
    this.owner = r.player(s.owner);
    this.from = s.from;
    this.target = s.target;
    if (s.bomb !== null) this.bomb = r.unit(s.bomb);
    this.age = s.age;
  }
}

const BombExecutionStateSchema = z.object({
  active: z.boolean(),
  initialized: z.boolean(),
  owner: zPlayerRef(),
  from: zTile(),
  target: zTile(),
  bomb: zRef().nullable(),
  age: zInt(),
});
type BombExecutionState = z.infer<typeof BombExecutionStateSchema>;

export const BombExecutionSnapshot = execSnapshotType({
  name: "Bomb",
  version: 1,
  schema: BombExecutionStateSchema,
  cls: () => BombExecution,
});
