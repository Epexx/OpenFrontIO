import { TileRef } from "@openfront/engine-api/game/GameMap";
import { UnitType } from "@openfront/engine-api/game/GameTypes";
import { findClosestBy } from "@openfront/engine-lib/Util";
import { Game, Unit } from "../../game/Game";

/** The finished airfield of the plane's owner closest to `tile`. */
export function nearestAirfield(
  mg: Game,
  plane: Unit,
  tile: TileRef,
): Unit | null {
  return findClosestBy(
    plane.owner().units(UnitType.Airfield),
    (a) => mg.euclideanDistSquared(a.tile(), tile),
    (a) => a.isActive() && !a.isUnderConstruction(),
  );
}

/** Enemy planes on the ground are only hit by bombs, never shot at. */
export function isParked(plane: Unit): boolean {
  return plane.warshipState().state === "docked";
}

/** Tiles planes of one kind and owner keep between them. */
const SPACING = 11;

/** The owner's other planes of this kind in the air close to it. */
function flyingClose(mg: Game, plane: Unit): Unit[] {
  return mg
    .nearbyUnits(plane.tile(), SPACING, plane.type())
    .map(({ unit }) => unit)
    .filter((u) => u !== plane && u.owner() === plane.owner() && !isParked(u));
}

/**
 * Whether a parked plane can take off. Planes leave one by one: sent off
 * together they would fly on top of each other and look like one.
 */
export function runwayClear(mg: Game, plane: Unit): boolean {
  return flyingClose(mg, plane).length === 0;
}

/** `speed`, or less for a plane right behind or on top of an older one. */
export function speedInFormation(mg: Game, plane: Unit, speed: number): number {
  const crowded = flyingClose(mg, plane).some((u) => u.id() < plane.id());
  return crowded ? speed * 0.6 : speed;
}
