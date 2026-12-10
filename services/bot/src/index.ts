import { Bot } from './bot';
import { NoChain, RpcChainReader } from './chain';
import { starknetCrypto, stubCrypto } from './crypto';
import { createBotServer } from './server';
import { FileStore } from './store';

const env = process.env;
const die = (m: string): never => { console.error(`bot: ${m}`); process.exit(1); };

const stub = env.ALLOW_STUB_CRYPTO === '1';
if (stub) console.warn('bot: STUB CRYPTO. Signatures are fake and the contract will reject them. Offline protocol runs only.');
const crypto = stub ? stubCrypto() : await starknetCrypto().catch(() => die('starknet.js is not installed: run `npm install` here'));

if (!env.BOT_PRIVATE_KEY) die('set BOT_PRIVATE_KEY (hex). Make one with: npm run keygen');
const privateKey = BigInt(env.BOT_PRIVATE_KEY!);

const onChain = Boolean(env.RPC_URL && env.ZAP_GAME_ADDRESS);
if (!onChain && env.ALLOW_NO_CHAIN !== '1') die('set RPC_URL and ZAP_GAME_ADDRESS, or ALLOW_NO_CHAIN=1 for local development (the bot then trusts what the client says)');
if (!onChain) console.warn('bot: NO CHAIN. Matches are not checked against the contract. Local development only.');

const bot = new Bot({
  crypto, privateKey, store: new FileStore(env.DATA_DIR ?? './data/matches'),
  chain: onChain ? new RpcChainReader(env.RPC_URL!, env.ZAP_GAME_ADDRESS!) : new NoChain(), trustChain: onChain,
  maxActive: env.MAX_ACTIVE ? Number(env.MAX_ACTIVE) : undefined,
});
setInterval(() => bot.prune(24 * 3600 * 1000), 3600 * 1000).unref();

const port = Number(env.PORT ?? 8787);
createBotServer(bot, { allowedOrigin: env.ALLOWED_ORIGIN, log: (l) => console.log(l) }).listen(port, () => {
  console.log(`bot listening on :${port}`);
  console.log(`bot public key (give this to ZapGame.set_bot_key): 0x${bot.botKey.toString(16)}`);
});
