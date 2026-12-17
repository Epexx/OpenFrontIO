/**
 * Pure (no WebGL) helpers that turn the `settings.fx` slice into per-spawn
 * FX parameters. Kept out of the passes so they can be unit-tested.
 */

import type { DeadUnitFx } from "../../../types";
import {
  STRUCTURE_TYPES,
  UT_ATOM_BOMB,
  UT_BOMB,
  UT_BOMBER,
  UT_FIGHTER,
  UT_HYDROGEN_BOMB,
  UT_MIRV_WARHEAD,
  UT_SAM_MISSILE,
  UT_SHELL,
  UT_TANK,
  UT_TRAIN,
  UT_WARSHIP,
} from "../../../types";
import type { RenderSettings } from "../../RenderSettings";

/**
 * Visual explosion radius (shockwave / debris scatter — not the gameplay
 * damage radius) for a detonating unit type, or undefined for non-nukes.
 */
export function nukeExplosionRadius(
  fx: RenderSettings["fx"],
  unitType: string,
): number | undefined {
  switch (unitType) {
    case UT_ATOM_BOMB:
      return fx.nukeRadiusAtom;
    case UT_HYDROGEN_BOMB:
      return fx.nukeRadiusHydro;
    case UT_MIRV_WARHEAD:
      return fx.nukeRadiusMirv;
    default:
      return undefined;
  }
}

export interface Blast {
  /** World tiles. */
  radius: number;
  durationMs: number;
  /** 0 = a clean flash of fire, 1 = thick smoke. */
  smoke: number;
}

/** A nuke's fireball, as a share of its visual explosion radius. */
const NUKE_FIREBALL = 0.45;
/** Smaller for warheads: hundreds land side by side. */
const WARHEAD_FIREBALL = 0.25;

/** How a dead unit goes up, or null for units that just vanish. */
export function blastFor(
  fx: RenderSettings["fx"],
  unit: Pick<DeadUnitFx, "unitType" | "reachedTarget">,
): Blast | null {
  const type = unit.unitType;
  const nukeRadius = nukeExplosionRadius(fx, type);
  if (nukeRadius !== undefined) {
    if (!unit.reachedTarget) return { radius: 12, durationMs: 900, smoke: 0.6 };
    return type === UT_MIRV_WARHEAD
      ? { radius: nukeRadius * WARHEAD_FIREBALL, durationMs: 1400, smoke: 0.8 }
      : { radius: nukeRadius * NUKE_FIREBALL, durationMs: 2800, smoke: 1 };
  }
  if (STRUCTURE_TYPES.has(type)) {
    return { radius: 8, durationMs: 1400, smoke: 1 };
  }
  switch (type) {
    case UT_WARSHIP:
      return { radius: 8, durationMs: 1200, smoke: 1 };
    case UT_TANK:
    case UT_FIGHTER:
      return { radius: 6, durationMs: 1200, smoke: 1 };
    case UT_BOMBER:
      return { radius: 8, durationMs: 1400, smoke: 1 };
    case UT_BOMB:
      return unit.reachedTarget
        ? { radius: 6, durationMs: 1100, smoke: 0.9 }
        : null;
    case UT_SAM_MISSILE:
      return unit.reachedTarget
        ? { radius: 4, durationMs: 700, smoke: 0.6 }
        : null;
    case UT_SHELL:
      return unit.reachedTarget
        ? { radius: 2.2, durationMs: 450, smoke: 0.4 }
        : null;
    case UT_TRAIN:
      // Trains that arrive are gone too
      return unit.reachedTarget
        ? null
        : { radius: 3, durationMs: 700, smoke: 0.8 };
    default:
      return null;
  }
}
