import * as R from '../../../reference/rules-int';
import { chooseBotRead } from './ai';
import type { ChainReader } from './chain';
import type { Crypto } from './crypto';
import { commitHash, rollFor, turnMessage } from './protocol';
import type { MatchRec, Store, TurnRec } from './store';

export class BotError extends Error {
  constructor(public status: number, public code: string, message?: string) { super(message ?? code); }
}

export interface BotConfig {
  crypto: Crypto; privateKey: bigint; store: Store; chain: ChainReader;
  /** true: matches are read from the chain. false (dev): the client's player and formations are trusted. */
  trustChain: boolean;
  maxActive?: number; now?: () => number;
}

const FELT_LIMIT = 1n << 251n;
export function parseFelt(v: unknown, name: string): bigint {
  if (typeof v !== 'string' || !/^(0x[0-9a-fA-F]{1,63}|\d{1,75})$/.test(v)) throw new BotError(400, 'bad_input', `${name} must be a hex or decimal string`);
  const n = BigInt(v);
  if (n >= FELT_LIMIT) throw new BotError(400, 'bad_input', `${name} out of range`);
  return n;
}
function parseTurn(v: unknown): number {
  if (typeof v !== 'number' || !Number.isInteger(v) || v < 0 || v >= R.TOTAL_TURNS) throw new BotError(400, 'bad_input', 'turn must be 0..19');
  return v;
}
const hex = (x: bigint) => '0x' + x.toString(16);

/**
 * The opponent. Per turn it (1) signs ONE answer to the player's commit, (2) checks the player's reveal against
 * that commit and only then (3) reveals its own read. Nothing here knows the player's read before the reveal.
 */
export class Bot {
  readonly botKey: bigint;
  private now: () => number;
  constructor(private cfg: BotConfig) {
    this.botKey = cfg.crypto.publicKey(cfg.privateKey);
    this.now = cfg.now ?? (() => Date.now());
  }

  async openMatch(req: { matchId?: unknown; player?: unknown; formation?: unknown; oppFormation?: unknown }) {
    const id = parseFelt(req.matchId, 'matchId');
    if (id === 0n || id >= 1n << 64n) throw new BotError(400, 'bad_input', 'matchId must be a u64');
    const key = id.toString();
    const have = this.cfg.store.get(key);
    if (have) return this.opened(have);

    let player: bigint, formHome: number, formAway: number;
    if (this.cfg.trustChain) {
      const m = await this.cfg.chain.getMatch(id);
      if (!m) throw new BotError(404, 'unknown_match', 'no such match on-chain');
      if (m.status !== 0 || m.turn !== 0) throw new BotError(409, 'not_open', 'match is not a fresh active match');
      if (req.player !== undefined && parseFelt(req.player, 'player') !== m.player) throw new BotError(403, 'wrong_player', 'player does not match the on-chain match');
      ({ player, formHome, formAway } = { player: m.player, formHome: m.formHome, formAway: m.formAway });
    } else {
      player = parseFelt(req.player, 'player');
      formHome = Number(req.formation); formAway = Number(req.oppFormation);
      if (![formHome, formAway].every((f) => Number.isInteger(f) && f >= 0 && f < 4)) throw new BotError(400, 'bad_input', 'formations must be 0..3');
    }
    if (this.cfg.store.ids().length >= (this.cfg.maxActive ?? 5000)) throw new BotError(503, 'busy', 'too many active matches');
    const rec: MatchRec = {
      matchId: key, player: hex(player), formHome, formAway, aiSeed: Number(this.cfg.crypto.randomFelt() % 4294967296n),
      core: R.newCore(formHome, formAway), history: { home: [], away: [] }, turns: {}, createdAt: this.now(),
    };
    this.cfg.store.put(rec);
    return this.opened(rec);
  }
  private opened(r: MatchRec) { return { botKey: hex(this.botKey), formation: r.formHome, oppFormation: r.formAway, turn: r.core.turn }; }

  private load(matchId: unknown): { rec: MatchRec; id: bigint } {
    const id = parseFelt(matchId, 'matchId');
    const rec = this.cfg.store.get(id.toString());
    if (!rec) throw new BotError(404, 'unknown_match', 'open the match first');
    return { rec, id };
  }

