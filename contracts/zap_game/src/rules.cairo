/// ZAP rules v2 in integers. Mirrors reference/rules-int.ts line by line; that file is proven equal to the
/// rules2 TypeScript engine by reference/parity.test.ts, and src/vectors.cairo replays its transcripts here.
///
/// Fixed in v1 (see docs/BUILD_PLAN.md): all stats are 70 (stat gap 0, hidden reads locked), half-time is
/// always after turn 10, chance is in tenths of a percent and the roll is an integer 0..999.
/// Momentum is stored with a +5 offset (0..10) and only unsigned arithmetic is used.
use core::poseidon::poseidon_hash_span;

// read ids
pub const DRIVE: u8 = 0;
pub const WIDE: u8 = 1;
pub const LONG: u8 = 2;
pub const FINISH: u8 = 3;
pub const SPLIT: u8 = 4;
pub const HOLD: u8 = 5;
pub const PRESS: u8 = 6;
pub const COVER: u8 = 7;
pub const DROP: u8 = 8;

// sides, phases, zones
pub const HOME: u8 = 0;
pub const AWAY: u8 = 1;
pub const MID: u8 = 0;
pub const ATT: u8 = 1;
pub const LEFT: u8 = 0;
pub const CENTER: u8 = 1;
pub const RIGHT: u8 = 2;

// grid results
pub const LOSE: u8 = 0;
pub const NEUTRAL: u8 = 1;
pub const WIN: u8 = 2;

// outcomes
pub const GOAL: u8 = 0;
pub const ADVANCE: u8 = 1;
pub const HOLD_ADVANTAGE: u8 = 2;
pub const BLOCKED: u8 = 3;
pub const KEEP_MIDFIELD: u8 = 4;
pub const WASTED: u8 = 5;
pub const SURVIVED: u8 = 6;
pub const TURNOVER: u8 = 7;

pub const TOTAL_TURNS: u8 = 20;
pub const HALF_TURN: u8 = 10;
pub const MOM_ZERO: u8 = 5;
pub const MOM_MAX: u8 = 10;
pub const FATIGUE_MAX: u8 = 100;
pub const CHANCE_MIN: u32 = 50;
pub const CHANCE_MAX: u32 = 950;
pub const ZONE10: u32 = 100;
pub const ADVANTAGE10: u32 = 100;
pub const FORMATIONS: u8 = 4;

/// Everything the rules need to know about a match in progress.
#[derive(Drop, Copy, Serde, starknet::Store, PartialEq, Debug)]
pub struct Core {
    pub turn: u8,
    pub possession: u8,
    pub phase: u8,
    pub zone: u8,
    pub form_home: u8,
    pub form_away: u8,
    pub mom_home: u8,
    pub mom_away: u8,
    pub fat_home: u8,
    pub fat_away: u8,
    pub advantage: bool,
    pub score_home: u8,
    pub score_away: u8,
    pub finished: bool,
}

#[derive(Drop, Copy, Serde, PartialEq, Debug)]
pub struct Out {
    pub base: u8,
    pub chance10: u32,
    pub passed: bool,
    pub outcome: u8,
    pub goal: bool,
    pub half_time: bool,
    pub full_time: bool,
}

pub fn new_core(form_home: u8, form_away: u8) -> Core {
    Core {
        turn: 0,
        possession: HOME,
        phase: MID,
        zone: CENTER,
        form_home,
        form_away,
        mom_home: MOM_ZERO,
        mom_away: MOM_ZERO,
        fat_home: 0,
        fat_away: 0,
        advantage: false,
        score_home: 0,
        score_away: 0,
        finished: false,
    }
}

/// poseidon(read, salt, who, match_id, turn): same layout as the old PvP contract.
/// `who` is the committer: the player's account address, and for the bot its public key
/// (on-chain fallback mode: the bot's account address).
pub fn commit_hash(read: u8, salt: felt252, who: felt252, match_id: u64, turn: u8) -> felt252 {
    let mut data: Array<felt252> = array![];
    data.append(read.into());
    data.append(salt);
    data.append(who);
    data.append(match_id.into());
    data.append(turn.into());
    poseidon_hash_span(data.span())
}

/// 0 = mid attacker, 1 = attack-phase attacker, 2 = defender
pub fn role_of(c: Core, side: u8) -> u8 {
    if c.possession == side {
        if c.phase == MID {
            0
        } else {
            1
        }
    } else {
        2
    }
}

fn form_of(c: Core, side: u8) -> u8 {
    if side == HOME {
        c.form_home
    } else {
        c.form_away
    }
}

/// Bitmask over read ids that a formation offers in a role (reference/rules-int.ts LEGAL_MASK).
fn legal_mask(form: u8, role: u8) -> u16 {
    if form == 0 {
        if role == 0 {
            7
        } else if role == 1 {
            24
        } else {
            192
        }
    } else if form == 1 {
        if role == 0 {
            7
        } else if role == 1 {
            8
        } else {
            384
        }
    } else if form == 2 {
        if role == 0 {
            6
        } else if role == 1 {
            24
        } else {
            320
        }
    } else {
        if role == 0 {
            3
        } else if role == 1 {
            48
        } else {
            192
        }
    }
}

