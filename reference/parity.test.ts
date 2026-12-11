/**
 * Proves reference/rules-int.ts (which the Cairo mirrors) equals the real rules2 engine on random full matches.
 * Run: npx tsx reference/parity.test.ts
 */
import { breakdown, clockPlan, createMatch, playTurn, readsFor } from './rules2/engine';
import { GRID } from './rules2/grid';
import { FORMATIONS } from './rules2/formations';
import type { FormationId, MatchState, Read } from './rules2/types';
import * as R from './rules-int';

let failures = 0;
const fail = (m: string) => { failures++; if (failures <= 10) console.error('FAIL', m); };
const eq = (a: unknown, b: unknown, m: string) => { if (a !== b) fail(`${m}: expected ${String(a)} got ${String(b)}`); };

// 1. tables
const reads = R.READ_NAMES as readonly string[];
for (const atk of ['DRIVE', 'WIDE', 'LONG', 'FINISH', 'SPLIT', 'HOLD'] as const)
  for (const def of ['PRESS', 'COVER', 'DROP'] as const) {
    const want = { lose: R.LOSE, neutral: R.NEUTRAL, win: R.WIN }[GRID[atk][def]];
    eq(want, R.GRID_TABLE[reads.indexOf(atk) * 3 + (reads.indexOf(def) - 6)], `grid ${atk}/${def}`);
  }
R.FORMATION_IDS.forEach((id, i) => {
  const F = FORMATIONS[id as FormationId], bit = (l: string[]) => l.reduce((m, r) => m | (1 << reads.indexOf(r)), 0);
  eq(bit(F.mid), R.LEGAL_MASK[i][0], `mask mid ${id}`); eq(bit(F.att), R.LEGAL_MASK[i][1], `mask att ${id}`); eq(bit(F.def), R.LEGAL_MASK[i][2], `mask def ${id}`);
});

// 2. random full matches
const pick = <T,>(a: T[], u: number) => a[Math.min(a.length - 1, Math.floor(u * a.length))];
let seedRng = 12345; const rnd = () => { seedRng = (Math.imul(seedRng, 1664525) + 1013904223) >>> 0; return seedRng / 4294967296; };
const seeds: number[] = []; for (let s = 1; seeds.length < 600; s++) if (clockPlan(s).halfTurn === R.HALF_TURN) seeds.push(s);

const seen = new Set<string>(); let steps = 0, boundary = 0;
for (const seed of seeds) {
  const fh = Math.floor(rnd() * 4), fa = Math.floor(rnd() * 4);
  let s: MatchState = createMatch(seed, { home: { formation: R.FORMATION_IDS[fh] as FormationId }, away: { formation: R.FORMATION_IDS[fa] as FormationId } });
  let c = R.newCore(fh, fa);
  while (!s.finished) {
    // legal reads agree
    const eh = readsFor(s, 'home').map((r) => reads.indexOf(r)).sort(), ea = readsFor(s, 'away').map((r) => reads.indexOf(r)).sort();
    eq(eh.join(), R.legalReads(c, R.HOME).join(), `legal home turn ${c.turn}`); eq(ea.join(), R.legalReads(c, R.AWAY).join(), `legal away turn ${c.turn}`);
    const hr = pick(eh, rnd()), ar = pick(ea, rnd());
    const roll10 = Math.floor(rnd() * 1000);
    const atkSide = s.possession, atkRead = (atkSide === 'home' ? reads[hr] : reads[ar]) as Read, defRead = (atkSide === 'home' ? reads[ar] : reads[hr]) as Read;
    const b = breakdown(s, atkRead as never, defRead as never);
    const { result, next } = playTurn(s, { home: reads[hr] as Read, away: reads[ar] as Read }, { roll: roll10 / 10 });
    const zoneBit = result.nextZone === 'RIGHT' ? 1 : 0;
    const { core, out } = R.step(c, hr, ar, roll10, zoneBit);
    steps++;
    eq(Math.round(b.chance * 10), out.chance10, `chance10 t${c.turn}`);
    if (roll10 === out.chance10) boundary++;
    eq(result.passed, out.passed, `passed t${c.turn} roll ${roll10} chance ${b.chance}`);
    eq(result.outcome, R.OUTCOME_NAMES[out.outcome], `outcome t${c.turn}`);
    eq(result.goal, out.goal, 'goal'); eq(result.halfTime, out.halfTime, 'halfTime'); eq(result.fullTime, out.fullTime, 'fullTime');
    eq(next.possession === 'home' ? 0 : 1, core.possession, 'possession'); eq(next.phase === 'MIDFIELD' ? 0 : 1, core.phase, 'phase');
    eq(next.zone, ['LEFT', 'CENTER', 'RIGHT'][core.zone], 'zone');
    eq(next.teams.home.momentum + 5, core.momHome, 'momHome'); eq(next.teams.away.momentum + 5, core.momAway, 'momAway');
    eq(next.teams.home.fatigue, core.fatHome, 'fatHome'); eq(next.teams.away.fatigue, core.fatAway, 'fatAway');
    eq(next.score.home, core.scoreHome, 'scoreHome'); eq(next.score.away, core.scoreAway, 'scoreAway');
    eq(next.advantage, core.advantage, 'advantage'); eq(next.finished, core.finished, 'finished'); eq(next.turn, core.turn, 'turn');
    seen.add(R.OUTCOME_NAMES[out.outcome]); if (out.halfTime) seen.add('HALFTIME'); if (out.fullTime) seen.add('FULLTIME'); if (core.advantage) seen.add('ADVANTAGE_ON');
    s = next; c = core;
  }
}
// BLOCKED and WASTED are retired: a failed play is now a TURNOVER, so they are never produced.
const need = [...R.OUTCOME_NAMES.filter((n) => n !== 'BLOCKED' && n !== 'WASTED'), 'HALFTIME', 'FULLTIME', 'ADVANTAGE_ON'];
for (const n of need) if (!seen.has(n)) fail(`never exercised: ${n}`);
console.log(`${seeds.length} matches, ${steps} turns, ${boundary} roll==chance boundary cases, coverage: ${need.filter((n) => seen.has(n)).length}/${need.length}`);
console.log(failures === 0 ? 'PARITY OK' : `PARITY FAILED (${failures})`);
process.exit(failures === 0 ? 0 : 1);
