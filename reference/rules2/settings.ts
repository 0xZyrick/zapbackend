import type { Read } from './types';
/** Every number in the PDF lives here. Numbers the PDF does not give are marked ASSUMED. */
export const S2 = {
  totalTurns: 20, clockMinutes: 90, clockJitter: [0.6, 1.4] as [number, number], stoppage: [1, 4] as [number, number], // random clock: each turn takes a seeded share of the 90 minutes
  base: { win: 70, neutral: 50, lose: 30 }, statFactor: 0.5, zoneBonus: 10, momentumPerLevel: 2, fatiguePerPoint: 0.3,
  chanceMin: 5, chanceMax: 95, momentumCap: 5, startStat: 70, unlockAt: 80, statMin: 0, statMax: 100,
  // ASSUMED: the PDF says which reads raise or lower fatigue, not by how much.
  fatigueDelta: { DRIVE: 10, PRESS: 10, SPLIT: 10, FINISH: 6, LONG: 6, DROP: 4, WIDE: -3, COVER: -3, HOLD: -3 } as Record<Read, number>,
  fatigueRecovery: 0,
  // ASSUMED: formula only uses the attacker's fatigue. Set true to also let a tired defender help the attacker.
  defenderFatigueMirror: false,
  // ASSUMED: "stay in attack with an advantage" after HOLD beats COVER = this many chance points on the next attack read.
  holdAdvantage: 10,
  ai: { follow: [0, 0.15, 0.5, 0.85] as number[] }, // chance the AI follows its prediction when the opponent's last 3 same-phase reads hold N copies of one read
} as const;
export type S2Type = typeof S2;
