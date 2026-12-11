// Points the deployed ZapGame at the bot's real public key. Only the contract owner (your deployer account) can do this.
// Run from the zapbackend repo root:   npx tsx --env-file=.env scripts/set-bot-key.mts 0x<bot public key>
// Needs RPC_URL, DEPLOYER_ADDRESS, DEPLOYER_PRIVATE_KEY and ZAP_GAME_ADDRESS in .env.
import { Account, RpcProvider } from "starknet";

const need = (k: string) => { const v = process.env[k]; if (!v) throw new Error(`missing env ${k}`); return v; };
const key = process.argv[2];
if (!key || !/^0x[0-9a-fA-F]+$/.test(key)) throw new Error("usage: set-bot-key.mts 0x<bot public key>");

const provider = new RpcProvider({ nodeUrl: need("RPC_URL") });
const account = new Account({ provider, address: need("DEPLOYER_ADDRESS"), signer: need("DEPLOYER_PRIVATE_KEY") });
const game = need("ZAP_GAME_ADDRESS");

const tx = await account.execute({ contractAddress: game, entrypoint: "set_bot_key", calldata: [key] });
await provider.waitForTransaction(tx.transaction_hash);
console.log("set_bot_key sent:", tx.transaction_hash);
const now = await provider.callContract({ contractAddress: game, entrypoint: "get_bot_key" });
console.log("contract bot key is now:", now[0]);
