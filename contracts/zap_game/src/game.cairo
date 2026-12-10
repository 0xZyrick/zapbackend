/// ZapGame: the whole single-player game in one plain Starknet contract (no Dojo, no Torii).
///
/// One contract on purpose: a session key can target exactly one contract, so everything a player's
/// session calls (register_club, start_match, commit, reveal, claim_timeout, abandon_match) lives here.
///
/// Single player = the player (home) against a bot (away). The bot is a server-held account set by the
/// owner. Every turn is a real commit/reveal between the two, so neither side can see the other's read
/// before both are locked in. Order: both commit, the PLAYER reveals first, the bot reveals second and
/// that second reveal resolves the turn on-chain with the rules in rules.cairo.
///
/// Trust: the bot cannot change its read after committing. It can only stall; a stalled bot cancels the
/// match without a loss for the player. A stalled player forfeits (counts as a loss).
/// Randomness: roll = poseidon(home_salt, away_salt, match_id, turn). Both salts are fixed by the commits
/// and hidden until revealed, so neither side can steer or precompute the roll.
///
/// Reads are sent only as hashes until the reveal. An on-chain commit's calldata is [match_id, hash].
///
/// Two ways to play a match (a match uses one or the other):
///  1. Signed off-chain, settled once (the normal path, no chain latency while playing):
///     start_match (1 call), then 20 turns over a socket, then settle_match (1 call).
///     Per turn: the player sends h_p = commit_hash(read, salt, player, id, turn); the bot answers with
///     h_b = commit_hash(read, salt, bot_key, id, turn) and a signature over turn_message(id, turn, h_p, h_b);
///     the player reveals, then the bot reveals. settle_match replays the 20 turns from the transcript and
///     verifies the bot's signatures, every reveal against its hash, read legality and the rules.
///     A match not settled within SETTLE_WINDOW of start_match is a forfeit (claim_timeout, or the
///     player's next start_match). The bot must sign at most one player commit per (match, turn).
///  2. On-chain commit/reveal every turn (fallback / dispute path): commit, reveal below.
///     settle_match is refused once an on-chain turn has begun.
use starknet::ContractAddress;
use crate::rules::Core;

#[derive(Drop, Copy, Serde, starknet::Store, PartialEq, Debug)]
pub struct Club {
    pub name: felt252,
    pub registered: bool,
    pub wins: u32,
    pub draws: u32,
    pub losses: u32,
    pub goals_for: u32,
    pub goals_against: u32,
}

/// status: 0 active, 1 finished, 2 forfeited by the player, 3 cancelled (bot stalled)
/// stage: 0 waiting for commits, 1 waiting for reveals
#[derive(Drop, Copy, Serde, starknet::Store, PartialEq, Debug)]
pub struct GameMatch {
    pub player: ContractAddress,
    pub opponent: u8,
    pub status: u8,
    pub stage: u8,
    pub deadline: u64,
    pub core: Core,
}

/// The commits and reveals of the turn in progress. Cleared when the turn resolves.
#[derive(Drop, Copy, Serde, starknet::Store, PartialEq, Debug)]
pub struct Pending {
    pub home_commit: felt252,
    pub away_commit: felt252,
    pub home_revealed: bool,
    pub away_revealed: bool,
    pub home_read: u8,
    pub away_read: u8,
    pub home_salt: felt252,
    pub away_salt: felt252,
}

/// One turn of an off-chain transcript: both reveals and the bot's countersignature of the two commits.
#[derive(Drop, Copy, Serde, PartialEq, Debug)]
pub struct TurnRecord {
    pub home_read: u8,
    pub home_salt: felt252,
    pub away_read: u8,
    pub away_salt: felt252,
    pub sig_r: felt252,
    pub sig_s: felt252,
}

