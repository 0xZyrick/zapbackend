import fs from "node:fs";
import path from "node:path";
import { Account, RpcProvider } from "starknet";

const need = (k: string) => { const v = process.env[k]; if (!v) throw new Error(`missing env ${k}`); return v; };
const target = path.resolve("contracts/zap_game/target/dev");
const read = (f: string) => JSON.parse(fs.readFileSync(path.join(target, f), "utf8"));

const provider = new RpcProvider({ nodeUrl: need("RPC_URL") });
const account = new Account({ provider, address: need("DEPLOYER_ADDRESS"), signer: need("DEPLOYER_PRIVATE_KEY") });

const declared = await account.declareIfNot({
  contract: read("zap_game_ZapGame.contract_class.json"),
  casm: read("zap_game_ZapGame.compiled_contract_class.json"),
});
if (declared.transaction_hash) await provider.waitForTransaction(declared.transaction_hash);

const owner = need("DEPLOYER_ADDRESS");
const bot = process.env.BOT_ADDRESS ?? owner;
const deployed = await account.deployContract({
  classHash: declared.class_hash,
  constructorCalldata: [owner, bot, need("BOT_PUBLIC_KEY")],
});
await provider.waitForTransaction(deployed.transaction_hash);
console.log("ZapGame deployed at", deployed.contract_address);
console.log(`Set ZAP_GAME_ADDRESS=${deployed.contract_address} in services/bot/.env`);
console.log(`Gateway: EXTRA_ALLOWED_CALLS='{"${deployed.contract_address}":["register_club","rename_club","start_match","settle_match","abandon_match","claim_timeout"]}'`);
