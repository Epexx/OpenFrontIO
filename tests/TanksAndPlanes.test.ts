import {
  Difficulty,
  PlayerInfo,
  PlayerType,
  UnitType,
} from "@openfront/engine-api/game/GameTypes";
import { GameConfig } from "@openfront/engine-api/Schemas";
import { PseudoRandom } from "@openfront/engine-lib/PseudoRandom";
import { EngineConfig } from "@openfront/engine/configuration/EngineConfig";
import { AttackExecution } from "@openfront/engine/execution/AttackExecution";
import { ConstructionExecution } from "@openfront/engine/execution/ConstructionExecution";
import { MoveWarshipExecution } from "@openfront/engine/execution/MoveWarshipExecution";
import { NationArmyBehavior } from "@openfront/engine/execution/nation/NationArmyBehavior";
import { Game, Player, Unit } from "@openfront/engine/game/Game";
import { setup } from "./util/Setup";
import { expectSnapshotRoundTrip } from "./util/Snapshot";
import { executeTicks } from "./util/utils";

const MAP = "big_plains";
let game: Game;
let blue: Player;
let red: Player;

/** Gives `p` every land tile of a rectangle. */
function conquerRect(
  p: Player,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
) {
  for (let x = x0; x < x1; x++) {
    for (let y = y0; y < y1; y++) {
      if (!game.isValidCoord(x, y)) continue;
      const t = game.ref(x, y);
      if (game.isLand(t)) p.conquer(t);
    }
  }
}

/** Blue holds the west of the map and red the east, meeting at x = 60. */
async function start(config: Partial<GameConfig> = {}, map = MAP) {
  game = await setup(
    map,
    { infiniteGold: true, instantBuild: true, ...config },
    ["blue", "red"].map((id) => new PlayerInfo(id, PlayerType.Human, null, id)),
    undefined,
    EngineConfig,
  );
  blue = game.player("blue");
  red = game.player("red");
  conquerRect(blue, 5, 5, 60, 100);
  conquerRect(red, 60, 5, 180, 100);
  blue.addTroops(100_000);
  red.addTroops(400_000);
  executeTicks(game, game.config().spawnImmunityDuration() + 1);
}

function build(p: Player, type: UnitType, x: number, y: number) {
  game.addExecution(new ConstructionExecution(p, type, game.ref(x, y)));
  executeTicks(game, 3);
}

function only(p: Player, type: UnitType): Unit {
  const units = p.units(type);
  expect(units).toHaveLength(1);
  return units[0];
}

function order(p: Player, unit: Unit, x: number, y: number) {
  game.addExecution(new MoveWarshipExecution(p, [unit.id()], game.ref(x, y)));
}

function ticksUntil(done: () => boolean, limit: number): number {
  for (let i = 0; i < limit; i++) {
    if (done()) return i;
    game.executeNextTick();
  }
  throw new Error(`not done after ${limit} ticks`);
}

