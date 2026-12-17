import { describe, expect, test } from "vitest";
import {
  blastFor,
  nukeExplosionRadius,
} from "../src/client/render/gl/passes/fx-pass/FxSettings";
import { createRenderSettings } from "../src/client/render/gl/RenderSettings";
import {
  UT_ATOM_BOMB,
  UT_BOMB,
  UT_BOMBER,
  UT_CITY,
  UT_HYDROGEN_BOMB,
  UT_MIRV_WARHEAD,
  UT_SHELL,
  UT_TANK,
  UT_TRADE_SHIP,
  UT_TRAIN,
  UT_WARSHIP,
} from "../src/client/render/types";

describe("nukeExplosionRadius", () => {
  test("reads the per-bomb radius from settings", () => {
    const fx = createRenderSettings().fx;
    fx.nukeRadiusAtom = 11;
    fx.nukeRadiusHydro = 22;
    fx.nukeRadiusMirv = 33;
    expect(nukeExplosionRadius(fx, UT_ATOM_BOMB)).toBe(11);
    expect(nukeExplosionRadius(fx, UT_HYDROGEN_BOMB)).toBe(22);
    expect(nukeExplosionRadius(fx, UT_MIRV_WARHEAD)).toBe(33);
  });

  test("is undefined for non-nuke units", () => {
    expect(nukeExplosionRadius(createRenderSettings().fx, UT_WARSHIP)).toBe(
      undefined,
    );
  });
});

describe("blastFor", () => {
  const fx = createRenderSettings().fx;
  const radius = (unitType: string, reachedTarget: boolean) =>
    blastFor(fx, { unitType, reachedTarget })?.radius ?? 0;

  test("bigger bombs make bigger fireballs, inside their blast radius", () => {
    expect(radius(UT_HYDROGEN_BOMB, true)).toBeGreaterThan(
      radius(UT_ATOM_BOMB, true),
    );
    expect(radius(UT_ATOM_BOMB, true)).toBeGreaterThan(
      radius(UT_MIRV_WARHEAD, true),
    );
    expect(radius(UT_HYDROGEN_BOMB, true)).toBeLessThan(fx.nukeRadiusHydro);
    // Shot down, they all burst alike
    expect(radius(UT_HYDROGEN_BOMB, false)).toBe(radius(UT_ATOM_BOMB, false));
  });

  test("destroyed units and buildings explode", () => {
    for (const type of [UT_TANK, UT_BOMBER, UT_WARSHIP, UT_CITY]) {
      expect(radius(type, false)).toBeGreaterThan(0);
    }
  });

  test("bombs and shells explode only where they hit", () => {
    for (const type of [UT_BOMB, UT_SHELL]) {
      expect(radius(type, true)).toBeGreaterThan(0);
      expect(radius(type, false)).toBe(0);
    }
  });

  test("units that arrive or are scrapped just vanish", () => {
    expect(radius(UT_TRAIN, true)).toBe(0);
    expect(radius(UT_TRADE_SHIP, false)).toBe(0);
  });
});