#[starknet::interface]
pub trait IZapGame<TContractState> {
    // player (all callable through a session key)
    fn register_club(ref self: TContractState, name: felt252);
    fn rename_club(ref self: TContractState, name: felt252);
    /// Starts a match against the bot. Forfeits the player's previous unfinished match, if any.
    fn start_match(ref self: TContractState, formation: u8, opponent: u8, opp_formation: u8) -> u64;
    /// Finishes a match played off-chain: 20 turn records, verified and replayed here.
    fn settle_match(ref self: TContractState, match_id: u64, turns: Array<TurnRecord>);
    fn commit(ref self: TContractState, match_id: u64, hash: felt252);
    fn reveal(ref self: TContractState, match_id: u64, read: u8, salt: felt252);
    /// Player gives up the match (counts as a loss).
    fn abandon_match(ref self: TContractState, match_id: u64);
    /// Anyone can push a stalled match forward once the deadline has passed.
    fn claim_timeout(ref self: TContractState, match_id: u64);
    // owner
    fn set_bot(ref self: TContractState, bot: ContractAddress);
    /// Stark public key the bot signs turns with.
    fn set_bot_key(ref self: TContractState, key: felt252);
    // views
    fn get_club(self: @TContractState, player: ContractAddress) -> Club;
    fn get_match(self: @TContractState, match_id: u64) -> GameMatch;
    fn get_pending(self: @TContractState, match_id: u64) -> Pending;
    fn get_active_match(self: @TContractState, player: ContractAddress) -> u64;
    fn get_bot(self: @TContractState) -> ContractAddress;
    fn get_bot_key(self: @TContractState) -> felt252;
    fn get_owner(self: @TContractState) -> ContractAddress;
}

#[starknet::contract]
pub mod ZapGame {
    use core::ecdsa::check_ecdsa_signature;
    use starknet::storage::{
        Map, StorageMapReadAccess, StorageMapWriteAccess, StoragePointerReadAccess,
        StoragePointerWriteAccess,
    };
    use starknet::{ContractAddress, get_block_timestamp, get_caller_address};
    use crate::rules::{
        AWAY, FORMATIONS, HOME, TOTAL_TURNS, commit_hash, is_legal, new_core, roll_for, step,
        turn_message,
    };
    use super::{Club, GameMatch, Pending, TurnRecord};

    /// Real time a player has to settle (or finish on-chain) after start_match: 90 minutes.
    pub const SETTLE_WINDOW: u64 = 5400;
    pub const COMMIT_WINDOW: u64 = 60;
    pub const REVEAL_WINDOW: u64 = 60;
    pub const MAX_OPPONENT: u8 = 15;

    pub mod Errors {
        pub const NOT_OWNER: felt252 = 'not owner';
        pub const NO_BOT_KEY: felt252 = 'bot key not set';
        pub const BAD_TRANSCRIPT: felt252 = 'bad transcript';
        pub const SYNC_STARTED: felt252 = 'on-chain turns started';
        pub const BAD_SIGNATURE: felt252 = 'bad signature';
        pub const ALREADY_REGISTERED: felt252 = 'already registered';
        pub const NOT_REGISTERED: felt252 = 'register first';
        pub const BAD_NAME: felt252 = 'bad name';
        pub const BAD_FORMATION: felt252 = 'bad formation';
        pub const BAD_OPPONENT: felt252 = 'bad opponent';
        pub const NOT_ACTIVE: felt252 = 'match not active';
        pub const NOT_A_PLAYER: felt252 = 'not a player';
        pub const WRONG_STAGE: felt252 = 'wrong stage';
        pub const WINDOW_CLOSED: felt252 = 'window closed';
        pub const ZERO_HASH: felt252 = 'zero hash';
        pub const ALREADY_COMMITTED: felt252 = 'already committed';
        pub const ALREADY_REVEALED: felt252 = 'already revealed';
        pub const PLAYER_FIRST: felt252 = 'player reveals first';
        pub const ILLEGAL_READ: felt252 = 'illegal read';
        pub const BAD_REVEAL: felt252 = 'bad reveal';
        pub const STILL_OPEN: felt252 = 'window still open';
        pub const NOT_YOUR_MATCH: felt252 = 'not your match';
    }

