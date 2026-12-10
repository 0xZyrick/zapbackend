import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type * as R from '../../../reference/rules-int';

export interface TurnRec {
  hp: string; hb: string; botRead: number; botSalt: string; sigR: string; sigS: string;
  revealed?: { homeRead: number; homeSalt: string };
}
export interface MatchRec {
  matchId: string; player: string; formHome: number; formAway: number; aiSeed: number;
  core: R.Core; history: { home: number[]; away: number[] };
  turns: Record<string, TurnRec>; createdAt: number;
}

export interface Store {
  get(id: string): MatchRec | null;
  put(rec: MatchRec): void;
  delete(id: string): void;
  ids(): string[];
}

export class MemoryStore implements Store {
  private m = new Map<string, string>();
  get(id: string) { const v = this.m.get(id); return v ? (JSON.parse(v) as MatchRec) : null; }
  put(rec: MatchRec) { this.m.set(rec.matchId, JSON.stringify(rec)); }
  delete(id: string) { this.m.delete(id); }
  ids() { return [...this.m.keys()]; }
}

/** One JSON file per match, written atomically, so a restart cannot lose a signed commit. */
export class FileStore implements Store {
  constructor(private dir: string) { mkdirSync(dir, { recursive: true }); }
  private path(id: string) { if (!/^\d{1,20}$/.test(id)) throw new Error('bad match id'); return join(this.dir, `${id}.json`); }
  get(id: string) { const p = this.path(id); return existsSync(p) ? (JSON.parse(readFileSync(p, 'utf8')) as MatchRec) : null; }
  put(rec: MatchRec) { const p = this.path(rec.matchId); writeFileSync(p + '.tmp', JSON.stringify(rec)); renameSync(p + '.tmp', p); }
  delete(id: string) { rmSync(this.path(id), { force: true }); }
  ids() { return readdirSync(this.dir).filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -5)); }
}
