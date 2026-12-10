import { GRID } from './grid';
import { breakdown, readsFor, unit } from './engine';
import { S2 } from './settings';
import { groupOf, other, type CarrierRead, type DefRead, type Group, type MatchState, type Read, type Side } from './types';

/** The opponent's last three reads in a group (it never sees the current choice: only history is passed in). */
export const recent = (state: MatchState, side: Side, group: Group, n = 3): Read[] => state.history[side].filter(h => h.group === group).slice(-n).map(h => h.read);
const pickOne = <T,>(list: T[], u: number): T => list[Math.min(list.length - 1, Math.floor(u * list.length))];

/** Tracks your last three reads in the matching phase, and punishes predictability with the best reply to the most common one. */
export function chooseRead(state: MatchState, side: Side): Read {
  const mine = readsFor(state, side), carrying = state.possession === side, key = `ai:${side}:${state.turn}`;
  const group: Group = carrying ? 'DEFEND' : state.phase === 'MIDFIELD' ? 'MIDFIELD' : 'ATTACK'; // what the opponent has been doing that I need to read
  const seen = recent(state, other(side), group), counts = new Map<Read, number>(); seen.forEach(r => counts.set(r, (counts.get(r) ?? 0) + 1));
  let predicted: Read | null = null, top = 0; for (const [r, n] of counts) if (n > top) { top = n; predicted = r; }
  const follow = predicted && seen.length >= 1 ? S2.ai.follow[Math.min(3, top)] : 0;
  if (predicted && unit(state.seed, `${key}:follow`) < follow) {
    const score = (r: Read) => (carrying ? breakdown(state, r as CarrierRead, predicted as DefRead).chance : -breakdown(state, predicted as CarrierRead, r as DefRead).chance);
    const best = Math.max(...mine.map(score)), ties = mine.filter(r => score(r) === best);
    return pickOne(ties, unit(state.seed, `${key}:tie`));
  }
  return pickOne(mine, unit(state.seed, `${key}:mix`)); // personality mix: uniform here
}
export const baseOf = (a: CarrierRead, d: DefRead) => GRID[a][d];
void groupOf;