    #[storage]
    struct Storage {
        owner: ContractAddress,
        bot: ContractAddress,
        bot_key: felt252,
        next_match_id: u64,
        clubs: Map<ContractAddress, Club>,
        matches: Map<u64, GameMatch>,
        pending: Map<u64, Pending>,
        /// 0 = none (match ids start at 1)
        active: Map<ContractAddress, u64>,
    }

    #[event]
    #[derive(Drop, starknet::Event)]
    enum Event {
        ClubRegistered: ClubRegistered,
        ClubRenamed: ClubRenamed,
        MatchStarted: MatchStarted,
        Committed: Committed,
        Revealed: Revealed,
        TurnResolved: TurnResolved,
        MatchFinished: MatchFinished,
        MatchForfeited: MatchForfeited,
        MatchCancelled: MatchCancelled,
        BotChanged: BotChanged,
        BotKeyChanged: BotKeyChanged,
    }

    #[derive(Drop, starknet::Event)]
    struct ClubRegistered {
        #[key]
        player: ContractAddress,
        name: felt252,
    }

    #[derive(Drop, starknet::Event)]
    struct ClubRenamed {
        #[key]
        player: ContractAddress,
        name: felt252,
    }

    #[derive(Drop, starknet::Event)]
    struct MatchStarted {
        #[key]
        match_id: u64,
        #[key]
        player: ContractAddress,
        opponent: u8,
        formation: u8,
        opp_formation: u8,
    }

    #[derive(Drop, starknet::Event)]
    struct Committed {
        #[key]
        match_id: u64,
        turn: u8,
        side: u8,
    }

    #[derive(Drop, starknet::Event)]
    struct Revealed {
        #[key]
        match_id: u64,
        turn: u8,
        side: u8,
        read: u8,
    }

    #[derive(Drop, starknet::Event)]
    struct TurnResolved {
        #[key]
        match_id: u64,
        turn: u8,
        home_read: u8,
        away_read: u8,
        roll10: u32,
        chance10: u32,
        outcome: u8,
        goal: bool,
        score_home: u8,
        score_away: u8,
        half_time: bool,
        full_time: bool,
    }

    #[derive(Drop, starknet::Event)]
    struct MatchFinished {
        #[key]
        match_id: u64,
        #[key]
        player: ContractAddress,
        score_home: u8,
        score_away: u8,
    }

    #[derive(Drop, starknet::Event)]
    struct MatchForfeited {
        #[key]
        match_id: u64,
        #[key]
        player: ContractAddress,
    }

    #[derive(Drop, starknet::Event)]
    struct MatchCancelled {
        #[key]
        match_id: u64,
        #[key]
        player: ContractAddress,
    }

    #[derive(Drop, starknet::Event)]
    struct BotChanged {
        bot: ContractAddress,
    }

    #[derive(Drop, starknet::Event)]
    struct BotKeyChanged {
        key: felt252,
    }

    #[constructor]
    pub fn constructor(
        ref self: ContractState, owner: ContractAddress, bot: ContractAddress, bot_key: felt252,
    ) {
        self.owner.write(owner);
        self.bot.write(bot);
        self.bot_key.write(bot_key);
        self.next_match_id.write(1);
    }

    #[abi(embed_v0)]
    pub impl ZapGameImpl of super::IZapGame<ContractState> {
        fn register_club(ref self: ContractState, name: felt252) {
            let player = get_caller_address();
            assert(name != 0, Errors::BAD_NAME);
            let mut club = self.clubs.read(player);
            assert(!club.registered, Errors::ALREADY_REGISTERED);
            club.name = name;
            club.registered = true;
            self.clubs.write(player, club);
            self.emit(ClubRegistered { player, name });
        }

        fn rename_club(ref self: ContractState, name: felt252) {
            let player = get_caller_address();
            assert(name != 0, Errors::BAD_NAME);
            let mut club = self.clubs.read(player);
            assert(club.registered, Errors::NOT_REGISTERED);
            club.name = name;
            self.clubs.write(player, club);
            self.emit(ClubRenamed { player, name });
        }

