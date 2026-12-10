use starknet::ContractAddress;
use starknet::testing::{set_block_timestamp, set_caller_address};
use crate::game::{TurnRecord, ZapGame};
use crate::game::ZapGame::ZapGameImpl;
use crate::rules::{commit_hash, is_legal, new_core, roll_for, step};

pub const BOT_KEY: felt252 = 0xB0B;

fn addr(v: felt252) -> ContractAddress {
    v.try_into().unwrap()
}
fn owner() -> ContractAddress {
    addr(0x0A)
}
fn bot() -> ContractAddress {
    addr(0xB0)
}
pub fn player() -> ContractAddress {
    addr(0x1111)
}
fn stranger() -> ContractAddress {
    addr(0x9999)
}

pub fn setup_with_key(key: felt252) -> ZapGame::ContractState {
    let mut state = ZapGame::contract_state_for_testing();
    ZapGame::constructor(ref state, owner(), bot(), key);
    set_block_timestamp(100);
    state
}

fn setup() -> ZapGame::ContractState {
    setup_with_key(BOT_KEY)
}

pub fn registered(ref state: ZapGame::ContractState) {
    set_caller_address(player());
    state.register_club('Lagos United');
}

/// registered player, match 1 started: 4-3-3 against a 4-3-3 bot
fn started(ref state: ZapGame::ContractState) -> u64 {
    registered(ref state);
    state.start_match(0, 3, 0)
}

fn commit_both(ref state: ZapGame::ContractState, id: u64, hr: u8, hs: felt252, ar: u8, as_: felt252) {
    let turn = state.get_match(id).core.turn;
    set_caller_address(player());
    state.commit(id, commit_hash(hr, hs, player().into(), id, turn));
    set_caller_address(bot());
    state.commit(id, commit_hash(ar, as_, bot().into(), id, turn));
}

fn reveal_both(ref state: ZapGame::ContractState, id: u64, hr: u8, hs: felt252, ar: u8, as_: felt252) {
    set_caller_address(player());
    state.reveal(id, hr, hs);
    set_caller_address(bot());
    state.reveal(id, ar, as_);
}

/// the lowest legal read id for a side right now
fn first_legal(ref state: ZapGame::ContractState, id: u64, side: u8) -> u8 {
    let cr = state.get_match(id).core;
    let mut r: u8 = 0;
    while !is_legal(cr, side, r) {
        r += 1;
    }
    r
}

#[test]
fn register_and_rename() {
    let mut state = setup();
    registered(ref state);
    let c = state.get_club(player());
    assert(c.registered && c.name == 'Lagos United', 'registered');
    state.rename_club('Ikeja Rovers');
    assert(state.get_club(player()).name == 'Ikeja Rovers', 'renamed');
}

#[test]
#[should_panic(expected: ('already registered',))]
fn cannot_register_twice() {
    let mut state = setup();
    registered(ref state);
    state.register_club('Again');
}

#[test]
#[should_panic(expected: ('bad name',))]
fn empty_name_rejected() {
    let mut state = setup();
    set_caller_address(player());
    state.register_club(0);
}

#[test]
#[should_panic(expected: ('register first',))]
fn must_register_before_match() {
    let mut state = setup();
    set_caller_address(player());
    state.start_match(0, 0, 0);
}

#[test]
#[should_panic(expected: ('bad formation',))]
fn bad_formation_rejected() {
    let mut state = setup();
    registered(ref state);
    state.start_match(4, 0, 0);
}

#[test]
fn start_match_opens_commit_stage() {
    let mut state = setup();
    let id = started(ref state);
    assert(id == 1, 'first id');
    let m = state.get_match(id);
    assert(m.player == player() && m.status == 0 && m.stage == 0, 'match open');
    assert(m.deadline == 5500, 'settle window');
    assert(m.core == new_core(0, 0), 'fresh core');
    assert(state.get_active_match(player()) == 1, 'active');
}

