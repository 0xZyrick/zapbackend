import type { Crypto } from './crypto';
import * as R from '../../../reference/rules-int';

/** Everything here mirrors contracts/zap_game/src/{rules,game}.cairo; gen-settle-vector.ts is the cross-check. */

/** 'ZAP_TURN_V1' as a short string felt. */
export const TURN_DOMAIN = BigInt('0x' + Buffer.from('ZAP_TURN_V1').toString('hex'));

/** poseidon(read, salt, who, match_id, turn). `who` = the player's account address, or the bot's public key. */
export const commitHash = (c: Crypto, read: number, salt: bigint, who: bigint, matchId: bigint, turn: number): bigint =>
  c.poseidon([BigInt(read), salt, who, matchId, BigInt(turn)]);

/** What the bot signs each turn, after seeing the player's commit and before the player reveals. */
export const turnMessage = (c: Crypto, matchId: bigint, turn: number, playerCommit: bigint, botCommit: bigint): bigint =>
  c.poseidon([TURN_DOMAIN, matchId, BigInt(turn), playerCommit, botCommit]);

/** Roll 0..999 and zone coin 0/1 from both salts. */
export const rollFor = (c: Crypto, homeSalt: bigint, awaySalt: bigint, matchId: bigint, turn: number): [number, number] => [
  Number(c.poseidon([homeSalt, awaySalt, matchId, BigInt(turn)]) % 1000n),
  Number(c.poseidon([homeSalt, awaySalt, matchId, BigInt(turn), 1n]) % 2n),
];

/** One turn as sent to settle_match. */
export interface TurnRecord { homeRead: number; homeSalt: bigint; awayRead: number; awaySalt: bigint; sigR: bigint; sigS: bigint }

/**
 * The same checks settle_match makes on-chain: rebuild both commits from the reveals, verify the bot's signature
 * on each turn, check read legality and replay the rules. Throws on the first problem, returns the final core.
 */
export function verifySettlement(
  c: Crypto,
  o: { matchId: bigint; player: bigint; botKey: bigint; formHome: number; formAway: number; turns: TurnRecord[] },
): R.Core {
  if (o.turns.length !== R.TOTAL_TURNS) throw new Error('bad transcript');
  let core = R.newCore(o.formHome, o.formAway);
  o.turns.forEach((t, turn) => {
    const hp = commitHash(c, t.homeRead, t.homeSalt, o.player, o.matchId, turn);
    const hb = commitHash(c, t.awayRead, t.awaySalt, o.botKey, o.matchId, turn);
    if (!c.verify(turnMessage(c, o.matchId, turn, hp, hb), o.botKey, t.sigR, t.sigS)) throw new Error(`bad signature in turn ${turn}`);
    if (!R.isLegal(core, R.HOME, t.homeRead) || !R.isLegal(core, R.AWAY, t.awayRead)) throw new Error(`illegal read in turn ${turn}`);
    const [roll10, zoneBit] = rollFor(c, t.homeSalt, t.awaySalt, o.matchId, turn);
    core = R.step(core, t.homeRead, t.awayRead, roll10, zoneBit).core;
  });
  return core;
}
