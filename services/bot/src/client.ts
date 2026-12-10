import * as R from '../../../reference/rules-int';
import type { Crypto } from './crypto';
import { commitHash, rollFor, turnMessage, verifySettlement, type TurnRecord } from './protocol';

/**
 * Reference player client: the other half of the protocol, and the seed of the SDK's client module.
 * Secrets rule: the salt and read stay in this function until the reveal request; only `hp` goes out before.
 */
export async function playMatch(o: {
  baseUrl: string; crypto: Crypto; matchId: bigint; player: bigint;
  formation: number; oppFormation: number; choose: (core: R.Core) => number;
  /** dev bot without a chain needs the player and formations in the open request */
  devOpen?: boolean; fetchFn?: typeof fetch;
}): Promise<{ turns: TurnRecord[]; core: R.Core; botKey: bigint }> {
  const f = o.fetchFn ?? fetch, c = o.crypto;
  const post = async (path: string, body: Record<string, unknown>) => {
    const r = await f(o.baseUrl + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const j = (await r.json()) as Record<string, string>;
    if (!r.ok) throw new Error(`${path}: ${r.status} ${j.error}`);
    return j;
  };
  const id = o.matchId.toString();
  const opened = await post('/match', o.devOpen ? { matchId: id, player: '0x' + o.player.toString(16), formation: o.formation, oppFormation: o.oppFormation } : { matchId: id, player: '0x' + o.player.toString(16) });
  const botKey = BigInt(opened.botKey);
  let core = R.newCore(o.formation, o.oppFormation); const turns: TurnRecord[] = [];

  while (!core.finished) {
    const turn = core.turn, read = o.choose(core), salt = c.randomFelt();
    const hp = commitHash(c, read, salt, o.player, o.matchId, turn);
    const a = await post('/commit', { matchId: id, turn, hp: '0x' + hp.toString(16) }); // hash only
    const hb = BigInt(a.hb), sigR = BigInt(a.sigR), sigS = BigInt(a.sigS);
    if (!c.verify(turnMessage(c, o.matchId, turn, hp, hb), botKey, sigR, sigS)) throw new Error('bot signature does not verify');
    const b = await post('/reveal', { matchId: id, turn, read, salt: '0x' + salt.toString(16) }); // the secret leaves only now
    const awayRead = Number(b.read), awaySalt = BigInt(b.salt);
    if (commitHash(c, awayRead, awaySalt, botKey, o.matchId, turn) !== hb) throw new Error('bot reveal does not match its commit');
    const [roll10, zoneBit] = rollFor(c, salt, awaySalt, o.matchId, turn);
    core = R.step(core, read, awayRead, roll10, zoneBit).core;
    turns.push({ homeRead: read, homeSalt: salt, awayRead, awaySalt, sigR, sigS });
  }
  // exactly what settle_match will check on-chain
  const checked = verifySettlement(c, { matchId: o.matchId, player: o.player, botKey, formHome: o.formation, formAway: o.oppFormation, turns });
  if (JSON.stringify(checked) !== JSON.stringify(core)) throw new Error('local replay disagrees with the settlement replay');
  return { turns, core, botKey };
}