  /** Step 1: the player's commit arrives; the bot picks its read, commits and signs the pair. One answer per turn, ever. */
  commit(req: { matchId?: unknown; turn?: unknown; hp?: unknown }) {
    const { rec, id } = this.load(req.matchId);
    const turn = parseTurn(req.turn), hp = parseFelt(req.hp, 'hp');
    if (hp === 0n) throw new BotError(400, 'bad_input', 'hp must be non-zero');
    const prev = rec.turns[turn];
    if (prev) {
      // a retry of the same commit gets the same signature back; a different commit for this turn is refused
      if (BigInt(prev.hp) === hp) return { hb: prev.hb, sigR: prev.sigR, sigS: prev.sigS };
      throw new BotError(409, 'already_signed', 'a different commit was already signed for this turn');
    }
    if (rec.core.finished) throw new BotError(409, 'finished', 'match is over');
    if (turn !== rec.core.turn) throw new BotError(409, 'wrong_turn', `expected turn ${rec.core.turn}`);

    const c = this.cfg.crypto;
    const read = chooseBotRead({ core: rec.core, history: rec.history, aiSeed: rec.aiSeed });
    const salt = c.randomFelt();
    const hb = commitHash(c, read, salt, this.botKey, id, turn);
    const sig = c.sign(turnMessage(c, id, turn, hp, hb), this.cfg.privateKey);
    const t: TurnRec = { hp: hex(hp), hb: hex(hb), botRead: read, botSalt: hex(salt), sigR: hex(sig.r), sigS: hex(sig.s) };
    rec.turns[turn] = t;
    this.cfg.store.put(rec);
    return { hb: t.hb, sigR: t.sigR, sigS: t.sigS };
  }

  /** Step 2: the player reveals. Only a reveal that matches the commit and is legal gets the bot's read back. */
  reveal(req: { matchId?: unknown; turn?: unknown; read?: unknown; salt?: unknown }) {
    const { rec, id } = this.load(req.matchId);
    const turn = parseTurn(req.turn), salt = parseFelt(req.salt, 'salt');
    const read = Number(req.read);
    if (!Number.isInteger(read) || read < 0 || read > 8) throw new BotError(400, 'bad_input', 'read must be 0..8');
    const t = rec.turns[turn];
    if (!t) throw new BotError(409, 'commit_first', 'no signed commit for this turn');
    const answer = (f: boolean) => ({ read: t.botRead, salt: t.botSalt, finished: f });
    if (t.revealed) { // retry of an accepted reveal
      if (t.revealed.homeRead === read && BigInt(t.revealed.homeSalt) === salt) return answer(rec.core.finished && turn === R.TOTAL_TURNS - 1);
      throw new BotError(409, 'already_revealed', 'this turn was already revealed');
    }
    if (turn !== rec.core.turn) throw new BotError(409, 'wrong_turn', `expected turn ${rec.core.turn}`);
    const c = this.cfg.crypto;
    if (commitHash(c, read, salt, BigInt(rec.player), id, turn) !== BigInt(t.hp)) throw new BotError(400, 'bad_reveal', 'reveal does not match the commit');
    if (!R.isLegal(rec.core, R.HOME, read)) {
      console.log(`illegal_read match=${id} turn=${turn} read=${read} possession=${rec.core.possession} phase=${rec.core.phase} form=${rec.core.formHome} legal=${R.legalReads(rec.core, R.HOME).join(',')}`);
      throw new BotError(400, 'illegal_read', 'that read is not available now');
    }

    t.revealed = { homeRead: read, homeSalt: hex(salt) };
    const [roll10, zoneBit] = rollFor(c, salt, BigInt(t.botSalt), id, turn);
    rec.core = R.step(rec.core, read, t.botRead, roll10, zoneBit).core;
    rec.history.home.push(read); rec.history.away.push(t.botRead);
    this.cfg.store.put(rec);
    return answer(rec.core.finished);
  }

  /** Forget finished or abandoned matches older than `ttlMs`. Returns how many were dropped. */
  prune(ttlMs: number): number {
    let n = 0;
    for (const id of this.cfg.store.ids()) { const r = this.cfg.store.get(id); if (r && this.now() - r.createdAt > ttlMs) { this.cfg.store.delete(id); n++; } }
    return n;
  }
}
