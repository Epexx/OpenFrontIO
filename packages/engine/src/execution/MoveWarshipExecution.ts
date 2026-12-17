import { TileRef } from "@openfront/engine-api/game/GameMap";
import {
  CommandableUnits,
  UnitType,
} from "@openfront/engine-api/game/GameTypes";
import { zNum, zPlayerRef } from "@openfront/engine-lib/snapshot/SnapshotType";
import { z } from "zod";
import { Execution, Game, Player, Unit } from "../game/Game";
import { canDriveBetween } from "../pathfinding/PathFinder";
import { execSnapshotType } from "../snapshot/ExecutionSnapshot";
import type {
  ExecRecord,
  SnapshotReader,
  SnapshotWriter,
} from "../snapshot/SnapshotContext";

/**
 * Sends warships, tanks and planes to a tile. Named for the warships it was
 * written for; the intent and its stored records keep that name.
 */
export class MoveWarshipExecution implements Execution {
  constructor(
    private owner: Player,
    private unitIds: number[],
    private position: TileRef,
  ) {}

  init(mg: Game, _ticks: number): void {
    if (!mg.isValidRef(this.position)) {
      console.warn(`MoveWarshipExecution: position ${this.position} not valid`);
      return;
    }
    // Get water component of new TargetTile for connectivity check
    const newPatrolTileWaterComponent = mg.getWaterComponent(this.position);
    // Cache the unit list and build a lookup map — avoids repeated iteration
    const unitMap = new Map(
      this.owner.units(CommandableUnits.types).map((u) => [u.id(), u]),
    );
    // Deduplicate ids so each unit is only moved once
    for (const unitId of new Set(this.unitIds)) {
      const unit = unitMap.get(unitId);
      if (!unit) {
        console.warn(`MoveWarshipExecution: unit ${unitId} not found`);
        continue;
      }
      if (!unit.isActive()) {
        console.warn(`MoveWarshipExecution: unit ${unitId} is not active`);
        continue;
      }
      if (!this.canReach(mg, unit, newPatrolTileWaterComponent)) {
        continue;
      }
      unit.updateWarshipState({
        patrolTile: this.position,
      });
      unit.setTargetTile(undefined);
    }
  }

  private canReach(
    mg: Game,
    unit: Unit,
    waterComponent: number | null,
  ): boolean {
    switch (unit.type()) {
      case UnitType.Warship:
        // Not into a different water component
        return mg.hasWaterComponent(unit.tile(), waterComponent!);
      case UnitType.Tank:
        return (
          mg.isLand(this.position) &&
          !mg.isImpassable(this.position) &&
          canDriveBetween(mg, unit.tile(), this.position)
        );
      default:
        return true; // planes fly anywhere
    }
  }

  tick(_ticks: number): void {}

  isActive(): boolean {
    return false;
  }

  activeDuringSpawnPhase(): boolean {
    return false;
  }

  snapshot(w: SnapshotWriter): ExecRecord {
    return MoveWarshipExecutionSnapshot.write({
      owner: w.player(this.owner),
      unitIds: [...this.unitIds],
      position: this.position,
    });
  }

  restoreSnapshot(s: MoveWarshipState, r: SnapshotReader): void {
    this.owner = r.player(s.owner);
    this.unitIds = s.unitIds;
    this.position = s.position;
  }
}

// position is untrusted intent data (validated in init), so any number.
const MoveWarshipStateSchema = z.object({
  owner: zPlayerRef(),
  unitIds: z.array(zNum()),
  position: zNum(),
});
type MoveWarshipState = z.infer<typeof MoveWarshipStateSchema>;

export const MoveWarshipExecutionSnapshot = execSnapshotType({
  name: "MoveWarship",
  version: 1,
  schema: MoveWarshipStateSchema,
  cls: () => MoveWarshipExecution,
});