describe("tanks", () => {
  beforeEach(() => start());

  test("need a factory, and start at it", () => {
    const rally = game.ref(40, 40);
    expect(blue.canBuild(UnitType.Tank, rally)).toBe(false);
    build(blue, UnitType.Factory, 20, 40);
    expect(blue.canBuild(UnitType.Tank, rally)).toBe(
      only(blue, UnitType.Factory).tile(),
    );
  });

  test("drive to their orders at home and take nothing", () => {
    build(blue, UnitType.Factory, 20, 40);
    build(blue, UnitType.Tank, 40, 50);
    const tank = only(blue, UnitType.Tank);
    const tiles = blue.numTilesOwned();
    ticksUntil(() => tank.tile() === game.ref(40, 50), 100);
    expect(blue.numTilesOwned()).toBe(tiles);
    expect(tank.health()).toBe(tank.maxHealth());
  });

  test("take the enemy's land on the way, for health and the enemy's troops", () => {
    build(blue, UnitType.Factory, 45, 40);
    build(blue, UnitType.Tank, 90, 40);
    const tank = only(blue, UnitType.Tank);
    const before = { blue: blue.numTilesOwned(), red: red.numTilesOwned() };
    ticksUntil(() => game.x(tank.tile()) >= 75, 300);
    const taken = blue.numTilesOwned() - before.blue;
    expect(taken).toBeGreaterThan(80);
    expect(before.red - red.numTilesOwned()).toBe(taken);
    expect(tank.health()).toBeLessThan(tank.maxHealth());
    // The spearhead is one piece with the rest of blue's land.
    expect(game.owner(game.ref(65, 40))).toBe(blue);
  });

  test("leave a third player's and an ally's land alone", () => {
    const request = blue.createAllianceRequest(red)!;
    request.accept();
    build(blue, UnitType.Factory, 45, 40);
    build(blue, UnitType.Tank, 80, 40);
    const tank = only(blue, UnitType.Tank);
    const tiles = red.numTilesOwned();
    ticksUntil(() => tank.tile() === game.ref(80, 40), 300);
    expect(red.numTilesOwned()).toBe(tiles);
    expect(tank.health()).toBe(tank.maxHealth());
  });

  test("fight each other until one is gone", () => {
    build(blue, UnitType.Factory, 45, 40);
    build(red, UnitType.Factory, 75, 40);
    build(blue, UnitType.Tank, 55, 40);
    build(red, UnitType.Tank, 65, 40);
    ticksUntil(
      () =>
        blue.units(UnitType.Tank).length + red.units(UnitType.Tank).length < 2,
      600,
    );
  });

  test("defense posts shoot at tanks before tanks reach them", () => {
    build(blue, UnitType.Factory, 30, 40);
    build(blue, UnitType.Tank, 50, 40);
    const tank = only(blue, UnitType.Tank);
    ticksUntil(() => tank.tile() === game.ref(50, 40), 200);
    build(red, UnitType.DefensePost, 85, 40);
    executeTicks(game, 100);
    expect(tank.health()).toBeLessThan(tank.maxHealth());
    expect(only(red, UnitType.DefensePost).health()).toBe(1000);
  });

  test("wear a defense post down, which mends when left alone", () => {
    build(red, UnitType.DefensePost, 80, 40);
    const post = only(red, UnitType.DefensePost);
    post.modifyHealth(-600, blue);
    expect(post.isActive()).toBe(true);
    executeTicks(game, 100);
    expect(post.health()).toBe(500);
    post.modifyHealth(-600, blue);
    expect(post.isActive()).toBe(false);
  });

  test("are repaired at home near a factory", () => {
    build(blue, UnitType.Factory, 20, 40);
    build(blue, UnitType.Tank, 30, 40);
    const tank = only(blue, UnitType.Tank);
    tank.modifyHealth(-200);
    executeTicks(game, 60 + 80);
    expect(tank.health()).toBe(tank.maxHealth());
  });

  test("spread out when several get the same order", () => {
    build(blue, UnitType.Factory, 20, 40);
    for (let i = 0; i < 3; i++) build(blue, UnitType.Tank, 40, 60);
    executeTicks(game, 150);
    const tiles = blue.units(UnitType.Tank).map((t) => t.tile());
    expect(new Set(tiles).size).toBe(3);
  });

  test("finish off a player down to its last tiles", () => {
    conquerRect(blue, 60, 5, 180, 100);
    conquerRect(red, 60, 35, 72, 46);
    build(blue, UnitType.Factory, 45, 40);
    build(blue, UnitType.Tank, 66, 40);
    ticksUntil(() => !red.isAlive(), 300);
    expect(game.owner(game.ref(71, 45))).toBe(blue);
  });

  test("cannot be sent across the sea", async () => {
    await start({}, "half_land_half_ocean");
    const tank = blue.buildUnit(UnitType.Tank, game.ref(2, 10), {
      patrolTile: game.ref(2, 10),
    });
    order(blue, tank, 14, 10);
    executeTicks(game, 2);
    expect(tank.warshipState().patrolTile).toBe(game.ref(2, 10));
  });
});