pub fn is_legal(c: Core, side: u8, read: u8) -> bool {
    if read > 8 {
        return false;
    }
    let mask = legal_mask(form_of(c, side), role_of(c, side));
    let mut bit: u16 = 1;
    let mut i: u8 = 0;
    while i < read {
        bit = bit * 2;
        i += 1;
    }
    (mask & bit) != 0
}

/// rules2 v2 grid, index = atk * 3 + (def - 6): lose 0, neutral 1, win 2.
pub fn grid(atk: u8, def: u8) -> u8 {
    let idx = atk * 3 + (def - 6);
    match idx {
        0 => LOSE, // DRIVE vs PRESS
        1 => WIN, // DRIVE vs COVER
        2 => WIN, // DRIVE vs DROP
        3 => WIN, // WIDE vs PRESS
        4 => LOSE, // WIDE vs COVER
        5 => NEUTRAL, // WIDE vs DROP
        6 => NEUTRAL, // LONG vs PRESS
        7 => NEUTRAL, // LONG vs COVER
        8 => LOSE, // LONG vs DROP
        9 => LOSE, // FINISH vs PRESS
        10 => WIN, // FINISH vs COVER
        11 => WIN, // FINISH vs DROP
        12 => WIN, // SPLIT vs PRESS
        13 => LOSE, // SPLIT vs COVER
        14 => LOSE, // SPLIT vs DROP
        15 => LOSE, // HOLD vs PRESS
        16 => WIN, // HOLD vs COVER
        _ => NEUTRAL // HOLD vs DROP
    }
}

/// Zone adjustment in tenths on the attacker's read: (plus, minus).
fn zone_adj(zone: u8, read: u8) -> (u32, u32) {
    if zone == LEFT {
        if read == DRIVE || read == WIDE || read == SPLIT {
            (ZONE10, 0)
        } else if read == HOLD || read == FINISH {
            (0, ZONE10)
        } else {
            (0, 0)
        }
    } else if zone == CENTER {
        if read == FINISH || read == LONG {
            (ZONE10, 0)
        } else {
            (0, 0)
        }
    } else {
        if read == WIDE || read == HOLD {
            (ZONE10, 0)
        } else {
            (0, 0)
        }
    }
}

/// Fatigue change per read: (plus, minus).
fn fatigue_delta(read: u8) -> (u8, u8) {
    match read {
        0 => (10, 0), // DRIVE
        1 => (0, 3), // WIDE
        2 => (6, 0), // LONG
        3 => (6, 0), // FINISH
        4 => (10, 0), // SPLIT
        5 => (0, 3), // HOLD
        6 => (10, 0), // PRESS
        7 => (0, 3), // COVER
        _ => (4, 0) // DROP
    }
}

fn base10(base: u8) -> u32 {
    if base == LOSE {
        300
    } else if base == NEUTRAL {
        500
    } else {
        700
    }
}

/// Success chance in tenths of a percent, clamped to 50..950.
pub fn chance10(c: Core, atk_read: u8, base: u8) -> u32 {
    let (mom, fat) = if c.possession == HOME {
        (c.mom_home, c.fat_home)
    } else {
        (c.mom_away, c.fat_away)
    };
    let (zp, zm) = zone_adj(c.zone, atk_read);
    let adv: u32 = if c.advantage && c.phase == ATT {
        ADVANTAGE10
    } else {
        0
    };
    let mom32: u32 = mom.into();
    let fat32: u32 = fat.into();
    // 20 * (momentum - 5) = 20 * offset - 100, so the -100 lives in `neg`
    let pos: u32 = base10(base) + 20 * mom32 + zp + adv;
    let neg: u32 = 100 + 3 * fat32 + zm;
    if pos < neg + CHANCE_MIN {
        return CHANCE_MIN;
    }
    let v = pos - neg;
    if v > CHANCE_MAX {
        CHANCE_MAX
    } else {
        v
    }
}

fn add_mom(off: u8, plus: u8, minus: u8) -> u8 {
    let mut x = off + plus;
    x = if x > minus {
        x - minus
    } else {
        0
    };
    if x > MOM_MAX {
        MOM_MAX
    } else {
        x
    }
}

fn add_fat(f: u8, read: u8) -> u8 {
    let (p, m) = fatigue_delta(read);
    let mut x = f + p;
    x = if x > m {
        x - m
    } else {
        0
    };
    if x > FATIGUE_MAX {
        FATIGUE_MAX
    } else {
        x
    }
}

