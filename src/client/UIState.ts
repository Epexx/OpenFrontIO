import { TileRef } from "@openfront/engine-api/game/GameMap";
import { PlayerBuildableUnitType } from "@openfront/engine-api/game/GameTypes";

export interface UIState {
  preventStacking?: boolean;
  attackRatio: number;
  ghostStructure: PlayerBuildableUnitType | null;
  rocketDirectionUp: boolean;
  upgradeMultiplier: number;
  /**
   * Whether a click on the tile selects or orders the player's units, so it
   * isn't an attack too. Set by WarshipSelectionController, which hears of
   * the click after whoever asks this, so the selection is still the old one.
   */
  unitsTakeClick?: (tile: TileRef) => boolean;
}