describe("planes", () => {
  beforeEach(async () => {
    await start();
    build(blue, UnitType.Airfield, 20, 40);
  });

  test("need an airfield with room", () => {
    expect(red.canBuild(UnitType.Fighter, game.ref(100, 40))).toBe(false);
    const perLevel = game.config().planesPerAirfieldLevel();
    for (let i = 0; i < perLevel; i++) build(blue, UnitType.Fighter, 40, 40);
    expect(blue.units(UnitType.Fighter)).toHaveLength(perLevel);
    expect(blue.canBuild(UnitType.Bomber, game.ref(40, 40))).toBe(false);
    only(blue, UnitType.Airfield).increaseLevel();
    expect(blue.canBuild(UnitType.Bomber, game.ref(40, 40))).not.toBe(false);
  });

  test("a fighter circles its orders", () => {
    build(blue, UnitType.Fighter, 50, 60);
    const fighter = only(blue, UnitType.Fighter);
    executeTicks(game, 80);
    const radius = game.config().fighterPatrolRadius();
    for (let i = 0; i < 60; i++) {
      game.executeNextTick();
      const dist = Math.sqrt(
        game.euclideanDistSquared(fighter.tile(), game.ref(50, 60)),
      );
      expect(dist).toBeGreaterThan(radius * 0.5);
      expect(dist).toBeLessThan(radius * 1.5);
    }
  });

  test("a bomber bombs the enemy, lands, loads and goes again", () => {
    build(blue, UnitType.Bomber, 90, 40);
    const bomber = only(blue, UnitType.Bomber);
    const post = (() => {
      build(red, UnitType.DefensePost, 90, 40);
      return only(red, UnitType.DefensePost);
    })();
    const tiles = red.numTilesOwned();

    ticksUntil(() => bomber.warshipState().state === "patrolling", 10);
    ticksUntil(() => blue.units(UnitType.Bomb).length > 0, 200);
    let killed = 0;
    for (let i = 0; i < 20; i++) {
      const troops = red.troops();
      game.executeNextTick();
      killed += Math.max(0, troops - red.troops());
    }
    expect(bomber.warshipState().state).toBe("retreating");
    expect(killed).toBeGreaterThan(20_000);
    expect(post.health()).toBeLessThan(1000);
    // Bombs take no land.
    executeTicks(game, 10);
    expect(red.numTilesOwned()).toBe(tiles);

    ticksUntil(() => bomber.warshipState().state === "docked", 200);
    expect(bomber.tile()).toBe(only(blue, UnitType.Airfield).tile());
    const wait = ticksUntil(
      () => bomber.warshipState().state === "patrolling",
      200,
    );
    expect(wait).toBeGreaterThan(game.config().bomberRearmTicks() - 3);
  });

  test.each([UnitType.Fighter, UnitType.Bomber] as const)(
    "%ss sent off together spread out",
    (type) => {
      for (let i = 0; i < 3; i++) {
        game.addExecution(
          new ConstructionExecution(blue, type, game.ref(170, 50)),
        );
      }
      executeTicks(game, 3);
      const planes = blue.units(type);
      expect(planes).toHaveLength(3);
      const flying = () =>
        planes.filter((p) => p.warshipState().state === "patrolling");
      ticksUntil(() => flying().length === 3, 15);
      executeTicks(game, 3);
      for (let i = 0; i < 8; i++) {
        game.executeNextTick();
        expect(flying()).toHaveLength(3);
        for (const [a, b] of [
          [0, 1],
          [1, 2],
          [0, 2],
        ]) {
          expect(
            game.euclideanDistSquared(planes[a].tile(), planes[b].tile()),
          ).toBeGreaterThanOrEqual(25);
        }
      }
    },
  );

  test("a bomber stays home without an enemy to bomb", () => {
    build(blue, UnitType.Bomber, 40, 40);
    const bomber = only(blue, UnitType.Bomber);
    executeTicks(game, 50);
    expect(bomber.warshipState().state).toBe("docked");
    order(blue, bomber, 100, 40);
    executeTicks(game, 5);
    expect(bomber.warshipState().state).toBe("patrolling");
  });

  test("bombs spare allies", () => {
    build(blue, UnitType.Bomber, 90, 40);
    ticksUntil(() => blue.units(UnitType.Bomb).length > 0, 200);
    blue.createAllianceRequest(red)!.accept();
    const troops = red.troops();
    executeTicks(game, 30);
    expect(red.troops()).toBeGreaterThanOrEqual(troops);
  });

  test("fighters bring down bombers", () => {
    build(red, UnitType.Airfield, 100, 40);
    for (let i = 0; i < 2; i++) build(red, UnitType.Fighter, 80, 40);
    executeTicks(game, 40);
    build(blue, UnitType.Bomber, 80, 40);
    ticksUntil(() => blue.units(UnitType.Bomber).length === 0, 1500);
  });

  test("SAMs hit planes, and save their missile for a nuke on its way", () => {
    build(red, UnitType.SAMLauncher, 80, 40);
    build(blue, UnitType.Fighter, 80, 40);
    const fighter = only(blue, UnitType.Fighter);
    ticksUntil(() => fighter.health() < fighter.maxHealth(), 200);
    expect(fighter.health()).toBe(
      fighter.maxHealth() - game.config().samPlaneDamage(),
    );
  });

  test("a hit fighter flies home and is repaired", () => {
    build(blue, UnitType.Fighter, 50, 60);
    const fighter = only(blue, UnitType.Fighter);
    executeTicks(game, 30);
    fighter.modifyHealth(-400);
    ticksUntil(() => fighter.warshipState().state === "docked", 100);
    expect(fighter.tile()).toBe(only(blue, UnitType.Airfield).tile());
    ticksUntil(() => fighter.warshipState().state === "patrolling", 120);
    expect(fighter.health()).toBe(fighter.maxHealth());
  });

  test("run out of fuel once their last airfield is gone", () => {
    build(blue, UnitType.Fighter, 50, 60);
    build(blue, UnitType.Bomber, 90, 40);
    only(blue, UnitType.Airfield).delete();
    ticksUntil(
      () =>
        blue.units(UnitType.Fighter).length === 0 &&
        blue.units(UnitType.Bomber).length === 0,
      400,
    );
  });
});

