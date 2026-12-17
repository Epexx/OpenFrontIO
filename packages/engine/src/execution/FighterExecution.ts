import { GameMap, TileRef } from "@openfront/engine-api/game/GameMap";
import { Planes, UnitType } from "@openfront/engine-api/game/GameTypes";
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
  Unit,
  UnitParams,
} from "../game/Game";
import { execSnapshotType } from "../snapshot/ExecutionSnapshot";
import type {
  ExecRecord,
  SnapshotReader,
  SnapshotWriter,
} from "../snapshot/SnapshotContext";
import { ShellExecution } from "./ShellExecution";
import {
  isParked,
  nearestAirfield,
  runwayClear,
  speedInFormation,
} from "./utils/PlaneBase";
import { PlaneFlight, PlaneFlightSchema } from "./utils/PlaneFlight";

const TARGETS = [
  UnitType.Bomber,
  UnitType.Fighter,
  UnitType.TransportShip,
] as const;

/**
 * A fighter: circles the tile it is ordered to, and goes after enemy bombers,
 * fighters and landing boats that come near it. It flies home to the closest
 * airfield when badly hit.
 */
export class FighterExecution implements Execution {
  private mg: Game;
  private map: GameMap;
  private plane: Unit;
  private flight: PlaneFlight;
  private lastShellAttack = 0;
  private lastOrder: TileRef | undefined;

  constructor(
    private input: (UnitParams<UnitType.Fighter> & OwnerComp) | Unit,
  ) {}

  init(mg: Game, ticks: number): void {
    this.mg = mg;
    this.map = mg.map();
    if (isUnit(this.input)) {
      this.plane = this.input;
    } else {
      const { owner, patrolTile } = this.input;
      const spawn = owner.canBuild(UnitType.Fighter, patrolTile);
      if (spawn === false) {
        console.warn(
          `Failed to build fighter for ${owner.name()} at ${patrolTile}`,
        );
        return;
      }
      this.plane = owner.buildUnit(UnitType.Fighter, spawn, { patrolTile });
      this.plane.updateWarshipState({ state: "docked" });
    }
    this.flight = PlaneFlight.at(this.map, this.plane.tile());
    this.lastOrder = this.plane.warshipState().patrolTile;
  }

  tick(ticks: number): void {
    if (!this.plane.isActive()) return;
    const config = this.mg.config();
    const base = nearestAirfield(this.mg, this.plane, this.plane.tile());
    if (base === null) {
      // Nowhere left to refuel: it fights on until the tank is empty.
      this.plane.modifyHealth(-config.planeFuelLoss());
      if (!this.plane.isActive()) return;
    }

    const order = this.plane.warshipState().patrolTile;
    if (order !== this.lastOrder) {
      this.lastOrder = order;
      // A new order also calls off a retreat.
      if (this.plane.warshipState().state === "retreating") {
        this.plane.updateWarshipState({ state: "patrolling" });
      }
    }

    if (this.plane.warshipState().state === "docked") {
      if (base !== null && base.tile() === this.plane.tile()) {
        this.plane.modifyHealth(config.planeRepair());
        if (this.plane.health() < this.plane.maxHealth()) return;
        if (!runwayClear(this.mg, this.plane)) return;
      }
      this.plane.updateWarshipState({ state: "patrolling" });
    }

    const threshold =
      (this.plane.maxHealth() * config.planeRetreatHealthPercent()) / 100;
    if (
      base !== null &&
      this.plane.warshipState().state === "patrolling" &&
      this.plane.health() < threshold
    ) {
      this.plane.updateWarshipState({ state: "retreating" });
      this.plane.setTargetUnit(undefined);
    }

    if (this.plane.warshipState().state === "retreating") {
      if (base === null) {
        this.plane.updateWarshipState({ state: "patrolling" });
      } else {
        this.flyHome(base);
        return;
      }
    }

    const target = this.findTarget(order);
    this.plane.setTargetUnit(target);
    if (target !== undefined) {
      this.chase(target, ticks);
    } else {
      this.plane.move(
        this.flight.circle(
          this.map,
          order ?? this.plane.tile(),
          config.fighterPatrolRadius(),
          speedInFormation(this.mg, this.plane, config.fighterSpeed()),
          0.25,
        ),
      );
    }
  }

