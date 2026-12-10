/**
 * Static check (no Cairo compiler needed): every table and constant in rules.cairo equals reference/rules-int.ts.
 * Run: npx tsx reference/check-cairo.ts
 */
import { readFileSync } from 'node:fs';
import * as R from './rules-int';

const src = readFileSync(new URL('../contracts/zap_game/src/rules.cairo', import.meta.url), 'utf8');
let bad = 0; const eq = (a: unknown, b: unknown, m: string) => { if (JSON.stringify(a) !== JSON.stringify(b)) { bad++; console.error(`MISMATCH ${m}: ts=${JSON.stringify(a)} cairo=${JSON.stringify(b)}`); } };
const fnBody = (name: string) => { const i = src.indexOf(`fn ${name}(`); if (i < 0) throw new Error(`no fn ${name}`); return src.slice(i, src.indexOf('\n}\n', i)); };
const sym: Record<string, number> = { LOSE: R.LOSE, NEUTRAL: R.NEUTRAL, WIN: R.WIN };

// constants
const consts: Record<string, number> = { DRIVE: R.DRIVE, WIDE: R.WIDE, LONG: R.LONG, FINISH: R.FINISH, SPLIT: R.SPLIT, HOLD: R.HOLD, PRESS: R.PRESS, COVER: R.COVER, DROP: R.DROP, HOME: R.HOME, AWAY: R.AWAY, MID: R.MID, ATT: R.ATT, LEFT: R.LEFT, CENTER: R.CENTER, RIGHT: R.RIGHT, LOSE: R.LOSE, NEUTRAL: R.NEUTRAL, WIN: R.WIN, GOAL: R.GOAL, ADVANCE: R.ADVANCE, HOLD_ADVANTAGE: R.HOLD_ADVANTAGE, BLOCKED: R.BLOCKED, KEEP_MIDFIELD: R.KEEP_MIDFIELD, WASTED: R.WASTED, SURVIVED: R.SURVIVED, TURNOVER: R.TURNOVER, TOTAL_TURNS: R.TOTAL_TURNS, HALF_TURN: R.HALF_TURN, MOM_ZERO: R.MOM_ZERO, MOM_MAX: R.MOM_MAX, FATIGUE_MAX: R.FATIGUE_MAX, CHANCE_MIN: R.CHANCE_MIN, CHANCE_MAX: R.CHANCE_MAX, ZONE10: R.ZONE10, ADVANTAGE10: R.ADVANTAGE10, FORMATIONS: 4 };
for (const [k, v] of Object.entries(consts)) { const m = src.match(new RegExp(`pub const ${k}: u\\d+ = (\\d+);`)); eq(v, m ? Number(m[1]) : null, `const ${k}`); }

// grid
const grid = [...fnBody('grid').matchAll(/(\d+|_) => (LOSE|NEUTRAL|WIN)/g)].map((m) => sym[m[2]]);
eq(R.GRID_TABLE, grid, 'grid table');
// legal masks
const lm = fnBody('legal_mask'), nums = [...lm.matchAll(/^\s+(\d+)\s*$/gm)].map((m) => Number(m[1]));
eq(R.LEGAL_MASK.flat(), nums, 'legal masks');
// fatigue
const fd = [...fnBody('fatigue_delta').matchAll(/(?:\d+|_) => \((\d+), (\d+)\)/g)].map((m) => [Number(m[1]), Number(m[2])]);
eq(R.FATIGUE, fd, 'fatigue table');
// base10
const b10 = [...fnBody('base10').matchAll(/^\s+(\d+)\s*$/gm)].map((m) => Number(m[1]));
eq(R.BASE10, b10, 'base10');
// zone adjustments: evaluate the Cairo text structurally by checking each (zone, read) against the TS function
const za = fnBody('zone_adj');
const zoneBlock = (z: string) => za.slice(za.indexOf(`zone == ${z}`));
for (const [zn, z] of [['LEFT', 0], ['CENTER', 1]] as const) {
  const blk = zoneBlock(zn).split('} else if zone ==')[0];
  const plus = [...(blk.match(/if ([^{]+)\{\s*\(ZONE10, 0\)/)?.[1] ?? '').matchAll(/read == (\w+)/g)].map((m) => consts[m[1]]).sort();
  const minus = [...(blk.match(/if ([^{]+)\{\s*\(0, ZONE10\)/)?.[1] ?? '').matchAll(/read == (\w+)/g)].map((m) => consts[m[1]]).sort();
  eq([0, 1, 2, 3, 4, 5].filter((r) => R.zoneAdj(z, r)[0] > 0), plus, `zone ${zn} plus`);
  eq([0, 1, 2, 3, 4, 5].filter((r) => R.zoneAdj(z, r)[1] > 0), minus, `zone ${zn} minus`);
}
const rightBlk = za.slice(za.search(/\} else \{\s*if read == WIDE/)).split('{')[1] ? za.slice(za.search(/\} else \{\s*if read == WIDE/)).split('(ZONE10, 0)')[0] : '';
eq([0, 1, 2, 3, 4, 5].filter((r) => R.zoneAdj(2, r)[0] > 0), [...rightBlk.matchAll(/read == (\w+)/g)].map((m) => consts[m[1]]).sort(), 'zone RIGHT plus');
console.log(bad === 0 ? 'CAIRO TABLES MATCH THE REFERENCE' : `${bad} MISMATCHES`); process.exit(bad ? 1 : 0);