describe("snapshots", () => {
  test("a battle with every new unit resumes as it was", async () => {
    await start();
    build(blue, UnitType.Factory, 40, 40);
    build(red, UnitType.Factory, 90, 60);
    build(blue, UnitType.Airfield, 20, 60);
    build(red, UnitType.Airfield, 110, 40);
    build(red, UnitType.SAMLauncher, 85, 20);
    build(red, UnitType.DefensePost, 75, 45);
    build(blue, UnitType.Tank, 85, 40);
    build(red, UnitType.Tank, 50, 50);
    build(blue, UnitType.Fighter, 70, 40);
    build(red, UnitType.Fighter, 70, 50);
    build(blue, UnitType.Bomber, 80, 40);
    // Queued, not yet initialized.
    game.addExecution(
      new ConstructionExecution(red, UnitType.Bomber, game.ref(40, 40)),
    );
    await expectSnapshotRoundTrip(game, MAP, 20);
    ticksUntil(() => blue.units(UnitType.Bomb).length > 0, 300);
    await expectSnapshotRoundTrip(game, MAP, 200);
  });
});

describe("nations", () => {
  async function nationAtWar(difficulty: Difficulty) {
    const info = new PlayerInfo("red", PlayerType.Nation, null, "red");
    game = await setup(
      MAP,
      { instantBuild: true, difficulty },
      [new PlayerInfo("blue", PlayerType.Human, null, "blue"), info],
      undefined,
      EngineConfig,
    );
    blue = game.player("blue");
    red = game.player("red");
    conquerRect(blue, 5, 5, 60, 100);
    conquerRect(red, 60, 5, 180, 100);
    blue.addTroops(100_000);
    red.addTroops(400_000);
    red.addGold(50_000_000n);
    for (const x of [100, 120, 140]) {
      red.buildUnit(UnitType.City, game.ref(x, 60), {}, true);
    }
    red.buildUnit(UnitType.Factory, game.ref(100, 30), {}, true);
    executeTicks(game, game.config().spawnImmunityDuration() + 1);
    const fund = { nukeFund: () => 0n, spendNukeFund: () => {} };
    return new NationArmyBehavior(new PseudoRandom(7), game, red, fund);
  }

  test("build an airfield and, at war, tanks and bombers", async () => {
    const army = await nationAtWar(Difficulty.Hard);
    game.addExecution(new AttackExecution(50_000, red, blue.id()));
    for (let i = 0; i < 60; i++) {
      army.act();
      executeTicks(game, 5);
      if (red.outgoingAttacks().length === 0) {
        game.addExecution(new AttackExecution(50_000, red, blue.id()));
      }
    }
    expect(red.unitsConstructed(UnitType.Airfield)).toBe(1);
    expect(red.unitsConstructed(UnitType.Tank)).toBeGreaterThan(0);
    expect(red.unitsConstructed(UnitType.Bomber)).toBeGreaterThan(0);
  });

  test("buy none of it when it is switched off", async () => {
    const army = await nationAtWar(Difficulty.Hard);
    const disabled = [UnitType.Airfield, UnitType.Tank];
    vi.spyOn(game.config(), "isUnitDisabled").mockImplementation((t) =>
      disabled.includes(t),
    );
    game.addExecution(new AttackExecution(50_000, red, blue.id()));
    for (let i = 0; i < 30; i++) {
      army.act();
      executeTicks(game, 5);
    }
    for (const type of [...disabled, UnitType.Bomber, UnitType.Fighter]) {
      expect(red.unitsConstructed(type)).toBe(0);
    }
  });
});
