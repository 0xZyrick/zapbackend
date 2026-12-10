# ZAP on-chain

See `docs/BUILD_PLAN.md`.

    npx tsx reference/parity.test.ts     # integer rules equal the rules2 engine (run)
    npx tsx reference/gen-vectors.ts     # regenerate contracts/zap_game/src/vectors.cairo
    npx tsx reference/check-cairo.ts     # Cairo tables equal the reference (no compiler needed)
    cd contracts/zap_game && scarb test  # needs Scarb 2.14.x; NOT yet run, no compiler where this was written

`reference/rules2/` is a snapshot of the app's rules engine; re-copy it if the rules change, then rerun the three scripts.

    npx tsx reference/gen-settle-vector.ts   # needs starknet.js; writes src/settle_vector.cairo (success-path settle test). NOT yet run with real crypto

Services: `services/bot` (opponent, see its README). `cd services/bot && npm test` runs its protocol tests.
