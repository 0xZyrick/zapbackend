/**
 * Integer reference for the on-chain rules. The Cairo in contracts/zap_game/src/rules.cairo mirrors this
 * file line by line, using unsigned arithmetic only. `parity.test.ts` proves it equals the real rules2 engine.
 *
 * Differences from rules2 (all deliberate, see docs/BUILD_PLAN.md):
 *  - chance is in tenths of a percent (0..1000); the roll is an integer 0..999 and passes when roll < chance
 *  - all stats are fixed at 70, so the stat gap is 0 and hidden reads never unlock
 *  - half-time is always after turn 10 (rules2 draws it from a random clock; the clock is cosmetic)
 *  - momentum is stored with +5 offset (0..10) so it never goes negative
 */

// read ids
export const DRIVE = 0, WIDE = 1, LONG = 2, FINISH = 3, SPLIT = 4, HOLD = 5, PRESS = 6, COVER = 7, DROP = 8;
export const READ_NAMES = ['DRIVE', 'WIDE', 'LONG', 'FINISH', 'SPLIT', 'HOLD', 'PRESS', 'COVER', 'DROP'] as const;
// sides, phases, zones
export const HOME = 0, AWAY = 1;
export const MID = 0, ATT = 1;
export const LEFT = 0, CENTER = 1, RIGHT = 2;
// grid results
export const LOSE = 0, NEUTRAL = 1, WIN = 2;
// outcomes
export const GOAL = 0, ADVANCE = 1, HOLD_ADVANTAGE = 2, BLOCKED = 3, KEEP_MIDFIELD = 4, WASTED = 5, SURVIVED = 6, TURNOVER = 7;
export const OUTCOME_NAMES = ['GOAL', 'ADVANCE', 'HOLD_ADVANTAGE', 'BLOCKED', 'KEEP_MIDFIELD', 'WASTED', 'SURVIVED', 'TURNOVER'] as const;

export const TOTAL_TURNS = 20, HALF_TURN = 10, MOM_ZERO = 5, MOM_MAX = 10, FATIGUE_MAX = 100;
export const BASE10 = [300, 500, 700]; // lose, neutral, win
export const CHANCE_MIN = 50, CHANCE_MAX = 950, ZONE10 = 100, ADVANTAGE10 = 100;

/** Formation ids: 0 = 4-3-3, 1 = 4-5-1, 2 = 4-4-2, 3 = 3-5-2. Bitmask over read ids, per role (0 mid, 1 att, 2 def). */
export const FORMATION_IDS = ['4-3-3', '4-5-1', '4-4-2', '3-5-2'] as const;
export const LEGAL_MASK: number[][] = [
  [0b000000111, 0b000011000, 0b011000000],
  [0b000000111, 0b000001000, 0b110000000],
  [0b000000110, 0b000011000, 0b101000000],
  [0b000000011, 0b000110000, 0b011000000],
];

/** grid[atk * 3 + (def - 6)], rules2 v2 grid. */
export const GRID_TABLE = [
  LOSE, WIN, WIN,        // DRIVE  vs PRESS COVER DROP
  WIN, LOSE, NEUTRAL,    // WIDE
  NEUTRAL, NEUTRAL, LOSE, // LONG
  LOSE, WIN, WIN,        // FINISH
  WIN, LOSE, LOSE,       // SPLIT
  LOSE, WIN, NEUTRAL,    // HOLD
];
/** fatigue change per read: [plus, minus] */
export const FATIGUE: [number, number][] = [
  [10, 0], [0, 3], [6, 0], // DRIVE WIDE LONG
  [6, 0], [10, 0], [0, 3], // FINISH SPLIT HOLD
  [10, 0], [0, 3], [4, 0], // PRESS COVER DROP
];

export interface Core {
  turn: number; possession: number; phase: number; zone: number;
  formHome: number; formAway: number;
  momHome: number; momAway: number; // offset 0..10, 5 = zero
  fatHome: number; fatAway: number;
  advantage: boolean; scoreHome: number; scoreAway: number; finished: boolean;
}

export function newCore(formHome: number, formAway: number): Core {
  return { turn: 0, possession: HOME, phase: MID, zone: CENTER, formHome, formAway, momHome: MOM_ZERO, momAway: MOM_ZERO, fatHome: 0, fatAway: 0, advantage: false, scoreHome: 0, scoreAway: 0, finished: false };
}

export const roleOf = (c: Core, side: number): number => (c.possession === side ? (c.phase === MID ? 0 : 1) : 2);
export const formOf = (c: Core, side: number): number => (side === HOME ? c.formHome : c.formAway);
export const isLegal = (c: Core, side: number, read: number): boolean => read <= 8 && ((LEGAL_MASK[formOf(c, side)][roleOf(c, side)] >> read) & 1) === 1;

/** [plus, minus] zone adjustment in tenths, for the attacker's read. */
export function zoneAdj(zone: number, read: number): [number, number] {
  if (zone === LEFT) { if (read === DRIVE || read === WIDE || read === SPLIT) return [ZONE10, 0]; if (read === HOLD || read === FINISH) return [0, ZONE10]; return [0, 0]; }
  if (zone === CENTER) return read === FINISH || read === LONG ? [ZONE10, 0] : [0, 0];
  return read === WIDE || read === HOLD ? [ZONE10, 0] : [0, 0];
}

