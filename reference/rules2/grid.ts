import type { Base, CarrierRead, DefRead, Zone } from './types';
/** The one grid, from the ball-carrier's side. The defender's result is the mirror. PDF section 6. */
export const PDF_GRID: Record<CarrierRead, Record<DefRead, Base>> = {
  DRIVE: { PRESS: 'lose', COVER: 'win', DROP: 'win' },
  WIDE: { PRESS: 'win', COVER: 'lose', DROP: 'neutral' },
  LONG: { PRESS: 'neutral', COVER: 'win', DROP: 'lose' },
  FINISH: { PRESS: 'lose', COVER: 'win', DROP: 'win' },
  SPLIT: { PRESS: 'lose', COVER: 'win', DROP: 'lose' },
  HOLD: { PRESS: 'lose', COVER: 'win', DROP: 'neutral' },
};
/** v2: the PDF grid with the three cells that made the 4-3-3 slice degenerate changed (see RULES2.md):
 *  LONG vs COVER win -> neutral (COVER reads the long ball), SPLIT vs PRESS lose -> win (runner in behind the press), SPLIT vs COVER win -> lose (COVER reads the pass). */
export const V2_GRID: Record<CarrierRead, Record<DefRead, Base>> = { ...PDF_GRID, LONG: { ...PDF_GRID.LONG, COVER: 'neutral' }, SPLIT: { ...PDF_GRID.SPLIT, PRESS: 'win', COVER: 'lose' } };
export const GRID: Record<CarrierRead, Record<DefRead, Base>> = JSON.parse(JSON.stringify(V2_GRID));
/** Swap the live grid (balance experiments). Mutates in place so every importer sees it. */
export function useGrid(g: Record<CarrierRead, Record<DefRead, Base>>): void { for (const r of Object.keys(g) as CarrierRead[]) Object.assign(GRID[r], g[r]); }
/** Zone modifier on the attacker's read only. PDF section 5. */
const ZONE: Record<Zone, { plus: CarrierRead[]; minus: CarrierRead[] }> = {
  LEFT: { plus: ['DRIVE', 'WIDE', 'SPLIT'], minus: ['HOLD', 'FINISH'] },
  CENTER: { plus: ['FINISH', 'LONG'], minus: [] },
  RIGHT: { plus: ['WIDE', 'HOLD'], minus: [] },
};
export const zoneMod = (z: Zone, r: CarrierRead, bonus = 10): number => (ZONE[z].plus.includes(r) ? bonus : ZONE[z].minus.includes(r) ? -bonus : 0);