        fn start_match(
            ref self: ContractState, formation: u8, opponent: u8, opp_formation: u8,
        ) -> u64 {
            let player = get_caller_address();
            assert(self.clubs.read(player).registered, Errors::NOT_REGISTERED);
            assert(self.bot_key.read() != 0, Errors::NO_BOT_KEY);
            assert(formation < FORMATIONS && opp_formation < FORMATIONS, Errors::BAD_FORMATION);
            assert(opponent <= MAX_OPPONENT, Errors::BAD_OPPONENT);

            // starting a new match gives up the previous unfinished one
            let previous = self.active.read(player);
            if previous != 0 {
                let old = self.matches.read(previous);
                if get_block_timestamp() > old.deadline {
                    self._settle_timeout(previous);
                } else {
                    self._forfeit(previous);
                }
            }

            let match_id = self.next_match_id.read();
            self.next_match_id.write(match_id + 1);
            self
                .matches
                .write(
                    match_id,
                    GameMatch {
                        player,
                        opponent,
                        status: 0,
                        stage: 0,
                        deadline: get_block_timestamp() + SETTLE_WINDOW,
                        core: new_core(formation, opp_formation),
                    },
                );
            self.pending.write(match_id, empty_pending());
            self.active.write(player, match_id);
            self.emit(MatchStarted { match_id, player, opponent, formation, opp_formation });
            match_id
        }

        fn commit(ref self: ContractState, match_id: u64, hash: felt252) {
            let caller = get_caller_address();
            let mut m = self.matches.read(match_id);
            assert(m.status == 0, Errors::NOT_ACTIVE);
            assert(m.stage == 0, Errors::WRONG_STAGE);
            let now = get_block_timestamp();
            assert(now <= m.deadline, Errors::WINDOW_CLOSED);
            assert(hash != 0, Errors::ZERO_HASH);
            let side = self._side_of(m.player, caller);

            let mut p = self.pending.read(match_id);
            if side == HOME {
                assert(p.home_commit == 0, Errors::ALREADY_COMMITTED);
                p.home_commit = hash;
            } else {
                assert(p.away_commit == 0, Errors::ALREADY_COMMITTED);
                p.away_commit = hash;
            }
            self.pending.write(match_id, p);
            if p.home_commit != 0 && p.away_commit != 0 {
                m.stage = 1;
                m.deadline = now + REVEAL_WINDOW;
                self.matches.write(match_id, m);
            } else if now + COMMIT_WINDOW < m.deadline {
                // on-chain play: the other side now has one commit window to answer
                m.deadline = now + COMMIT_WINDOW;
                self.matches.write(match_id, m);
            }
            self.emit(Committed { match_id, turn: m.core.turn, side });
        }