export function chance10(c: Core, atkRead: number, base: number): number {
  const mom = c.possession === HOME ? c.momHome : c.momAway, fat = c.possession === HOME ? c.fatHome : c.fatAway;
  const [zp, zm] = zoneAdj(c.zone, atkRead);
  const adv = c.advantage && c.phase === ATT ? ADVANTAGE10 : 0;
  const pos = BASE10[base] + 20 * mom + zp + adv; // 20 * (mom - 5) = 20 * mom - 100
  const neg = 100 + 3 * fat + zm;
  if (pos < neg + CHANCE_MIN) return CHANCE_MIN;
  const v = pos - neg;
  return v > CHANCE_MAX ? CHANCE_MAX : v;
}

const addMom = (off: number, plus: number, minus: number): number => { let x = off + plus; x = x > minus ? x - minus : 0; return x > MOM_MAX ? MOM_MAX : x; };
const addFat = (f: number, read: number): number => { const [p, m] = FATIGUE[read]; let x = f + p; x = x > m ? x - m : 0; return x > FATIGUE_MAX ? FATIGUE_MAX : x; };

export interface Out { base: number; chance10: number; passed: boolean; outcome: number; goal: boolean; halfTime: boolean; fullTime: boolean }

/** One turn. `roll10` is 0..999, `zoneBit` 0 or 1 (only used when a WIDE read wins in midfield). */
export function step(c: Core, homeRead: number, awayRead: number, roll10: number, zoneBit: number): { core: Core; out: Out } {
  if (c.finished) throw new Error('finished');
  if (!isLegal(c, HOME, homeRead) || !isLegal(c, AWAY, awayRead)) throw new Error('illegal read');
  const carrier = c.possession, defender = 1 - carrier;
  const atk = carrier === HOME ? homeRead : awayRead, def = carrier === HOME ? awayRead : homeRead;
  const base = GRID_TABLE[atk * 3 + (def - 6)];
  const ch = chance10(c, atk, base), passed = roll10 < ch;

  let outcome: number, phase = c.phase, possession = c.possession, zone = c.zone;
  if (base === WIN) {
    if (!passed) { outcome = TURNOVER; phase = MID; possession = defender; zone = CENTER; } // lucky stop: the ball is lost
    else if (c.phase === MID) { outcome = ADVANCE; phase = ATT; zone = atk === WIDE ? (zoneBit === 0 ? LEFT : RIGHT) : CENTER; }
    else if (atk === HOLD) outcome = HOLD_ADVANTAGE;
    else { outcome = GOAL; phase = MID; possession = defender; zone = CENTER; }
  } else if (base === NEUTRAL) {
    if (passed) outcome = KEEP_MIDFIELD; // keep the ball, same phase
    else { outcome = TURNOVER; phase = MID; possession = defender; zone = CENTER; } // a failed play loses the ball
  } else if (passed) outcome = SURVIVED; // held on, same phase
  else { outcome = TURNOVER; phase = MID; possession = defender; zone = CENTER; }
  const goal = outcome === GOAL;

  // momentum deltas [carrier plus, carrier minus, defender plus, defender minus]
  let d: [number, number, number, number];
  if (base === WIN) d = passed ? [2, 0, 0, 2] : [0, 0, 0, 0];
  else if (base === NEUTRAL) d = passed ? [1, 0, 0, 0] : [0, 1, 0, 0];
  else d = passed ? [0, 0, 0, 0] : [0, 3, 3, 0];
  let momHome = c.momHome, momAway = c.momAway;
  if (carrier === HOME) { momHome = addMom(momHome, d[0], d[1]); momAway = addMom(momAway, d[2], d[3]); }
  else { momAway = addMom(momAway, d[0], d[1]); momHome = addMom(momHome, d[2], d[3]); }
  if (goal) { momHome = MOM_ZERO; momAway = MOM_ZERO; }

  const fatHome = addFat(c.fatHome, homeRead), fatAway = addFat(c.fatAway, awayRead);
  let scoreHome = c.scoreHome, scoreAway = c.scoreAway;
  if (goal) { if (carrier === HOME) scoreHome += 1; else scoreAway += 1; }

  let advantage = outcome === HOLD_ADVANTAGE;
  const turn = c.turn + 1, fullTime = turn >= TOTAL_TURNS, halfTime = !fullTime && turn === HALF_TURN;
  if (halfTime) { possession = AWAY; phase = MID; zone = CENTER; advantage = false; }

  return {
    core: { turn, possession, phase, zone, formHome: c.formHome, formAway: c.formAway, momHome, momAway, fatHome, fatAway, advantage, scoreHome, scoreAway, finished: fullTime },
    out: { base, chance10: ch, passed, outcome, goal, halfTime, fullTime },
  };
}

/** Reads this side may pick right now, as ids. */
export const legalReads = (c: Core, side: number): number[] => [0, 1, 2, 3, 4, 5, 6, 7, 8].filter((r) => isLegal(c, side, r));
