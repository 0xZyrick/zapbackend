use crate::rules::{Core, step};

pub fn mk(
    turn: u8,
    possession: u8,
    phase: u8,
    zone: u8,
    form_home: u8,
    form_away: u8,
    mom_home: u8,
    mom_away: u8,
    fat_home: u8,
    fat_away: u8,
    advantage: bool,
    score_home: u8,
    score_away: u8,
    finished: bool,
) -> Core {
    Core {
        turn,
        possession,
        phase,
        zone,
        form_home,
        form_away,
        mom_home,
        mom_away,
        fat_home,
        fat_away,
        advantage,
        score_home,
        score_away,
        finished,
    }
}

/// One generated vector: input state and reads in, exact next state, outcome id and chance out.
pub fn check(
    c: Core,
    home_read: u8,
    away_read: u8,
    roll10: u32,
    zone_bit: u8,
    expect: Core,
    outcome: u8,
    chance10: u32,
) {
    let (next, out) = step(c, home_read, away_read, roll10, zone_bit);
    assert(out.outcome == outcome, 'outcome');
    assert(out.chance10 == chance10, 'chance');
    assert(next == expect, 'next state');
}