#[test]
fn one_turn_resolves_with_the_rules() {
    let mut state = setup();
    let id = started(ref state);
    // turn 0, player has the ball in midfield: DRIVE (0) against the bot's COVER... bot is the defender, so COVER (7)
    commit_both(ref state, id, 0, 111, 7, 222);
    assert(state.get_match(id).stage == 1, 'reveal stage');
    reveal_both(ref state, id, 0, 111, 7, 222);

    let (roll10, zone_bit) = roll_for(111, 222, id, 0);
    let (expect, _) = step(new_core(0, 0), 0, 7, roll10, zone_bit);
    let m = state.get_match(id);
    assert(m.core == expect, 'state equals rules');
    assert(m.core.turn == 1 && m.stage == 0, 'next turn commit stage');
    let p = state.get_pending(id);
    assert(p.home_commit == 0 && !p.home_revealed, 'pending cleared');
}

#[test]
#[should_panic(expected: ('player reveals first',))]
fn bot_cannot_reveal_before_player() {
    let mut state = setup();
    let id = started(ref state);
    commit_both(ref state, id, 0, 111, 7, 222);
    set_caller_address(bot());
    state.reveal(id, 7, 222);
}

#[test]
#[should_panic(expected: ('bad reveal',))]
fn reveal_must_match_commit() {
    let mut state = setup();
    let id = started(ref state);
    commit_both(ref state, id, 0, 111, 7, 222);
    set_caller_address(player());
    state.reveal(id, 0, 112);
}

#[test]
#[should_panic(expected: ('bad reveal',))]
fn cannot_swap_read_after_commit() {
    let mut state = setup();
    let id = started(ref state);
    commit_both(ref state, id, 0, 111, 7, 222);
    set_caller_address(player());
    state.reveal(id, 1, 111);
}

#[test]
#[should_panic(expected: ('illegal read',))]
fn read_must_fit_role_and_formation() {
    let mut state = setup();
    let id = started(ref state);
    // the player attacks in midfield, PRESS (6) is a defender read
    commit_both(ref state, id, 6, 111, 7, 222);
    set_caller_address(player());
    state.reveal(id, 6, 111);
}

#[test]
#[should_panic(expected: ('not a player',))]
fn stranger_cannot_commit() {
    let mut state = setup();
    let id = started(ref state);
    set_caller_address(stranger());
    state.commit(id, 5);
}

#[test]
#[should_panic(expected: ('already committed',))]
fn cannot_commit_twice() {
    let mut state = setup();
    let id = started(ref state);
    set_caller_address(player());
    state.commit(id, 5);
    state.commit(id, 6);
}

#[test]
#[should_panic(expected: ('wrong stage',))]
fn cannot_reveal_before_both_commit() {
    let mut state = setup();
    let id = started(ref state);
    set_caller_address(player());
    state.commit(id, commit_hash(0, 111, player().into(), id, 0));
    state.reveal(id, 0, 111);
}

#[test]
fn full_match_plays_to_the_end() {
    let mut state = setup();
    let id = started(ref state);
    let mut turn: u8 = 0;
    while turn < 20 {
        let hr = first_legal(ref state, id, 0);
        let ar = first_legal(ref state, id, 1);
        let hs: felt252 = 1000 + turn.into();
        let a_s: felt252 = 5000 + turn.into();
        commit_both(ref state, id, hr, hs, ar, a_s);
        reveal_both(ref state, id, hr, hs, ar, a_s);
        turn += 1;
    }
    let m = state.get_match(id);
    assert(m.status == 1 && m.core.finished && m.core.turn == 20, 'finished');
    assert(state.get_active_match(player()) == 0, 'active cleared');
    let c = state.get_club(player());
    assert(c.wins + c.draws + c.losses == 1, 'one result recorded');
    let gf: u32 = m.core.score_home.into();
    assert(c.goals_for == gf, 'goals for');
}

#[test]
fn player_timeout_is_a_forfeit() {
    let mut state = setup();
    let id = started(ref state);
    set_block_timestamp(5501);
    state.claim_timeout(id);
    assert(state.get_match(id).status == 2, 'forfeited');
    assert(state.get_club(player()).losses == 1, 'loss recorded');
    assert(state.get_active_match(player()) == 0, 'active cleared');
}

#[test]
fn bot_timeout_cancels_without_a_loss() {
    let mut state = setup();
    let id = started(ref state);
    set_caller_address(player());
    state.commit(id, commit_hash(0, 111, player().into(), id, 0));
    set_block_timestamp(161);
    state.claim_timeout(id);
    assert(state.get_match(id).status == 3, 'cancelled');
    assert(state.get_club(player()).losses == 0, 'no loss');
}

