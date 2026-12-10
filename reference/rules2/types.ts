export type Side = 'home' | 'away';
export const other = (s: Side): Side => (s === 'home' ? 'away' : 'home');
export const MID_READS = ['DRIVE', 'WIDE', 'LONG'] as const;
export const ATT_READS = ['FINISH', 'SPLIT', 'HOLD'] as const;
export const DEF_READS = ['PRESS', 'COVER', 'DROP'] as const;
export type MidRead = (typeof MID_READS)[number];
export type AttRead = (typeof ATT_READS)[number];
export type DefRead = (typeof DEF_READS)[number];
export type CarrierRead = MidRead | AttRead;
export type Read = CarrierRead | DefRead;
export type Phase = 'MIDFIELD' | 'ATTACK'; // always from the ball-carrier's side; DEFEND is the other side's view
export type Zone = 'LEFT' | 'CENTER' | 'RIGHT';
export type Stat = 'pace' | 'vision' | 'power';
export type Stats = Record<Stat, number>;
export type FormationId = '4-3-3' | '4-5-1' | '4-4-2' | '3-5-2';
export type Base = 'win' | 'neutral' | 'lose';
export type Group = 'MIDFIELD' | 'ATTACK' | 'DEFEND';

export const READ_STAT: Record<Read, Stat> = { DRIVE: 'pace', SPLIT: 'pace', PRESS: 'pace', WIDE: 'vision', HOLD: 'vision', COVER: 'vision', LONG: 'power', FINISH: 'power', DROP: 'power' };
export const groupOf = (r: Read): Group => ((MID_READS as readonly string[]).includes(r) ? 'MIDFIELD' : (ATT_READS as readonly string[]).includes(r) ? 'ATTACK' : 'DEFEND');

export interface Team { formation: FormationId; stats: Stats; momentum: number; fatigue: number }
export interface HistoryEntry { read: Read; group: Group; turn: number }
export interface MatchState {
  seed: number; turn: number; totalTurns: number; possession: Side; phase: Phase; zone: Zone;
  teams: Record<Side, Team>; score: Record<Side, number>; history: Record<Side, HistoryEntry[]>; advantage: boolean; finished: boolean;
}
export type Outcome = 'GOAL' | 'ADVANCE' | 'HOLD_ADVANTAGE' | 'BLOCKED' | 'KEEP_MIDFIELD' | 'WASTED' | 'SURVIVED' | 'TURNOVER';
export interface Breakdown { base: Base; baseChance: number; statGap: number; zone: number; momentum: number; fatigue: number; advantage: number; raw: number; chance: number }
export interface TurnResult {
  turn: number; minute: number; carrier: Side; phase: Phase; atkRead: CarrierRead; defRead: DefRead; base: Base; breakdown: Breakdown; roll: number; passed: boolean;
  outcome: Outcome; goal: boolean; momentumDelta: Record<Side, number>; nextPhase: Phase; nextPossession: Side; nextZone: Zone; halfTime: boolean; fullTime: boolean; stoppage: number;
}
