import { createHash, randomBytes } from 'node:crypto';

/** Everything the bot needs from Stark cryptography, so the protocol can be tested without the real library. */
export interface Crypto {
  poseidon(xs: bigint[]): bigint;
  publicKey(priv: bigint): bigint;
  sign(msg: bigint, priv: bigint): { r: bigint; s: bigint };
  verify(msg: bigint, pub: bigint, r: bigint, s: bigint): boolean;
  /** Random value below 2^248, used for salts. */
  randomFelt(): bigint;
}

const hex = (x: bigint) => '0x' + x.toString(16);
const unhex = (s: string) => BigInt(s.startsWith('0x') ? s : '0x' + s);
const randomFelt = () => BigInt('0x' + randomBytes(31).toString('hex'));

/** Real implementation on starknet.js (the same library the wallet SDK uses). Needs `npm install`. */
export async function starknetCrypto(): Promise<Crypto> {
  const { ec, hash } = await import('starknet');
  return {
    poseidon: (xs) => BigInt(hash.computePoseidonHashOnElements(xs)),
    publicKey: (priv) => unhex(ec.starkCurve.getStarkKey(hex(priv))),
    sign: (msg, priv) => {
      const sig = ec.starkCurve.sign(hex(msg), hex(priv));
      return { r: BigInt(sig.r), s: BigInt(sig.s) };
    },
    verify: (msg, pub, r, s) => {
      try {
        // compact signature (r || s, 32 bytes each) against the public key's x coordinate
        const compact = r.toString(16).padStart(64, '0') + s.toString(16).padStart(64, '0');
        const x = pub.toString(16).padStart(64, '0');
        return ['02', '03'].some((pre) => ec.starkCurve.verify(compact, hex(msg), pre + x));
      } catch {
        return false;
      }
    },
    randomFelt,
  };
}

/** NOT Stark cryptography and NOT secure: hash-based stand-in for tests and offline protocol runs only. */
export function stubCrypto(): Crypto {
  const M = 1n << 250n;
  const h = (xs: bigint[]) => BigInt('0x' + createHash('sha256').update(xs.map((x) => x.toString(16)).join(',')).digest('hex')) % M;
  const publicKey = (priv: bigint) => h([priv, 77n]);
  return {
    poseidon: (xs) => h([...xs, 1n]),
    publicKey,
    sign: (msg, priv) => ({ r: h([msg, publicKey(priv), 1n]), s: h([msg, publicKey(priv), 2n]) }),
    verify: (msg, pub, r, s) => r === h([msg, pub, 1n]) && s === h([msg, pub, 2n]),
    randomFelt,
  };
}
