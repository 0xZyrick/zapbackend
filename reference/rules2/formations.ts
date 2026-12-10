import { READ_STAT, type CarrierRead, type DefRead, type FormationId, type Read, type Stats } from './types';
import { S2 } from './settings';
/** PDF section 3. The formation decides which buttons exist; a stat of 80 on the governing stat unlocks a hidden one. */
export const FORMATIONS: Record<FormationId, { identity: string; mid: CarrierRead[]; att: CarrierRead[]; def: DefRead[]; hidden: Read[] }> = {
  '4-3-3': { identity: 'Balanced controller', mid: ['DRIVE', 'WIDE', 'LONG'], att: ['FINISH', 'SPLIT'], def: ['PRESS', 'COVER'], hidden: ['HOLD'] },
  '4-5-1': { identity: 'Midfield fortress', mid: ['DRIVE', 'WIDE', 'LONG'], att: ['FINISH'], def: ['COVER', 'DROP'], hidden: ['SPLIT', 'PRESS'] },
  '4-4-2': { identity: 'Direct machine', mid: ['WIDE', 'LONG'], att: ['FINISH', 'SPLIT'], def: ['PRESS', 'DROP'], hidden: ['DRIVE', 'COVER'] },
  '3-5-2': { identity: 'Wingback overload', mid: ['WIDE', 'DRIVE'], att: ['SPLIT', 'HOLD'], def: ['PRESS', 'COVER'], hidden: ['FINISH', 'LONG'] },
};
export function availableReads(f: FormationId, stats: Stats): { mid: CarrierRead[]; att: CarrierRead[]; def: DefRead[] } {
  const F = FORMATIONS[f], unlocked = (r: Read) => F.hidden.includes(r) && stats[READ_STAT[r]] >= S2.unlockAt;
  const add = <T extends Read>(base: T[], pool: T[]) => [...base, ...pool.filter(r => unlocked(r) && !base.includes(r))];
  return {
    mid: add(F.mid, ['DRIVE', 'WIDE', 'LONG'] as CarrierRead[]), att: add(F.att, ['FINISH', 'SPLIT', 'HOLD'] as CarrierRead[]), def: add(F.def, ['PRESS', 'COVER', 'DROP'] as DefRead[]),
  };
}
