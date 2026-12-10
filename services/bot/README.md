# ZAP bot (the opponent)

A small HTTP service. It plays the away side: every turn it signs one answer to the player's commit, checks the
player's reveal against that commit, and only then reveals its own read. The AI is the existing `rules2/ai.ts`; the
rules are the parity-tested integer rules in `reference/rules-int.ts`, the same ones `settle_match` replays on-chain.

Plain HTTP JSON, not a socket: every message is a request with a reply, so nothing needs a persistent connection.

## Run

    npm install                      # starknet.js, needed for real signatures
    npm run keygen                   # prints BOT_PRIVATE_KEY and the public key for ZapGame.set_bot_key
    cp .env.example .env             # fill it in
    npm run dev                      # listens on :8787
    npm test                         # 14 protocol tests, no network, no starknet.js needed

Local development with no chain and no starknet.js (signatures are fake; the contract would reject them):

    ALLOW_STUB_CRYPTO=1 ALLOW_NO_CHAIN=1 BOT_PRIVATE_KEY=0x1234 npm run dev
    ALLOW_STUB_CRYPTO=1 npm run sim  # in a second terminal: plays a match against it and replays it as settle_match will

## Endpoints (JSON in and out; felts are hex or decimal strings)

| | body | reply |
|---|---|---|
| `POST /match` | `{matchId, player}` after `start_match` lands. The bot reads the match from the chain and takes the player and formations from there | `{botKey, formation, oppFormation, turn}` |
| `POST /commit` | `{matchId, turn, hp}` hash only | `{hb, sigR, sigS}`: the bot's commit and its signature over `(match, turn, hp, hb)` |
| `POST /reveal` | `{matchId, turn, read, salt}` | `{read, salt, finished}`: the bot's reveal, only if the player's reveal matches `hp` and is legal |
| `GET /key`, `/health` | | `{botKey}`, `{ok}` |

## Rules it enforces
- One signature per `(match, turn)`. A retry of the same commit gets the same answer; a different commit is refused (409).
- The bot chooses its read before it sees any reveal; a test checks its read does not depend on the player's hash.
- A bad or illegal reveal gets nothing back and does not move the match on.
- State is written to `DATA_DIR` after every step, so a restart cannot lose a signed commit. Those files contain the bot's
  reads and salts of live matches: keep the directory private. Finished matches are pruned after 24 hours.
- Logs hold method, path, status and match id, never request bodies.

## Not proven
- The real-crypto path (`starknetCrypto`, `RpcChainReader`) has not been run: this was built where starknet.js could not be installed.
  Everything else is tested with a stand-in hash. First checks on your machine: `npm run keygen`, then the contract's
  `reference/gen-settle-vector.ts` (it exercises Poseidon and signatures against Cairo), then `npm run dev` against Sepolia.
- `RpcChainReader` assumes the field order of `get_match`; confirm after the first deploy.
- No rate limiting beyond a body size cap and `MAX_ACTIVE`. Put it behind your usual edge protection before real traffic.
