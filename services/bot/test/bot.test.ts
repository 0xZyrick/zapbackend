import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import * as R from '../../../reference/rules-int';
import { Bot, BotError } from '../src/bot';
import type { ChainMatch, ChainReader } from '../src/chain';
import { NoChain } from '../src/chain';
import { playMatch } from '../src/client';
import { stubCrypto } from '../src/crypto';
import { commitHash, verifySettlement } from '../src/protocol';
import { createBotServer } from '../src/server';
import { FileStore, MemoryStore } from '../src/store';

const crypto = stubCrypto();
const PRIV = 0x1234n, PLAYER = 0x1111n;
const randomLegal = (c: R.Core) => { const l = R.legalReads(c, R.HOME); return l[Math.floor(Math.random() * l.length)]; };
const mkBot = (o: Partial<ConstructorParameters<typeof Bot>[0]> = {}) => new Bot({ crypto, privateKey: PRIV, store: new MemoryStore(), chain: new NoChain(), trustChain: false, ...o });
const open = (b: Bot, id = '1') => b.openMatch({ matchId: id, player: '0x1111', formation: 0, oppFormation: 1 });
const hp = (read: number, salt: bigint, id = 1n, turn = 0) => commitHash(crypto, read, salt, PLAYER, id, turn);
const hexs = (x: bigint) => '0x' + x.toString(16);
const rejects = (fn: () => unknown, code: string) => assert.throws(fn, (e: unknown) => e instanceof BotError && e.code === code, code);

