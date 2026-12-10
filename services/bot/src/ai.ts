import { chooseRead } from '../../../reference/rules2/ai';
import { baseStats } from '../../../reference/rules2/engine';
import { groupOf, type FormationId, type MatchState, type Read } from '../../../reference/rules2/types';
import * as R from '../../../reference/rules-int';

const ZONES = ['LEFT', 'CENTER', 'RIGHT'] as const;

/** What the AI sees: the match so far. Never the player's current read; the bot commits before any reveal. */
export interface AiInput { core: R.Core; history: { home: number[]; away: number[] }; aiSeed: number }

/** Builds the rules2 view of an on-chain-style integer core and asks the existing AI for the bot's (away) read. */
export function chooseBotRead(i: AiInput): number {
  const { core } = i;
  const entries = (ids: number[]) => ids.map((id, n) => ({ read: R.READ_NAMES[id] as Read, group: groupOf(R.READ_NAMES[id] as Read), turn: n + 1 }));
  const state: MatchState = {
    seed: i.aiSeed, turn: core.turn, totalTurns: R.TOTAL_TURNS,
    possession: core.possession === R.HOME ? 'home' : 'away', phase: core.phase === R.MID ? 'MIDFIELD' : 'ATTACK', zone: ZONES[core.zone],
    teams: {
      home: { formation: R.FORMATION_IDS[core.formHome] as FormationId, stats: baseStats(), momentum: core.momHome - R.MOM_ZERO, fatigue: core.fatHome },
      away: { formation: R.FORMATION_IDS[core.formAway] as FormationId, stats: baseStats(), momentum: core.momAway - R.MOM_ZERO, fatigue: core.fatAway },
    },
    score: { home: core.scoreHome, away: core.scoreAway }, history: { home: entries(i.history.home), away: entries(i.history.away) },
    advantage: core.advantage, finished: core.finished,
  };
  const id = R.READ_NAMES.indexOf(chooseRead(state, 'away') as never);
  // the contract is the judge of legality: never send it a read it would refuse
  return R.isLegal(core, R.AWAY, id) ? id : R.legalReads(core, R.AWAY)[0];
}