        fn reveal(ref self: ContractState, match_id: u64, read: u8, salt: felt252) {
            let caller = get_caller_address();
            let mut m = self.matches.read(match_id);
            assert(m.status == 0, Errors::NOT_ACTIVE);
            assert(m.stage == 1, Errors::WRONG_STAGE);
            assert(get_block_timestamp() <= m.deadline, Errors::WINDOW_CLOSED);
            let side = self._side_of(m.player, caller);

            let mut p = self.pending.read(match_id);
            if side == HOME {
                assert(!p.home_revealed, Errors::ALREADY_REVEALED);
            } else {
                assert(p.home_revealed, Errors::PLAYER_FIRST);
                assert(!p.away_revealed, Errors::ALREADY_REVEALED);
            }
            assert(is_legal(m.core, side, read), Errors::ILLEGAL_READ);
            let committed = if side == HOME {
                p.home_commit
            } else {
                p.away_commit
            };
            assert(
                commit_hash(read, salt, caller.into(), match_id, m.core.turn) == committed,
                Errors::BAD_REVEAL,
            );

            if side == HOME {
                p.home_revealed = true;
                p.home_read = read;
                p.home_salt = salt;
                self.pending.write(match_id, p);
                self.emit(Revealed { match_id, turn: m.core.turn, side, read });
                return;
            }
            p.away_revealed = true;
            p.away_read = read;
            p.away_salt = salt;
            self.emit(Revealed { match_id, turn: m.core.turn, side, read });

            // second reveal: resolve the turn
            let turn = m.core.turn;
            let (roll10, zone_bit) = roll_for(p.home_salt, p.away_salt, match_id, turn);
            let (next, out) = step(m.core, p.home_read, p.away_read, roll10, zone_bit);
            m.core = next;
            self.pending.write(match_id, empty_pending());
            self
                .emit(
                    TurnResolved {
                        match_id,
                        turn,
                        home_read: p.home_read,
                        away_read: p.away_read,
                        roll10,
                        chance10: out.chance10,
                        outcome: out.outcome,
                        goal: out.goal,
                        score_home: next.score_home,
                        score_away: next.score_away,
                        half_time: out.half_time,
                        full_time: out.full_time,
                    },
                );
            if next.finished {
                self._finish(match_id, m);
            } else {
                m.stage = 0;
                m.deadline = get_block_timestamp() + COMMIT_WINDOW;
                self.matches.write(match_id, m);
            }
        }

        fn settle_match(ref self: ContractState, match_id: u64, turns: Array<TurnRecord>) {
            let mut m = self.matches.read(match_id);
            assert(m.status == 0, Errors::NOT_ACTIVE);
            assert(m.player == get_caller_address(), Errors::NOT_YOUR_MATCH);
            let p = self.pending.read(match_id);
            assert(
                m.core.turn == 0 && m.stage == 0 && p.home_commit == 0 && p.away_commit == 0,
                Errors::SYNC_STARTED,
            );
            assert(get_block_timestamp() <= m.deadline, Errors::WINDOW_CLOSED);
            let total: u32 = TOTAL_TURNS.into();
            assert(turns.len() == total, Errors::BAD_TRANSCRIPT);
            let key = self.bot_key.read();
            assert(key != 0, Errors::NO_BOT_KEY);

            let mut core = m.core;
            let mut i: u32 = 0;
            while i < total {
                let t = *turns.at(i);
                let turn: u8 = i.try_into().unwrap();
                // both commits are rebuilt from the reveals, and the bot must have signed exactly that pair
                let h_p = commit_hash(t.home_read, t.home_salt, m.player.into(), match_id, turn);
                let h_b = commit_hash(t.away_read, t.away_salt, key, match_id, turn);
                assert(
                    check_ecdsa_signature(turn_message(match_id, turn, h_p, h_b), key, t.sig_r, t.sig_s),
                    Errors::BAD_SIGNATURE,
                );
                assert(is_legal(core, HOME, t.home_read), Errors::ILLEGAL_READ);
                assert(is_legal(core, AWAY, t.away_read), Errors::ILLEGAL_READ);
                let (roll10, zone_bit) = roll_for(t.home_salt, t.away_salt, match_id, turn);
                let (next, _) = step(core, t.home_read, t.away_read, roll10, zone_bit);
                core = next;
                i += 1;
            }
            m.core = core;
            self._finish(match_id, m);
        }

        fn abandon_match(ref self: ContractState, match_id: u64) {
            let m = self.matches.read(match_id);
            assert(m.status == 0, Errors::NOT_ACTIVE);
            assert(m.player == get_caller_address(), Errors::NOT_YOUR_MATCH);
            self._forfeit(match_id);
        }

        fn claim_timeout(ref self: ContractState, match_id: u64) {
            let m = self.matches.read(match_id);
            assert(m.status == 0, Errors::NOT_ACTIVE);
            assert(get_block_timestamp() > m.deadline, Errors::STILL_OPEN);
            self._settle_timeout(match_id);
        }