describe('full matches over HTTP', () => {
  let server: ReturnType<typeof createBotServer>, base = '';
  before(async () => { server = createBotServer(mkBot()); await new Promise<void>((r) => server.listen(0, r)); base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`; });
  after(() => server.close());

  it('plays 20 turns; the transcript passes the same checks settle_match makes', async () => {
    const m = await playMatch({ baseUrl: base, crypto, matchId: 11n, player: PLAYER, formation: 0, oppFormation: 1, choose: randomLegal, devOpen: true });
    assert.equal(m.turns.length, 20); assert.ok(m.core.finished);
  });

  it('works for every formation pairing', async () => {
    let id = 100n;
    for (let fh = 0; fh < 4; fh++) for (let fa = 0; fa < 4; fa++) {
      const m = await playMatch({ baseUrl: base, crypto, matchId: id++, player: PLAYER, formation: fh, oppFormation: fa, choose: randomLegal, devOpen: true });
      assert.ok(m.core.finished);
    }
  });

  it('a tampered transcript is rejected by the settlement replay', async () => {
    const m = await playMatch({ baseUrl: base, crypto, matchId: 12n, player: PLAYER, formation: 0, oppFormation: 1, choose: randomLegal, devOpen: true });
    const o = { matchId: 12n, player: PLAYER, botKey: m.botKey, formHome: 0, formAway: 1 };
    assert.doesNotThrow(() => verifySettlement(crypto, { ...o, turns: m.turns }));
    const swapped = m.turns.map((t, i) => (i === 3 ? { ...t, homeRead: R.legalReads(R.newCore(0, 1), R.HOME).find((r) => r !== t.homeRead)! } : t));
    assert.throws(() => verifySettlement(crypto, { ...o, turns: swapped }), /bad signature in turn 3/);
    assert.throws(() => verifySettlement(crypto, { ...o, turns: m.turns.slice(0, 19) }), /bad transcript/);
    assert.throws(() => verifySettlement(crypto, { ...o, player: 0x2222n, turns: m.turns }), /bad signature/);
  });
});

describe('the one-signature rule and ordering', () => {
  it('signs one commit per turn: a retry gets the same answer, a different commit is refused', () => {
    const b = mkBot(); open(b);
    const a1 = b.commit({ matchId: '1', turn: 0, hp: hexs(hp(0, 5n)) });
    const a2 = b.commit({ matchId: '1', turn: 0, hp: hexs(hp(0, 5n)) });
    assert.deepEqual(a1, a2);
    rejects(() => b.commit({ matchId: '1', turn: 0, hp: hexs(hp(1, 6n)) }), 'already_signed');
  });
  it('refuses a reveal before a commit and a commit for the wrong turn', () => {
    const b = mkBot(); open(b);
    rejects(() => b.reveal({ matchId: '1', turn: 0, read: 0, salt: '0x5' }), 'commit_first');
    rejects(() => b.commit({ matchId: '1', turn: 1, hp: hexs(hp(0, 5n, 1n, 1)) }), 'wrong_turn');
  });
  it('a reveal that does not match the commit gets nothing back, and the bot does not move on', () => {
    const b = mkBot(); open(b);
    b.commit({ matchId: '1', turn: 0, hp: hexs(hp(0, 5n)) });
    for (const bad of [{ read: 0, salt: '0x6' }, { read: 1, salt: '0x5' }]) rejects(() => b.reveal({ matchId: '1', turn: 0, ...bad }), 'bad_reveal');
    const ok = b.reveal({ matchId: '1', turn: 0, read: 0, salt: '0x5' });
    assert.ok('read' in ok);
  });
  it('an illegal read is refused even with a matching commit', () => {
    const b = mkBot(); open(b);
    b.commit({ matchId: '1', turn: 0, hp: hexs(hp(6, 5n)) }); // PRESS is a defender read, the player attacks first
    rejects(() => b.reveal({ matchId: '1', turn: 0, read: 6, salt: '0x5' }), 'illegal_read');
  });
  it('a retried reveal returns the same answer and does not advance the match twice', () => {
    const b = mkBot(); open(b);
    b.commit({ matchId: '1', turn: 0, hp: hexs(hp(0, 5n)) });
    const r1 = b.reveal({ matchId: '1', turn: 0, read: 0, salt: '0x5' });
    const r2 = b.reveal({ matchId: '1', turn: 0, read: 0, salt: '0x5' });
    assert.deepEqual(r1, r2);
    const next = b.commit({ matchId: '1', turn: 1, hp: hexs(hp(0, 7n, 1n, 1)) });
    assert.ok(next.hb); // the match is on turn 1, exactly once
  });
  it('the bot commits without knowing the player: its answer to a commit does not depend on the hash', () => {
    // same match state, two different player commits on separate bots with the same ai seed: same bot read
    const mk = () => { const s = new MemoryStore(); const b = mkBot({ store: s }); open(b); const r = s.get('1')!; r.aiSeed = 42; s.put(r); return { b, s }; };
    const x = mk(), y = mk();
    x.b.commit({ matchId: '1', turn: 0, hp: hexs(hp(0, 5n)) }); y.b.commit({ matchId: '1', turn: 0, hp: hexs(hp(2, 99n)) });
    assert.equal(x.s.get('1')!.turns['0'].botRead, y.s.get('1')!.turns['0'].botRead);
  });
});

describe('who may open a match', () => {
  const chain = (m: ChainMatch | null): ChainReader => ({ getMatch: async () => m });
  const good: ChainMatch = { player: PLAYER, status: 0, turn: 0, formHome: 2, formAway: 3 };
  it('takes the player and formations from the chain, not from the request', async () => {
    const b = mkBot({ chain: chain(good), trustChain: true });
    const r = await b.openMatch({ matchId: '7', player: '0x1111', formation: 0, oppFormation: 0 });
    assert.equal(r.formation, 2); assert.equal(r.oppFormation, 3);
  });
  it('refuses unknown, finished and someone-else matches', async () => {
    await assert.rejects(mkBot({ chain: chain(null), trustChain: true }).openMatch({ matchId: '7' }), { code: 'unknown_match' });
    await assert.rejects(mkBot({ chain: chain({ ...good, status: 1 }), trustChain: true }).openMatch({ matchId: '7' }), { code: 'not_open' });
    await assert.rejects(mkBot({ chain: chain(good), trustChain: true }).openMatch({ matchId: '7', player: '0x9999' }), { code: 'wrong_player' });
  });
  it('refuses bad input and a full bot', async () => {
    const b = mkBot({ maxActive: 1 });
    await assert.rejects(b.openMatch({ matchId: 'abc' }), { code: 'bad_input' });
    await assert.rejects(b.openMatch({ matchId: '0' }), { code: 'bad_input' });
    await open(b, '1');
    await assert.rejects(open(b, '2'), { code: 'busy' });
  });
});

describe('restart and the AI', () => {
  it('a restart in the middle of a match changes nothing (matches are stored on disk)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'zapbot-'));
    try {
      const b1 = mkBot({ store: new FileStore(dir) }); await open(b1);
      b1.commit({ matchId: '1', turn: 0, hp: hexs(hp(0, 5n)) });
      const reply = b1.reveal({ matchId: '1', turn: 0, read: 0, salt: '0x5' });
      const signed = b1.commit({ matchId: '1', turn: 1, hp: hexs(hp(0, 8n, 1n, 1)) });
      const b2 = mkBot({ store: new FileStore(dir) }); // a new process
      assert.deepEqual(b2.reveal({ matchId: '1', turn: 0, read: 0, salt: '0x5' }), reply);
      assert.deepEqual(b2.commit({ matchId: '1', turn: 1, hp: hexs(hp(0, 8n, 1n, 1)) }), signed);
      rejects(() => b2.commit({ matchId: '1', turn: 1, hp: hexs(hp(1, 9n, 1n, 1)) }), 'already_signed');
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
  it('the AI only ever plays legal reads, over 60 full matches (the client replays each with legality checks)', async () => {
    const server = createBotServer(mkBot()); await new Promise<void>((r) => server.listen(0, r));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    try {
      for (let m = 0; m < 60; m++) {
        const r = await playMatch({ baseUrl: base, crypto, matchId: BigInt(1000 + m), player: PLAYER, formation: m % 4, oppFormation: (m * 3) % 4, choose: randomLegal, devOpen: true });
        assert.ok(r.core.finished);
      }
    } finally { server.close(); }
  });
});
