// Plays one match against a running bot with random legal reads, replays it the way settle_match will, prints the result.
//   terminal 1: ALLOW_STUB_CRYPTO=1 ALLOW_NO_CHAIN=1 BOT_PRIVATE_KEY=0x1234 npm run dev
//   terminal 2: ALLOW_STUB_CRYPTO=1 npm run sim
import * as R from '../../../reference/rules-int';
import { playMatch } from '../src/client';
import { starknetCrypto, stubCrypto } from '../src/crypto';

const crypto = process.env.ALLOW_STUB_CRYPTO === '1' ? stubCrypto() : await starknetCrypto();
const { turns, core, botKey } = await playMatch({
  baseUrl: process.env.BOT_URL ?? 'http://localhost:8787', crypto, matchId: BigInt(process.env.MATCH_ID ?? Date.now()), player: 0x1111n,
  formation: 0, oppFormation: 1, devOpen: process.env.ALLOW_NO_CHAIN !== '0',
  choose: (c) => { const l = R.legalReads(c, R.HOME); return l[Math.floor(Math.random() * l.length)]; },
});
console.log(`full time ${core.scoreHome}-${core.scoreAway} after ${turns.length} turns; settlement replay agrees; bot key ${'0x' + botKey.toString(16)}`);
