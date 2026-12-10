import { randomBytes } from 'node:crypto';
import { ec } from 'starknet';

// A valid Stark private key is below the curve order; 31 random bytes is always below it.
const priv = '0x' + randomBytes(31).toString('hex');
console.log(`BOT_PRIVATE_KEY=${priv}`);
console.log(`bot public key (for ZapGame.set_bot_key): ${ec.starkCurve.getStarkKey(priv)}`);
console.log('Keep the private key secret: it is the only thing that lets someone sign turns as the opponent.');
