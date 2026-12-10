# ZAP on-chain build plan (single player first)

Updated Dec 9, 2026. Scope: the Matchday Print app (`zap-fc`) plays single-player matches against a bot. Play is
instant (no chain latency); the chain records each match with two sponsored calls. The player's account comes from
the embedded-wallet SDK and every player transaction is sponsored. No Torii, no Dojo. Multiplayer, Spectator and
Ranks stay locked cards.

## Decisions (settled)

| # | Decision | Why |
|---|---|---|
| 1 | **One plain Starknet contract**, `ZapGame` | a session key targets exactly one contract; no Torii to run |
| 2 | **The opponent is a bot service** holding a Stark signing key (public key stored in the contract) | the chain has no secret randomness; the bot holds the hidden side and commits like a real player |
| 3 | **Play is commit/reveal over HTTP, settled once**: `start_match` (1 call) + `settle_match` (1 call) | removes chain latency from play; 41 sponsored calls per match become 2 |
| 4 | Per turn the **bot countersigns both commits** before the player reveals | the player cannot swap a read after seeing the bot's; the bot cannot change its read |
| 5 | `start_match` stays on-chain; **an unsettled match is a forfeit** after `SETTLE_WINDOW` = 90 min (via `claim_timeout` or the player's next `start_match`) | stops players from dropping matches they are losing |
| 6 | The bot signs **at most one player commit per (match_id, turn)** | otherwise a losing player replays a turn with a different read |
| 7 | Roll = `poseidon(home_salt, away_salt, match_id, turn) % 1000` | both salts are fixed by the commits and hidden until reveal |
| 8 | The AI stays in TypeScript on the bot. Only the rules are in Cairo | the AI never needs to be provable |
| 9 | Per-turn on-chain `commit`/`reveal` stay as a fallback and dispute path; `settle_match` is refused once an on-chain turn has begun | trustless mode for later games and for a bot that stalls |
| 10 | Secrets never leave the device before the reveal. On-chain commit calldata is `[match_id, hash]` only. The HTTP messages carry hashes, then reveals, only to the opponent | the gateway and relayer see calldata in the clear before it lands |

## Decisions still open (defaults in brackets)

1. A forfeit counts as a loss [yes]. A bot stall in the on-chain fallback cancels the match with no loss [yes].
2. Stats fixed at 70, so hidden reads never unlock in v1 [yes; add stats as match parameters later].
3. Half-time fixed after turn 10 [yes]. The minute clock stays cosmetic and must show 45' at turn 10.
4. Club name on-chain is a short ASCII string up to 31 characters; the app allows Unicode. The unique handle lives in account-service, the on-chain name is display text [yes].
5. Free quota: a match is now 2 sponsored calls, plus 2 once for the account. The default 25 a day is enough for about 11 matches; raise to 60 [suggested].
6. In the off-chain path the player reveals before the bot, but the chain cannot see order. If the bot withholds its reveal the match simply never settles and is cancelled by the app [accepted].

## The match, end to end

```
start_match(formation, opponent, opp_formation)          1 sponsored call, gives match_id; bot learns of it over HTTP
repeat 20 turns, over HTTP (no chain):
  player -> bot   h_p = poseidon(read, salt, player, id, turn)                     hash only
  bot -> player   h_b = poseidon(read, salt, bot_key, id, turn) + signature over turn_message(id, turn, h_p, h_b)
  player -> bot   reveal(read, salt)           bot checks h_p
  bot -> player   reveal(read, salt)           player checks h_b
  both sides compute the result locally with the parity-tested integer rules, so the animation starts at once
settle_match(id, 20 turn records)                        1 sponsored call at full time; "Match ending..." covers the wait
```
The contract rebuilds every commit from the reveals, verifies the bot's signature on each turn, checks read
legality, replays the rules and records the result. The signed transcript is kept on the device until the settle is
confirmed, and the end button doubles as retry.

## Stages

| # | Stage | Done when | Status |
|---|---|---|---|
| 1 | Rules in integers (`reference/rules-int.ts`) | equals the rules2 engine on 600 random full matches | **done, run** |
| 2 | Cairo rules (`rules.cairo`) and 162-turn vectors (`vectors.cairo`) | `scarb test` passes | written; tables checked against the reference; **not compiled** |
| 3 | `ZapGame` v2 (`game.cairo`): bot key, `settle_match`, 90-minute window, on-chain fallback; 31 flow tests (`tests.cairo`) | `scarb test` passes | written; **not compiled** |
| 3b | Success-path settle test with real signatures | run `reference/gen-settle-vector.ts` where starknet.js is installed, then `scarb test` | script written and logic-checked against a stub only; **not run with real crypto** |
| 4 | Deploy to Sepolia; gateway `allowedCalls` for `register_club, rename_club, start_match, settle_match, abandon_match, claim_timeout` (and `commit`, `reveal` if the fallback is used); set bot key | a build request for `start_match` is accepted | next |
| 5 | **Bot service** (`services/bot`): HTTP JSON (every message is request and reply, so no socket), signing key, countersigns turns, one signature per (match, turn), reveals after the player, plays with rules2 `ai.ts` | a scripted player finishes and settles a match | **built; 14 protocol tests and a real-process run pass with stand-in crypto; real starknet.js path and chain reader not run** |
| 6 | **Client chain module** (`src/chain/`): club creation flow, bot client, local result replay, durable transcript, settle at full time with retry | the app plays a whole match and settles it | after 5 |
| 7 | **SDK**: extract the generic parts into a `hidden-info` package (sync, optimistic, signed modes; secret store; leak guard; counterparty helper; Cairo component); `wallet-sdk`: public `waitForTransaction`, per-account queue, session sizing | ZAP runs on the extracted package | after 6 |
| 8 | Sepolia smoke: new club to settled match, no popups, no player STRK, with a timing run | passes | after 6 |
| 9 | Hardening: passkey KeyStore, persistent account-service registry, bot key rotation, bot restart recovery | | later |

## What is not proven

- Cairo has not been compiled or run: this sandbox has no Scarb. First action on your machine: `cd contracts/zap_game && scarb test`.
- `check_ecdsa_signature` on a key that is not a curve point (used by the forged-signature test) is assumed to return false and not panic.
- The settle path's success case needs `reference/gen-settle-vector.ts` run with real starknet.js. Poseidon in starknet.js and Cairo are assumed to match.
- Nothing has run on Sepolia, same as the SDK. Settle gas and calldata size (about 120 felts plus 40 signature felts) are unmeasured.