#[test]
#[should_panic(expected: ('window still open',))]
fn timeout_needs_the_deadline() {
    let mut state = setup();
    let id = started(ref state);
    state.claim_timeout(id);
}

#[test]
fn abandon_counts_as_a_loss() {
    let mut state = setup();
    let id = started(ref state);
    set_caller_address(player());
    state.abandon_match(id);
    assert(state.get_match(id).status == 2, 'forfeited');
    assert(state.get_club(player()).losses == 1, 'loss');
}

#[test]
fn starting_a_new_match_gives_up_the_old_one() {
    let mut state = setup();
    let first = started(ref state);
    set_caller_address(player());
    let second = state.start_match(1, 2, 3);
    assert(second == first + 1, 'new id');
    assert(state.get_match(first).status == 2, 'old forfeited');
    assert(state.get_active_match(player()) == second, 'new active');
}

#[test]
fn only_the_owner_sets_the_bot() {
    let mut state = setup();
    set_caller_address(owner());
    state.set_bot(addr(0xB1));
    assert(state.get_bot() == addr(0xB1), 'bot changed');
}

#[test]
#[should_panic(expected: ('not owner',))]
fn stranger_cannot_set_the_bot() {
    let mut state = setup();
    set_caller_address(stranger());
    state.set_bot(addr(0xB1));
}

// ---- off-chain play, settled once ----
// Success-path settlement needs real Stark signatures: it is generated into settle_vector.cairo by
// reference/gen-settle-vector.ts (run on a machine with starknet.js). The checks below need no signing.

fn junk_transcript() -> Array<TurnRecord> {
    let mut a: Array<TurnRecord> = array![];
    let mut i: u32 = 0;
    while i < 20 {
        a.append(TurnRecord { home_read: 0, home_salt: 1, away_read: 7, away_salt: 2, sig_r: 3, sig_s: 4 });
        i += 1;
    }
    a
}

#[test]
#[should_panic(expected: ('bad signature',))]
fn settle_rejects_a_forged_signature() {
    let mut state = setup();
    let id = started(ref state);
    set_caller_address(player());
    state.settle_match(id, junk_transcript());
}

#[test]
#[should_panic(expected: ('bad transcript',))]
fn settle_needs_exactly_20_turns() {
    let mut state = setup();
    let id = started(ref state);
    set_caller_address(player());
    state.settle_match(id, array![]);
}

#[test]
#[should_panic(expected: ('not your match',))]
fn only_the_player_settles() {
    let mut state = setup();
    let id = started(ref state);
    set_caller_address(stranger());
    state.settle_match(id, junk_transcript());
}

#[test]
#[should_panic(expected: ('window closed',))]
fn settle_after_the_window_is_refused() {
    let mut state = setup();
    let id = started(ref state);
    set_block_timestamp(5501);
    set_caller_address(player());
    state.settle_match(id, junk_transcript());
}

#[test]
#[should_panic(expected: ('on-chain turns started',))]
fn settle_refused_once_on_chain_turns_began() {
    let mut state = setup();
    let id = started(ref state);
    set_caller_address(player());
    state.commit(id, commit_hash(0, 111, player().into(), id, 0));
    state.settle_match(id, junk_transcript());
}

#[test]
fn unsettled_match_is_forfeited_by_the_next_start() {
    let mut state = setup();
    let first = started(ref state);
    set_block_timestamp(5501);
    set_caller_address(player());
    state.start_match(0, 0, 0);
    assert(state.get_match(first).status == 2, 'forfeited');
    assert(state.get_club(player()).losses == 1, 'loss');
}

#[test]
fn owner_sets_the_bot_key() {
    let mut state = setup();
    set_caller_address(owner());
    state.set_bot_key(0xABC);
    assert(state.get_bot_key() == 0xABC, 'key changed');
}

#[test]
#[should_panic(expected: ('not owner',))]
fn stranger_cannot_set_the_bot_key() {
    let mut state = setup();
    set_caller_address(stranger());
    state.set_bot_key(0xABC);
}

#[test]
#[should_panic(expected: ('bot key not set',))]
fn no_match_without_a_bot_key() {
    let mut state = setup_with_key(0);
    registered(ref state);
    state.start_match(0, 0, 0);
}
