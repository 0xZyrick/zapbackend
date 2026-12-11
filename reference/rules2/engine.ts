import { GRID, zoneMod } from './grid';
import { availableReads } from './formations';
import { S2 } from './settings';
import { READ_STAT, groupOf, other, type Base, type Breakdown, type CarrierRead, type DefRead, type FormationId, type MatchState, type Outcome, type Phase, type Read, type Side, type Stats, type TurnResult, type Zone } from './types';

/** Stateless seeded randomness: the same seed and key always give the same number in 0..1. */
export function unit(seed: number, key: string): number {
  let h = 1779033703 ^ key.length; const s = `${seed}|${key}`;
  for (let i = 0; i < s.length; i++) { h = Math.imul(h ^ s.charCodeAt(i), 3432918353); h = (h << 13) | (h >>> 19); }
  h = Math.imul(h ^ (h >>> 16), 2246822507); h = Math.imul(h ^ (h >>> 13), 3266489909); h ^= h >>> 16;
  let t = (h >>> 0) + 0x6D2B79F5; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
export const baseStats = (): Stats => ({ pace: S2.startStat, vision: S2.startStat, power: S2.startStat });
/** Random clock: every turn takes a seeded share of the 90 minutes (never tied to the roll). Minutes rise strictly, turn N ends on 90'. */
const plans = new Map<string, { minutes: number[]; halfTurn: number }>();
export function clockPlan(seed: number, total: number = S2.totalTurns): { minutes: number[]; halfTurn: number } {
  const key = `${seed}|${total}`, hit = plans.get(key); if (hit) return hit;
  const [lo, hi] = S2.clockJitter, w = Array.from({ length: total }, (_, i) => lo + (hi - lo) * unit(seed, `clock:${i}`)), sum = w.reduce((a, b) => a + b, 0);
  let cum = 0; const minutes = w.map((x, i) => { cum += x; const m = i === total - 1 ? S2.clockMinutes : Math.round((S2.clockMinutes * cum) / sum); return m; });
  for (let i = 1; i < total - 1; i++) minutes[i] = Math.max(minutes[i], minutes[i - 1] + 1);
  const halfTurn = minutes.findIndex(m => m >= 45) + 1, plan = { minutes, halfTurn }; plans.set(key, plan); return plan;
}
export const minuteOf = (seed: number, turn: number, total: number = S2.totalTurns) => clockPlan(seed, total).minutes[turn - 1];
export const stoppageOf = (seed: number, half: 1 | 2) => S2.stoppage[0] + Math.floor(unit(seed, `stop:${half}`) * (S2.stoppage[1] - S2.stoppage[0] + 1));

export function createMatch(seed: number, o: { home?: { formation?: FormationId; stats?: Partial<Stats> }; away?: { formation?: FormationId; stats?: Partial<Stats> }; totalTurns?: number } = {}): MatchState {
  const team = (t?: { formation?: FormationId; stats?: Partial<Stats> }) => ({ formation: t?.formation ?? '4-3-3', stats: { ...baseStats(), ...t?.stats }, momentum: 0, fatigue: 0 });
  return { seed, turn: 0, totalTurns: o.totalTurns ?? S2.totalTurns, possession: 'home', phase: 'MIDFIELD', zone: 'CENTER', teams: { home: team(o.home), away: team(o.away) },
    score: { home: 0, away: 0 }, history: { home: [], away: [] }, advantage: false, finished: false };
}

/** Which reads this side may pick right now (the ball-carrier picks attack reads for the phase, the other side picks defend reads). */
export function readsFor(state: MatchState, side: Side): Read[] {
  const t = state.teams[side], av = availableReads(t.formation, t.stats);
  return state.possession === side ? (state.phase === 'MIDFIELD' ? av.mid : av.att) : av.def;
}
/** What happens when the clock runs out: the safest read on offer. */
export function safeRead(state: MatchState, side: Side): Read {
  const r = readsFor(state, side), pref: Read[] = state.possession === side ? (state.phase === 'MIDFIELD' ? ['WIDE', 'LONG', 'DRIVE'] : ['HOLD', 'SPLIT', 'FINISH']) : ['COVER', 'DROP', 'PRESS'];
  return pref.find(p => r.includes(p)) ?? r[0];
}

export function breakdown(state: MatchState, atk: CarrierRead, def: DefRead): Breakdown {
  const A = state.teams[state.possession], D = state.teams[other(state.possession)], base: Base = GRID[atk][def];
  const baseChance = S2.base[base], statGap = S2.statFactor * (A.stats[READ_STAT[atk]] - D.stats[READ_STAT[def]]);
  const zone = zoneMod(state.zone, atk, S2.zoneBonus), momentum = S2.momentumPerLevel * A.momentum;
  const fatigue = -S2.fatiguePerPoint * A.fatigue + (S2.defenderFatigueMirror ? S2.fatiguePerPoint * D.fatigue : 0);
  const advantage = state.advantage && state.phase === 'ATTACK' ? S2.holdAdvantage : 0;
  const raw = baseChance + statGap + zone + momentum + fatigue + advantage;
  return { base, baseChance, statGap, zone, momentum, fatigue, advantage, raw, chance: clamp(raw, S2.chanceMin, S2.chanceMax) };
}

const MOMENTUM: Record<Base, { pass: [number, number]; fail: [number, number] }> = { // [attacker, defender], PDF section 6
  win: { pass: [2, -2], fail: [0, 0] }, neutral: { pass: [1, 0], fail: [-1, 0] }, lose: { pass: [0, 0], fail: [-3, 3] },
};

export function resolveTurn(state: MatchState, reads: Record<Side, Read>, opts: { roll?: number } = {}): TurnResult {
  if (state.finished) throw new Error('match is over');
  const c = state.possession, d = other(c), atk = reads[c], def = reads[d];
  if (!readsFor(state, c).includes(atk)) throw new Error(`${c} cannot pick ${atk} now`);
  if (!readsFor(state, d).includes(def)) throw new Error(`${d} cannot pick ${def} now`);
  const b = breakdown(state, atk as CarrierRead, def as DefRead), roll = opts.roll ?? unit(state.seed, `roll:${state.turn}`) * 100, passed = roll < Math.round(b.chance * 10) / 10; // compare in tenths, exactly like the contract (avoids a 30.700000000000003 float edge)
  let outcome: Outcome, nextPhase: Phase = state.phase, nextPossession: Side = c, nextZone: Zone = state.zone;
  if (b.base === 'win') {
    if (!passed) { outcome = 'TURNOVER'; nextPhase = 'MIDFIELD'; nextPossession = d; nextZone = 'CENTER'; } // lucky stop: the ball is lost, they take it from here
    else if (state.phase === 'MIDFIELD') { outcome = 'ADVANCE'; nextPhase = 'ATTACK'; nextZone = atk === 'WIDE' ? (unit(state.seed, `zone:${state.turn}`) < 0.5 ? 'LEFT' : 'RIGHT') : 'CENTER'; }
    else if (atk === 'HOLD') outcome = 'HOLD_ADVANTAGE';
    else { outcome = 'GOAL'; nextPhase = 'MIDFIELD'; nextPossession = d; nextZone = 'CENTER'; }
  } else if (b.base === 'neutral') {
    if (passed) outcome = 'KEEP_MIDFIELD'; // keep the ball and stay where the play is (no drop back from attack)
    else { outcome = 'TURNOVER'; nextPhase = 'MIDFIELD'; nextPossession = d; nextZone = 'CENTER'; } // a failed play loses the ball
  } else if (passed) outcome = 'SURVIVED'; // held on: same phase, no drop back
  else { outcome = 'TURNOVER'; nextPhase = 'MIDFIELD'; nextPossession = d; nextZone = 'CENTER'; }
  const goal = outcome === 'GOAL', m = MOMENTUM[b.base][passed ? 'pass' : 'fail'];
  const turn = state.turn + 1, plan = clockPlan(state.seed, state.totalTurns), fullTime = turn >= state.totalTurns, halfTime = !fullTime && turn === plan.halfTurn;
  return { turn, minute: plan.minutes[turn - 1], carrier: c, phase: state.phase, atkRead: atk as CarrierRead, defRead: def as DefRead, base: b.base, breakdown: b, roll, passed, outcome, goal,
    momentumDelta: { [c]: m[0], [d]: m[1] } as Record<Side, number>, nextPhase, nextPossession, nextZone, halfTime, fullTime, stoppage: halfTime ? stoppageOf(state.seed, 1) : fullTime ? stoppageOf(state.seed, 2) : 0 };
}

export function applyTurn(state: MatchState, r: TurnResult, reads: Record<Side, Read>): MatchState {
  const c = r.carrier, d = other(c), teams = { home: { ...state.teams.home }, away: { ...state.teams.away } };
  for (const s of ['home', 'away'] as Side[]) {
    const t = teams[s]; t.momentum = r.goal ? 0 : clamp(t.momentum + r.momentumDelta[s], -S2.momentumCap, S2.momentumCap);
    t.fatigue = clamp(t.fatigue + S2.fatigueDelta[reads[s]] - S2.fatigueRecovery, 0, 100);
  }
  const score = { ...state.score }; if (r.goal) score[c] += 1;
  const history = { home: [...state.history.home, { read: reads.home, group: groupOf(reads.home), turn: r.turn }], away: [...state.history.away, { read: reads.away, group: groupOf(reads.away), turn: r.turn }] };
  let possession = r.nextPossession, phase = r.nextPhase, zone = r.nextZone, advantage = r.outcome === 'HOLD_ADVANTAGE';
  if (r.halfTime) { possession = 'away'; phase = 'MIDFIELD'; zone = 'CENTER'; advantage = false; } // away kicks off the second half
  void d; return { ...state, turn: r.turn, possession, phase, zone, teams, score, history, advantage, finished: r.fullTime };
}

export function playTurn(state: MatchState, reads: Record<Side, Read>, opts: { roll?: number } = {}): { result: TurnResult; next: MatchState } {
  const result = resolveTurn(state, reads, opts); return { result, next: applyTurn(state, result, reads) };
}
