import { EventBus } from "../../../packages/shared/src/EventBus";
import { WarshipSelectionController } from "../../../src/client/controllers/WarshipSelectionController";
import {
  MouseUpEvent,
  UnitSelectionEvent,
  WarshipSelectionBoxCompleteEvent,
} from "../../../src/client/InputHandler";
import { MoveWarshipIntentEvent } from "../../../src/client/Transport";
import { UIState } from "../../../src/client/UIState";

describe("WarshipSelectionController", () => {
  let game: any;
  let eventBus: any;
  let transformHandler: any;
  let view: any;

  beforeEach(() => {
    game = {
      width: () => 100,
      height: () => 100,
      config: () => ({
        theme: () => ({
          territoryColor: () => ({
            lighten: () => ({ alpha: () => ({ toRgbString: () => "#fff" }) }),
          }),
        }),
      }),
      x: () => 10,
      y: () => 10,
      unitInfo: () => ({ maxHealth: 10, constructionDuration: 5 }),
      myPlayer: () => ({ id: () => 1 }),
      ticks: () => 1,
      updatesSinceLastTick: () => undefined,
    };
    eventBus = { on: vi.fn() };
    transformHandler = {};
    view = { setSelectedUnits: vi.fn() };
  });

  it("tracks the selected unit on single-unit selection (rendering is WebGL)", () => {
    const ui = new WarshipSelectionController(
      game,
      eventBus,
      transformHandler,
      view,
    );
    const unit = {
      id: () => 1,
      type: () => "Warship",
      isActive: () => true,
      tile: () => ({}),
      owner: () => ({}),
    };
    const event = { isSelected: true, unit };
    ui["onUnitSelection"](event as UnitSelectionEvent);
    // selectedUnit is held for game-logic callers (the click handlers). The
    // visual selection box is drawn by WebGL SelectionBoxPass — wired from
    // ClientGameRunner via view.setSelectedUnits([unit.id()]).
    expect(ui["selectedUnit"]).toBe(unit);
  });

  it("clears selection on deselect", () => {
    const ui = new WarshipSelectionController(
      game,
      eventBus,
      transformHandler,
      view,
    );
    const unit = {
      id: () => 1,
      type: () => "Warship",
      isActive: () => true,
      tile: () => ({}),
      owner: () => ({}),
    };
    ui["onUnitSelection"]({ isSelected: true, unit } as UnitSelectionEvent);
    ui["onUnitSelection"]({
      isSelected: false,
      unit: null,
    } as unknown as UnitSelectionEvent);
    expect(ui["selectedUnit"]).toBeNull();
  });

  it("tracks multi-selection list", () => {
    const ui = new WarshipSelectionController(
      game,
      eventBus,
      transformHandler,
      view,
    );
    const units = [
      { id: () => 1, isActive: () => true },
      { id: () => 2, isActive: () => true },
    ];
    ui["onUnitSelection"]({
      isSelected: true,
      unit: null,
      units,
    } as unknown as UnitSelectionEvent);
    expect(ui["multiSelectedWarships"]).toEqual(units);
    expect(ui["selectedUnit"]).toBeNull();
  });
});

/** A 100 x 100 map, sea west of x = 50, one screen pixel per tile. */
describe("selecting and ordering units", () => {
  const me = { id: () => "me", territoryColor: () => null };
  const rival = { id: () => "rival" };
  const ref = (x: number, y: number) => y * 100 + x;
  let bus: EventBus;
  let units: any[];
  let uiState: UIState;
  let orders: MoveWarshipIntentEvent[];
  let selected: number[];

  const unit = (type: string, x: number, y: number, owner: any = me) => {
    const id = units.length + 1;
    const u = {
      id: () => id,
      type: () => type,
      isActive: () => true,
      tile: () => ref(x, y),
      owner: () => owner,
    };
    units.push(u);
    return u;
  };
  const click = (x: number, y: number) => {
    const takes = uiState.unitsTakeClick!(ref(x, y));
    bus.emit(new MouseUpEvent(x, y));
    return takes;
  };

  beforeEach(() => {
    units = [];
    orders = [];
    selected = [];
    bus = new EventBus();
    bus.on(MoveWarshipIntentEvent, (e) => orders.push(e));
    uiState = { ghostStructure: null } as UIState;
    const x = (t: number) => t % 100;
    const y = (t: number) => Math.floor(t / 100);
    const game = {
      myPlayer: () => me,
      units: (...types: string[]) =>
        units.filter((u) => types.includes(u.type())),
      x,
      y,
      ref,
      isValidCoord: () => true,
      isWater: (t: number) => x(t) < 50,
      manhattanDist: (a: number, b: number) =>
        Math.abs(x(a) - x(b)) + Math.abs(y(a) - y(b)),
    };
    const controller = new WarshipSelectionController(
      game as any,
      bus,
      {
        screenToWorldCoordinates: (x: number, y: number) => ({ x, y }),
        worldToScreenCoordinates: (c: { x: number; y: number }) => c,
      } as any,
      { setSelectedUnits: (ids: number[]) => (selected = ids) } as any,
      uiState,
    );
    controller.init();
  });

  it("a click on a tank selects it, the next one sends it", () => {
    const tank = unit("Tank", 60, 60);
    expect(click(62, 61)).toBe(true);
    expect(selected).toEqual([tank.id()]);
    expect(orders).toEqual([]);

    expect(click(80, 40)).toBe(true);
    expect(orders).toEqual([
      new MoveWarshipIntentEvent([tank.id()], ref(80, 40)),
    ]);
    expect(selected).toEqual([]);
  });

  it("leaves clicks on bare land to attacks", () => {
    unit("Tank", 60, 60);
    unit("Tank", 80, 80, rival);
    expect(click(70, 60)).toBe(false);
    expect(click(80, 80)).toBe(false);
    expect(selected).toEqual([]);
  });

  it("picks tanks up from closer than warships, whose clicks do nothing else", () => {
    unit("Tank", 60, 60);
    const ship = unit("Warship", 20, 20);
    click(60, 69);
    expect(selected).toEqual([]);
    click(20, 29);
    expect(selected).toEqual([ship.id()]);
  });

  it("keeps a selection that cannot go where the click was", () => {
    const tank = unit("Tank", 60, 60);
    click(60, 60);
    expect(click(20, 60)).toBe(false); // the sea
    expect(orders).toEqual([]);
    expect(selected).toEqual([tank.id()]);
  });

  it("sends each kind of a mixed selection where it can go", () => {
    const tank = unit("Tank", 55, 50);
    const plane = unit("Bomber", 56, 50);
    const ship = unit("Warship", 45, 50);
    unit("Fighter", 57, 50, rival);
    const box = () =>
      bus.emit(new WarshipSelectionBoxCompleteEvent(40, 40, 60, 60));
    box();
    expect(selected).toEqual([tank, plane, ship].map((u) => u.id()));
    click(90, 90);
    box();
    click(10, 10);
    expect(orders.map((o) => o.unitIds)).toEqual([
      [tank.id(), plane.id()],
      [plane.id(), ship.id()],
    ]);
  });

  it("does nothing while something is being placed", () => {
    unit("Tank", 60, 60);
    uiState.ghostStructure = "City" as UIState["ghostStructure"];
    click(60, 60);
    expect(selected).toEqual([]);
  });
});