/// One turn. `roll10` is 0..999, `zone_bit` 0 or 1 (used only when a WIDE read wins in midfield).
/// Callers must have checked `is_legal` for both reads.
pub fn step(c: Core, home_read: u8, away_read: u8, roll10: u32, zone_bit: u8) -> (Core, Out) {
    let carrier = c.possession;
    let defender = 1 - carrier;
    let (atk, def) = if carrier == HOME {
        (home_read, away_read)
    } else {
        (away_read, home_read)
    };
    let base = grid(atk, def);
    let ch = chance10(c, atk, base);
    let passed = roll10 < ch;

    let mut outcome: u8 = BLOCKED;
    let mut phase = c.phase;
    let mut possession = c.possession;
    let mut zone = c.zone;
    if base == WIN {
        if !passed {
            // lucky stop: the ball is lost and the defender takes it from midfield
            outcome = TURNOVER;
            phase = MID;
            possession = defender;
            zone = CENTER;
        } else if c.phase == MID {
            outcome = ADVANCE;
            phase = ATT;
            zone = if atk == WIDE {
                if zone_bit == 0 {
                    LEFT
                } else {
                    RIGHT
                }
            } else {
                CENTER
            };
        } else if atk == HOLD {
            outcome = HOLD_ADVANTAGE;
        } else {
            outcome = GOAL;
            phase = MID;
            possession = defender;
            zone = CENTER;
        }
    } else if base == NEUTRAL {
        if passed {
            // keep the ball and stay in the same phase (no drop back from attack)
            outcome = KEEP_MIDFIELD;
        } else {
            // a failed play loses the ball
            outcome = TURNOVER;
            phase = MID;
            possession = defender;
            zone = CENTER;
        }
    } else if passed {
        // held on: same phase
        outcome = SURVIVED;
    } else {
        outcome = TURNOVER;
        phase = MID;
        possession = defender;
        zone = CENTER;
    }
    let goal = outcome == GOAL;

    // momentum deltas: (carrier plus, carrier minus, defender plus, defender minus)
    let (cp, cm, dp, dm): (u8, u8, u8, u8) = if base == WIN {
        if passed {
            (2, 0, 0, 2)
        } else {
            (0, 0, 0, 0)
        }
    } else if base == NEUTRAL {
        if passed {
            (1, 0, 0, 0)
        } else {
            (0, 1, 0, 0)
        }
    } else {
        if passed {
            (0, 0, 0, 0)
        } else {
            (0, 3, 3, 0)
        }
    };
    let mut mom_home = c.mom_home;
    let mut mom_away = c.mom_away;
    if carrier == HOME {
        mom_home = add_mom(mom_home, cp, cm);
        mom_away = add_mom(mom_away, dp, dm);
    } else {
        mom_away = add_mom(mom_away, cp, cm);
        mom_home = add_mom(mom_home, dp, dm);
    }
    if goal {
        mom_home = MOM_ZERO;
        mom_away = MOM_ZERO;
    }

    let fat_home = add_fat(c.fat_home, home_read);
    let fat_away = add_fat(c.fat_away, away_read);
    let mut score_home = c.score_home;
    let mut score_away = c.score_away;
    if goal {
        if carrier == HOME {
            score_home += 1;
        } else {
            score_away += 1;
        }
    }

    let mut advantage = outcome == HOLD_ADVANTAGE;
    let turn = c.turn + 1;
    let full_time = turn >= TOTAL_TURNS;
    let half_time = !full_time && turn == HALF_TURN;
    if half_time {
        possession = AWAY;
        phase = MID;
        zone = CENTER;
        advantage = false;
    }

    (
        Core {
            turn,
            possession,
            phase,
            zone,
            form_home: c.form_home,
            form_away: c.form_away,
            mom_home,
            mom_away,
            fat_home,
            fat_away,
            advantage,
            score_home,
            score_away,
            finished: full_time,
        },
        Out { base, chance10: ch, passed, outcome, goal, half_time, full_time },
    )
}

/// Roll (0..999) and zone coin (0/1) for a turn, from both players' salts. Neither salt is known to the
/// other side until the reveal, and both are fixed by the commits, so nobody can steer the result.
pub fn roll_for(home_salt: felt252, away_salt: felt252, match_id: u64, turn: u8) -> (u32, u8) {
    let mut a: Array<felt252> = array![];
    a.append(home_salt);
    a.append(away_salt);
    a.append(match_id.into());
    a.append(turn.into());
    let mut b: Array<felt252> = array![];
    b.append(home_salt);
    b.append(away_salt);
    b.append(match_id.into());
    b.append(turn.into());
    b.append(1);
    let va: u256 = poseidon_hash_span(a.span()).into();
    let vb: u256 = poseidon_hash_span(b.span()).into();
    let roll10: u32 = (va % 1000_u256).try_into().unwrap();
    let zone_bit: u8 = (vb % 2_u256).try_into().unwrap();
    (roll10, zone_bit)
}

/// Domain tag of the bot's per-turn countersignature ('ZAP_TURN_V1').
pub const TURN_DOMAIN: felt252 = 'ZAP_TURN_V1';

/// The message the bot signs each turn, after it has seen the player's commit and before the player
/// reveals: poseidon(TURN_DOMAIN, match_id, turn, player_commit, bot_commit). It locks both commits.
pub fn turn_message(match_id: u64, turn: u8, player_commit: felt252, bot_commit: felt252) -> felt252 {
    let mut data: Array<felt252> = array![];
    data.append(TURN_DOMAIN);
    data.append(match_id.into());
    data.append(turn.into());
    data.append(player_commit);
    data.append(bot_commit);
    poseidon_hash_span(data.span())
}
