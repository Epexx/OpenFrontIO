import { GameMap, TileRef } from "@openfront/engine-api/game/GameMap";
import { UnitType } from "@openfront/engine-api/game/GameTypes";
import {
  zInt,
  zPlayerRef,
  zRef,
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
import { execSnapshotType } from "../snapshot/ExecutionSnapshot";
import type {
  ExecRecord,
  SnapshotReader,
  SnapshotWriter,
} from "../snapshot/SnapshotContext";
import { BombExecution } from "./BombExecution";
import {
  nearestAirfield,
  runwayClear,
  speedInFormation,
} from "./utils/PlaneBase";
import { PlaneFlight, PlaneFlightSchema } from "./utils/PlaneFlight";

/** Ticks between two bombs of a stick. */
const BOMB_INTERVAL = 2;

/**
 * A bomber: flies from its airfield to the tile it is ordered to, drops a
 * stick of bombs across it, flies home to load and goes again, for as long as
 * the tile belongs to someone its owner can attack. Otherwise it waits at the
 * airfield closest to its orders.
 *
 * Its state is "patrolling" on the way out, "retreating" on the way home and
 * "docked" on the ground.
 */
export class BomberExecution implements Execution {
  private mg: Game;
  private map: GameMap;
  private plane: Unit;
  private flight: PlaneFlight;
  private bombs = 0;
  private lastBombTick = 0;
  /** The tick loading finishes, once landed. */
  private readyTick = 0;

  constructor(
    private input: (UnitParams<UnitType.Bomber> & OwnerComp) | Unit,
  ) {}

  init(mg: Game, ticks: number): void {
    this.mg = mg;
    this.map = mg.map();
    if (isUnit(this.input)) {
      this.plane = this.input;
    } else {
      const { owner, patrolTile } = this.input;
      const spawn = owner.canBuild(UnitType.Bomber, patrolTile);
      if (spawn === false) {
        console.warn(
          `Failed to build bomber for ${owner.name()} at ${patrolTile}`,
        );
        return;
      }
      this.plane = owner.buildUnit(UnitType.Bomber, spawn, { patrolTile });
    }
    this.flight = PlaneFlight.at(this.map, this.plane.tile());
    this.bombs = mg.config().bomberBombs();
    this.plane.updateWarshipState({ state: "docked" });
  }

  tick(ticks: number): void {
    if (!this.plane.isActive()) return;
    const config = this.mg.config();
    const order = this.plane.warshipState().patrolTile ?? this.plane.tile();
    const home = nearestAirfield(this.mg, this.plane, order);
    if (home === null) {
      this.plane.modifyHealth(-config.planeFuelLoss());
      if (!this.plane.isActive()) return;
    }

    const state = this.plane.warshipState().state;
    if (state === "docked") {
      this.onGround(order, home, ticks);
    } else if (state === "patrolling") {
      this.flyOut(order, ticks);
    } else {
      this.flyHome(order, home, ticks);
    }
  }

  private hasTarget(order: TileRef): boolean {
    const owner = this.mg.owner(order);
    return (
      owner.isPlayer() &&
      owner !== this.plane.owner() &&
      this.plane.owner().canAttackPlayer(owner as Player, true)
    );
  }

  private onGround(order: TileRef, home: Unit | null, ticks: number): void {
    const config = this.mg.config();
    const airfieldGone = !this.mg.hasUnitNearby(
      this.plane.tile(),
      0,
      UnitType.Airfield,
      this.plane.owner().id(),
    );
    if (!airfieldGone) this.plane.modifyHealth(config.planeRepair());
    const loaded = ticks >= this.readyTick;
    if (loaded) this.bombs = config.bomberBombs();

    const fit =
      this.plane.health() * 100 >
      this.plane.maxHealth() * config.planeRetreatHealthPercent();
    if (loaded && fit && this.hasTarget(order)) {
      if (!runwayClear(this.mg, this.plane)) return;
      this.plane.updateWarshipState({ state: "patrolling" });
      this.plane.setTargetTile(order);
    } else if (home !== null && home.tile() !== this.plane.tile()) {
      // Orders nearer another airfield, or this one was lost: move there.
      this.plane.updateWarshipState({ state: "retreating" });
    }
  }

  private flyOut(order: TileRef, ticks: number): void {
    const config = this.mg.config();
    const badlyHit =
      this.plane.health() * 100 <
      this.plane.maxHealth() * config.planeRetreatHealthPercent();
    if (this.bombs <= 0 || badlyHit || !this.hasTarget(order)) {
      this.plane.updateWarshipState({ state: "retreating" });
      this.plane.setTargetTile(undefined);
      return;
    }
    const speed = config.bomberSpeed();
    const stick = (config.bomberBombs() * BOMB_INTERVAL * speed) / 2;
    const dist = this.flight.distanceTo(this.map, order);
    const overTarget = dist <= stick + 2 || this.bombs < config.bomberBombs();
    this.plane.move(
      // Straight and level over the target, so the bombs fall in a line.
      overTarget
        ? this.flight.flyTo(this.map, order, speed, 0)
        : this.flight.flyTo(
            this.map,
            order,
            speedInFormation(this.mg, this.plane, speed),
            0.2,
          ),
    );
    if (overTarget && ticks - this.lastBombTick >= BOMB_INTERVAL) {
      this.lastBombTick = ticks;
      this.bombs--;
      this.mg.addExecution(
        new BombExecution(
          this.plane.owner(),
          this.plane.tile(),
          this.flight.ahead(this.map, 4),
        ),
      );
    }
  }

  private flyHome(order: TileRef, base: Unit | null, ticks: number): void {
    const config = this.mg.config();
    const speed = config.bomberSpeed();
    if (base === null) {
      // Nowhere to land: circle until the fuel runs out or a base is built.
      this.plane.move(this.flight.circle(this.map, order, 30, speed, 0.2));
      return;
    }
    if (this.flight.distanceTo(this.map, base.tile()) <= speed * 2) {
      this.flight.land(this.map, base.tile());
      this.plane.move(base.tile());
      this.plane.updateWarshipState({ state: "docked" });
      // A plane that only changed airfields still has its bombs.
      this.readyTick =
        this.bombs === config.bomberBombs()
          ? ticks
          : ticks + config.bomberRearmTicks();
      return;
    }
    this.plane.move(this.flight.flyTo(this.map, base.tile(), speed, 0.2));
  }

  isActive(): boolean {
    return this.plane?.isActive() ?? false;
  }

  activeDuringSpawnPhase(): boolean {
    return false;
  }

  snapshot(w: SnapshotWriter): ExecRecord {
    return BomberExecutionSnapshot.write({
      input: isUnit(this.input)
        ? { unit: w.unit(this.input) }
        : {
            owner: w.player(this.input.owner),
            patrolTile: this.input.patrolTile,
          },
      initialized: this.mg !== undefined,
      plane: this.plane === undefined ? null : w.unit(this.plane),
      flight: this.flight === undefined ? null : this.flight.getState(),
      bombs: this.bombs,
      lastBombTick: this.lastBombTick,
      readyTick: this.readyTick,
    });
  }

  restoreSnapshot(s: BomberExecutionState, r: SnapshotReader): void {
    this.input =
      "unit" in s.input
        ? r.unit(s.input.unit)
        : { owner: r.player(s.input.owner), patrolTile: s.input.patrolTile };
    if (s.initialized) {
      this.mg = r.game;
      this.map = r.game.map();
    }
    if (s.plane !== null) this.plane = r.unit(s.plane);
    if (s.flight !== null) this.flight = PlaneFlight.fromState(s.flight);
    this.bombs = s.bombs;
    this.lastBombTick = s.lastBombTick;
    this.readyTick = s.readyTick;
  }
}

const BomberExecutionStateSchema = z.object({
  /** An existing bomber, or the params to build one in init(). */
  input: z.union([
    z.object({ unit: zRef() }),
    z.object({ owner: zPlayerRef(), patrolTile: zInt() }),
  ]),
  initialized: z.boolean(),
  /** Null before init() or when the build failed, as is flight. */
  plane: zRef().nullable(),
  flight: PlaneFlightSchema.nullable(),
  bombs: zInt(),
  lastBombTick: zInt(),
  readyTick: zInt(),
});
type BomberExecutionState = z.infer<typeof BomberExecutionStateSchema>;

export const BomberExecutionSnapshot = execSnapshotType({
  name: "Bomber",
  version: 1,
  schema: BomberExecutionStateSchema,
  cls: () => BomberExecution,
});