        fn set_bot(ref self: ContractState, bot: ContractAddress) {
            assert(get_caller_address() == self.owner.read(), Errors::NOT_OWNER);
            self.bot.write(bot);
            self.emit(BotChanged { bot });
        }

        fn set_bot_key(ref self: ContractState, key: felt252) {
            assert(get_caller_address() == self.owner.read(), Errors::NOT_OWNER);
            assert(key != 0, Errors::NO_BOT_KEY);
            self.bot_key.write(key);
            self.emit(BotKeyChanged { key });
        }

        fn get_club(self: @ContractState, player: ContractAddress) -> Club {
            self.clubs.read(player)
        }
        fn get_match(self: @ContractState, match_id: u64) -> GameMatch {
            self.matches.read(match_id)
        }
        fn get_pending(self: @ContractState, match_id: u64) -> Pending {
            self.pending.read(match_id)
        }
        fn get_active_match(self: @ContractState, player: ContractAddress) -> u64 {
            self.active.read(player)
        }
        fn get_bot(self: @ContractState) -> ContractAddress {
            self.bot.read()
        }
        fn get_bot_key(self: @ContractState) -> felt252 {
            self.bot_key.read()
        }
        fn get_owner(self: @ContractState) -> ContractAddress {
            self.owner.read()
        }
    }

    fn empty_pending() -> Pending {
        Pending {
            home_commit: 0,
            away_commit: 0,
            home_revealed: false,
            away_revealed: false,
            home_read: 0,
            away_read: 0,
            home_salt: 0,
            away_salt: 0,
        }
    }

    #[generate_trait]
    impl InternalImpl of InternalTrait {
        fn _side_of(self: @ContractState, player: ContractAddress, caller: ContractAddress) -> u8 {
            if caller == player {
                HOME
            } else {
                assert(caller == self.bot.read(), Errors::NOT_A_PLAYER);
                AWAY
            }
        }

        /// Normal end: record the result on the player's club.
        fn _finish(ref self: ContractState, match_id: u64, mut m: GameMatch) {
            m.status = 1;
            self.matches.write(match_id, m);
            self.active.write(m.player, 0);
            let mut club = self.clubs.read(m.player);
            let (h, a) = (m.core.score_home, m.core.score_away);
            let h32: u32 = h.into();
            let a32: u32 = a.into();
            club.goals_for += h32;
            club.goals_against += a32;
            if h > a {
                club.wins += 1;
            } else if h == a {
                club.draws += 1;
            } else {
                club.losses += 1;
            }
            self.clubs.write(m.player, club);
            self.emit(MatchFinished { match_id, player: m.player, score_home: h, score_away: a });
        }

        /// A stalled match: the player stalled -> forfeit (loss); the bot stalled -> cancelled (no loss).
        /// The player acts first in both stages, so whoever has not acted by the deadline is the one who stalled.
        fn _settle_timeout(ref self: ContractState, match_id: u64) {
            let m = self.matches.read(match_id);
            let p = self.pending.read(match_id);
            let player_stalled = if m.stage == 0 {
                p.home_commit == 0
            } else {
                !p.home_revealed
            };
            if player_stalled {
                self._forfeit(match_id);
            } else {
                self._cancel(match_id);
            }
        }

        fn _forfeit(ref self: ContractState, match_id: u64) {
            let mut m = self.matches.read(match_id);
            m.status = 2;
            self.matches.write(match_id, m);
            self.pending.write(match_id, empty_pending());
            self.active.write(m.player, 0);
            let mut club = self.clubs.read(m.player);
            club.losses += 1;
            self.clubs.write(m.player, club);
            self.emit(MatchForfeited { match_id, player: m.player });
        }

        fn _cancel(ref self: ContractState, match_id: u64) {
            let mut m = self.matches.read(match_id);
            m.status = 3;
            self.matches.write(match_id, m);
            self.pending.write(match_id, empty_pending());
            self.active.write(m.player, 0);
            self.emit(MatchCancelled { match_id, player: m.player });
        }
    }
}