  private flyHome(base: Unit): void {
    const speed = this.mg.config().fighterSpeed();
    if (this.flight.distanceTo(this.map, base.tile()) <= speed * 2) {
      this.flight.land(this.map, base.tile());
      this.plane.move(base.tile());
      this.plane.updateWarshipState({ state: "docked" });
      return;
    }
    this.plane.move(this.flight.flyTo(this.map, base.tile(), speed, 0.35));
  }

  private findTarget(center: TileRef | undefined): Unit | undefined {
    if (center === undefined) return undefined;
    const me = this.plane.owner();
    let best: Unit | undefined;
    let bestScore = Infinity;
    for (const { unit } of this.mg.nearbyUnits(
      center,
      this.mg.config().fighterInterceptRange(),
      TARGETS,
    )) {
      if (
        unit.owner() === me ||
        !me.canAttackPlayer(unit.owner(), true) ||
        (Planes.has(unit.type()) && isParked(unit))
      ) {
        continue;
      }
      // Closest first; stay on the current target unless another is half as far.
      let score = this.mg.euclideanDistSquared(this.plane.tile(), unit.tile());
      if (unit === this.plane.targetUnit()) score /= 4;
      if (score < bestScore) {
        best = unit;
        bestScore = score;
      }
    }
    return best;
  }

  private chase(target: Unit, ticks: number): void {
    const config = this.mg.config();
    const dist = this.flight.distanceTo(this.map, target.tile());
    this.plane.move(
      // Too close to turn inside the target: fly past and come around.
      dist < 6
        ? this.flight.circle(
            this.map,
            target.tile(),
            12,
            config.fighterSpeed(),
            0.15,
          )
        : this.flight.flyTo(
            this.map,
            target.tile(),
            config.fighterSpeed(),
            0.35,
          ),
    );
    if (
      dist <= config.fighterGunRange() &&
      ticks - this.lastShellAttack >= config.fighterShellAttackRate()
    ) {
      this.lastShellAttack = ticks;
      this.plane.updateWarshipState({ isInCombat: true });
      this.mg.addExecution(
        new ShellExecution(
          this.plane.tile(),
          this.plane.owner(),
          this.plane,
          target,
        ),
      );
    }
  }

  isActive(): boolean {
    return this.plane?.isActive() ?? false;
  }

  activeDuringSpawnPhase(): boolean {
    return false;
  }

  snapshot(w: SnapshotWriter): ExecRecord {
    return FighterExecutionSnapshot.write({
      input: isUnit(this.input)
        ? { unit: w.unit(this.input) }
        : {
            owner: w.player(this.input.owner),
            patrolTile: this.input.patrolTile,
          },
      initialized: this.mg !== undefined,
      plane: this.plane === undefined ? null : w.unit(this.plane),
      flight: this.flight === undefined ? null : this.flight.getState(),
      lastShellAttack: this.lastShellAttack,
      lastOrder: this.lastOrder,
    });
  }

  restoreSnapshot(s: FighterExecutionState, r: SnapshotReader): void {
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
    this.lastShellAttack = s.lastShellAttack;
    this.lastOrder = s.lastOrder;
  }
}

const FighterExecutionStateSchema = z.object({
  /** An existing fighter, or the params to build one in init(). */
  input: z.union([
    z.object({ unit: zRef() }),
    z.object({ owner: zPlayerRef(), patrolTile: zInt() }),
  ]),
  initialized: z.boolean(),
  /** Null before init() or when the build failed, as is flight. */
  plane: zRef().nullable(),
  flight: PlaneFlightSchema.nullable(),
  lastShellAttack: zInt(),
  lastOrder: zInt().optional(),
});
type FighterExecutionState = z.infer<typeof FighterExecutionStateSchema>;

export const FighterExecutionSnapshot = execSnapshotType({
  name: "Fighter",
  version: 1,
  schema: FighterExecutionStateSchema,
  cls: () => FighterExecution,
});
