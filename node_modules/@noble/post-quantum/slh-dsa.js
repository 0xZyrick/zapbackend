/**
 * SLH-DSA: StateLess Hash-based Digital Signature Standard from
 * [FIPS-205](https://csrc.nist.gov/pubs/fips/205/ipd). A.k.a. Sphincs+ v3.1.
 *
 * There are many different kinds of SLH, but basically `sha2` / `shake` indicate internal hash,
 * `128` / `192` / `256` indicate security level, and `s` /`f` indicate trade-off (Small / Fast).
 *
 * Hashes function similarly to signatures. You hash a private key to get a public key,
 * which can be used to verify the private key. However, this only works once since
 * disclosing the pre-image invalidates the key.
 *
 * To address the "one-time" limitation, we can use a Merkle tree root hash:
 * h(h(h(0) || h(1)) || h(h(2) || h(3))))
 *
 * This allows us to have the same public key output from the hash, but disclosing one
 * path in the tree doesn't invalidate the others. By choosing a path related to the
 * message, we can "sign" it.
 *
 * Limitation: Only a fixed number of signatures can be made. For instance, a Merkle tree
 * with depth 8 allows 256 distinct messages. Using different trees for each node can
 * prevent forgeries, but the key will still degrade over time.
 *
 * WOTS: One-time signatures (can be forged if same key used twice).
 * FORS: Forest of Random Subsets
 *
 * Check out [official site](https://sphincs.org) & [repo](https://github.com/sphincs/sphincsplus).
 * @module
 */
/*! noble-post-quantum - MIT License (c) 2024 Paul Miller (paulmillr.com) */
import { hmac } from '@noble/hashes/hmac.js';
import { _SHA256, _SHA512, sha256, sha512 } from '@noble/hashes/sha2.js';
import { keccakP, shake256 } from '@noble/hashes/sha3.js';
import { concatBytes, swap32IfBE } from '@noble/hashes/utils.js';
import { abytes, checkHash, cleanBytes, equalBytes, getMask, getMessage, getMessagePrehash, randomBytes, validateSigOpts, validateVerOpts, } from './utils.js';
// Keys the internal SLH-DSA surface accepts. `context` is deliberately absent: the public
// wrappers consume it when they format M' and must not forward it, because a key that is
// accepted and then never read is the same silent downgrade this validation exists to prevent.
// `extraEntropy` is signing-only, so verification (which takes no options of its own) has none.
const INTERNAL_SIG_OPT_KEYS = /* @__PURE__ */ Object.freeze(['extraEntropy']);
const INTERNAL_VER_OPT_KEYS = /* @__PURE__ */ Object.freeze([]);
/** Winternitz signature params. */
/**
 * Built-in SLH-DSA Table 2 subset keyed by strength/profile.
 * SHA2 and SHAKE pairs share the same numeric rows here, so the hash family is chosen separately.
 * `securityLevel` stores 128/192/256-bit strengths for `checkHash(...)`,
 * not Table 2's category labels 1/3/5.
 * Other Table 2 columns such as `m`, public-key bytes, and signature bytes
 * stay derived at the export layer.
 */
export const PARAMS = /* @__PURE__ */ (() => Object.freeze({
    '128f': Object.freeze({ W: 16, N: 16, H: 66, D: 22, K: 33, A: 6, securityLevel: 128 }),
    '128s': Object.freeze({ W: 16, N: 16, H: 63, D: 7, K: 14, A: 12, securityLevel: 128 }),
    '192f': Object.freeze({ W: 16, N: 24, H: 66, D: 22, K: 33, A: 8, securityLevel: 192 }),
    '192s': Object.freeze({ W: 16, N: 24, H: 63, D: 7, K: 17, A: 14, securityLevel: 192 }),
    '256f': Object.freeze({ W: 16, N: 32, H: 68, D: 17, K: 35, A: 9, securityLevel: 256 }),
    '256s': Object.freeze({ W: 16, N: 32, H: 64, D: 8, K: 22, A: 14, securityLevel: 256 }),
}))();
// FIPS 205 `ADRS.setTypeAndClear(...)` selectors. Local names shorten the spec labels
// (`WOTS_HASH` -> `WOTS`, `TREE` -> `HASHTREE`, `FORS_ROOTS` -> `FORSPK`).
const AddressType = {
    WOTS: 0,
    WOTSPK: 1,
    HASHTREE: 2,
    FORSTREE: 3,
    FORSPK: 4,
    WOTSPRF: 5,
    FORSPRF: 6,
};
// Local FIPS 205 Algorithm 4 `base_2^b(...)` implementation. Bits are consumed in big-endian
// order within each input byte, and callers must provide at least `ceil(outLen * b / 8)` bytes;
// short inputs are not rejected and would zero-extend implicitly.
const base2b = (outLen, b) => {
    const mask = getMask(b);
    return (bytes) => {
        const baseB = new Uint32Array(outLen);
        for (let out = 0, pos = 0, bits = 0, total = 0; out < outLen; out++) {
            while (bits < b) {
                total = (total << 8) | bytes[pos++];
                bits += 8;
            }
            bits -= b;
            baseB[out] = (total >>> bits) & mask;
        }
        return baseB;
    };
};
const _1n = /* @__PURE__ */ BigInt(1);
const _8n = /* @__PURE__ */ BigInt(8);
const _0xffn = /* @__PURE__ */ BigInt(0xff);
function getMaskBig(bits) {
    return (_1n << BigInt(bits)) - _1n; // 4 -> 0b1111
}
function bytesToBigIntBE(bytes, off, len) {
    let n = BigInt(0);
    for (let i = 0; i < len; i++)
        n = (n << _8n) | BigInt(bytes[off + i]);
    return n;
}
function copyN(dst, dstOff, src, srcOff, n) {
    for (let i = 0; i < n; i++)
        dst[dstOff + i] = src[srcOff + i];
}
/** One parameter/hash instantiation of the public SLH-DSA API.
 * `keygen(seed)` is a deterministic 3N-byte library hook around the internal keygen flow,
 * and `getPublicKey(secretKey)` only extracts the embedded public key
 * instead of recomputing `PK.root`.
 */
function gen(opts, hashOpts_) {
    const hashOpts = hashOpts_;
    const { N, W, H, D, K, A, securityLevel } = opts;
    const getContext = hashOpts.getContext(opts);
    if (W !== 16)
        throw new Error('Unsupported Winternitz parameter');
    const WOTS_LOGW = 4;
    const WOTS_LEN1 = (8 * N) / WOTS_LOGW; // 2 * N
    const WOTS_LEN2 = 3; // For W = 16 and N in {16, 24, 32}
    const TREE_HEIGHT = Math.floor(H / D);
    const WOTS_LEN = WOTS_LEN1 + WOTS_LEN2;
    const WOTS_BYTES = WOTS_LEN * N;
    const AUTH_BYTES = TREE_HEIGHT * N;
    const FORS_TREE_BYTES = (A + 1) * N;
    const FORS_BYTES = K * FORS_TREE_BYTES;
    const HT_LAYER_BYTES = WOTS_BYTES + AUTH_BYTES;
    const SIG_LEN = N + FORS_BYTES + D * HT_LAYER_BYTES;
    const PK_LEN = 2 * N;
    const SK_LEN = 4 * N;
    const SEED_LEN = 3 * N;
    const isComp = hashOpts.isCompressed;
    const ADDR_BYTES = isComp ? 22 : 32;
    const OFFSET_LAYER = isComp ? 0 : 3;
    const OFFSET_TREE = isComp ? 1 : 8;
    const OFFSET_TYPE = isComp ? 9 : 19;
    const OFFSET_KP_ADDR2 = isComp ? 12 : 22;
    const OFFSET_KP_ADDR1 = isComp ? 13 : 23;
    const OFFSET_CHAIN_ADDR = isComp ? 17 : 27;
    const OFFSET_TREE_INDEX = isComp ? 18 : 28;
    const OFFSET_HASH_ADDR = isComp ? 21 : 31;
    const SUBTREE_LEN = OFFSET_TREE + 8;
    const WIDE_KP = TREE_HEIGHT > 8;
    const setTree = (addr, tree) => {
        let t = tree;
        for (let i = 7; i >= 0; i--, t >>= _8n)
            addr[OFFSET_TREE + i] = Number(t & _0xffn);
    };
    const setIndex = (addr, index) => {
        addr[OFFSET_TREE_INDEX] = index >>> 24;
        addr[OFFSET_TREE_INDEX + 1] = index >>> 16;
        addr[OFFSET_TREE_INDEX + 2] = index >>> 8;
        addr[OFFSET_TREE_INDEX + 3] = index;
    };
    const setKeypair = (addr, kp) => {
        addr[OFFSET_KP_ADDR1] = kp;
        if (WIDE_KP)
            addr[OFFSET_KP_ADDR2] = kp >>> 8;
    };
    const copySubtree = (dst, src) => {
        for (let i = 0; i < SUBTREE_LEN; i++)
            dst[i] = src[i];
    };
    const copyKeypairAddr = (dst, src) => {
        copySubtree(dst, src);
        dst[OFFSET_KP_ADDR1] = src[OFFSET_KP_ADDR1];
        if (WIDE_KP)
            dst[OFFSET_KP_ADDR2] = src[OFFSET_KP_ADDR2];
    };
    // FIPS 205 WOTS+ base-16 chain lengths (W = 16, len2 = 3): directly unpack nibbles + checksum.
    const chainLengthsInto = (msg, out) => {
        let csum = 0;
        for (let i = 0, p = 0; i < N; i++) {
            const b = msg[i];
            const hi = b >>> 4;
            const lo = b & 0xf;
            out[p++] = hi;
            out[p++] = lo;
            csum += 30 - hi - lo;
        }
        out[WOTS_LEN1] = (csum >>> 8) & 0xf;
        out[WOTS_LEN1 + 1] = (csum >>> 4) & 0xf;
        out[WOTS_LEN1 + 2] = csum & 0xf;
    };
    const messageToIndices = base2b(K, A);
    const TREE_BITS = TREE_HEIGHT * (D - 1);
    const LEAF_BITS = TREE_HEIGHT;
    const MD_BYTES = Math.ceil((A * K) / 8);
    const TREE_BYTES = Math.ceil(TREE_BITS / 8);
    const LEAF_BYTES = Math.ceil(TREE_HEIGHT / 8);
    const HASH_MSG_LEN = MD_BYTES + TREE_BYTES + LEAF_BYTES;
    const TREE_MASK = getMaskBig(TREE_BITS);
    const LEAF_MASK = getMask(LEAF_BITS);
    const TREE_HEIGHT_BIG = BigInt(TREE_HEIGHT);
    // `pk` is the full public key byte string `PK.seed || PK.root`; after splitting `Hmsg`,
    // mask away any spare high bits so `idx_tree` / `idx_leaf` match the spec's final mod-2^k steps.
    const hashMessage = (R, pk, msg, context) => {
        const digest = context.Hmsg(R, pk, msg, HASH_MSG_LEN);
        const md = digest.subarray(0, MD_BYTES);
        const tree = bytesToBigIntBE(digest, MD_BYTES, TREE_BYTES) & TREE_MASK;
        const leafIdx = Number(bytesToBigIntBE(digest, MD_BYTES + TREE_BYTES, LEAF_BYTES)) & LEAF_MASK;
        return { tree, leafIdx, md };
    };
    // Iterative `xmss_node` / `xmss_sign` core for FORS trees (height = A).
    const forsTreehash = (context, leafIdx, idxOffset, treeAddr, leafAddr, stack, current, authOut, authOff, rootOut, rootOff) => {
        const maxIdx = (1 << A) - 1;
        const forsLeafInto = context.forsLeafInto;
        const thash2Into = context.thash2Into;
        for (let idx = 0;; idx++) {
            const addrOffset = idx + idxOffset;
            setIndex(leafAddr, addrOffset);
            if (forsLeafInto) {
                forsLeafInto(current, N, leafAddr);
            }
            else {
                leafAddr[OFFSET_TYPE] = AddressType.FORSPRF;
                const prf = context.PRFaddr(leafAddr);
                leafAddr[OFFSET_TYPE] = AddressType.FORSTREE;
                copyN(current, N, context.thash1(prf, leafAddr), 0, N);
            }
            let h = 0;
            for (let i = idx, o = idxOffset, l = leafIdx;; h++, i >>>= 1, l >>>= 1, o >>>= 1) {
                if (h === A) {
                    copyN(rootOut, rootOff, current, N, N);
                    return;
                }
                if ((i ^ l) === 1)
                    copyN(authOut, authOff + h * N, current, N, N);
                if ((i & 1) === 0 && idx < maxIdx)
                    break;
                treeAddr[OFFSET_CHAIN_ADDR] = h + 1;
                setIndex(treeAddr, (i >> 1) + (o >> 1));
                copyN(current, 0, stack, h * N, N);
                if (thash2Into)
                    thash2Into(current, N, current, treeAddr);
                else
                    copyN(current, N, context.thashN(2, current, treeAddr), 0, N);
            }
            copyN(stack, h * N, current, N, N);
        }
    };
    // Fused `xmss_sign` / `xmss_node` core for hypertree layers (height = TREE_HEIGHT).
    const merkleSign = (context, wotsAddr, treeAddr, leafIdx, wotsSteps, wotsPk, stack, current, leafAddr, pkAddr, sigWotsOut, sigWotsOff, authOut, authOff, rootOut, rootOff) => {
        treeAddr[OFFSET_TYPE] = AddressType.HASHTREE;
        leafAddr.fill(0);
        copySubtree(leafAddr, wotsAddr);
        pkAddr.fill(0);
        copySubtree(pkAddr, wotsAddr);
        pkAddr[OFFSET_TYPE] = AddressType.WOTSPK;
        const maxIdx = (1 << TREE_HEIGHT) - 1;
        const wotsChainGen = context.wotsChainGen;
        const thash2Into = context.thash2Into;
        for (let idx = 0;; idx++) {
            const isTarget = idx === leafIdx && sigWotsOut !== null && wotsSteps !== null;
            setKeypair(leafAddr, idx);
            setKeypair(pkAddr, idx);
            if (wotsChainGen) {
                for (let i = 0; i < WOTS_LEN; i++) {
                    leafAddr[OFFSET_CHAIN_ADDR] = i;
                    wotsChainGen(wotsPk, i * N, isTarget ? sigWotsOut : null, sigWotsOff + i * N, leafAddr, isTarget ? wotsSteps[i] : -1);
                }
            }
            else {
                for (let i = 0; i < WOTS_LEN; i++) {
                    const wotsK = isTarget ? wotsSteps[i] : -1;
                    const pkOff = i * N;
                    const pk = wotsPk.subarray(pkOff, pkOff + N);
                    leafAddr[OFFSET_CHAIN_ADDR] = i;
                    leafAddr[OFFSET_HASH_ADDR] = 0;
                    leafAddr[OFFSET_TYPE] = AddressType.WOTSPRF;
                    pk.set(context.PRFaddr(leafAddr));
                    leafAddr[OFFSET_TYPE] = AddressType.WOTS;
                    for (let k = 0;; k++) {
                        if (k === wotsK)
                            copyN(sigWotsOut, sigWotsOff + pkOff, pk, 0, N);
                        if (k === W - 1)
                            break;
                        leafAddr[OFFSET_HASH_ADDR] = k;
                        pk.set(context.thash1(pk, leafAddr));
                    }
                }
            }
            copyN(current, N, context.thashN(WOTS_LEN, wotsPk, pkAddr), 0, N);
            let h = 0;
            for (let i = idx, l = leafIdx;; h++, i >>>= 1, l >>>= 1) {
                if (h === TREE_HEIGHT) {
                    copyN(rootOut, rootOff, current, N, N);
                    return;
                }
                if (authOut !== null && (i ^ l) === 1)
                    copyN(authOut, authOff + h * N, current, N, N);
                if ((i & 1) === 0 && idx < maxIdx)
                    break;
                treeAddr[OFFSET_CHAIN_ADDR] = h + 1;
                setIndex(treeAddr, i >> 1);
                copyN(current, 0, stack, h * N, N);
                if (thash2Into)
                    thash2Into(current, N, current, treeAddr);
                else
                    copyN(current, N, context.thashN(2, current, treeAddr), 0, N);
            }
            copyN(stack, h * N, current, N, N);
        }
    };
    // Algorithm 11 / 17 root reconstruction directly from an auth path slice into `out[outOff..]`.
    const computeRootInto = (leaf, leafOff, leafIdx, idxOffset, authSrc, authOff, treeHeight, context, addr, buffer, out, outOff) => {
        const thash2Into = context.thash2Into;
        if ((leafIdx & 1) !== 0) {
            copyN(buffer, N, leaf, leafOff, N);
            copyN(buffer, 0, authSrc, authOff, N);
        }
        else {
            copyN(buffer, 0, leaf, leafOff, N);
            copyN(buffer, N, authSrc, authOff, N);
        }
        leafIdx >>>= 1;
        idxOffset >>>= 1;
        for (let i = 0; i < treeHeight - 1; i++, leafIdx >>>= 1, idxOffset >>>= 1) {
            addr[OFFSET_CHAIN_ADDR] = i + 1;
            setIndex(addr, leafIdx + idxOffset);
            const aOff = authOff + (i + 1) * N;
            if ((leafIdx & 1) !== 0) {
                if (thash2Into)
                    thash2Into(buffer, N, buffer, addr);
                else
                    copyN(buffer, N, context.thashN(2, buffer, addr), 0, N);
                copyN(buffer, 0, authSrc, aOff, N);
            }
            else {
                if (thash2Into)
                    thash2Into(buffer, 0, buffer, addr);
                else
                    copyN(buffer, 0, context.thashN(2, buffer, addr), 0, N);
                copyN(buffer, N, authSrc, aOff, N);
            }
        }
        addr[OFFSET_CHAIN_ADDR] = treeHeight;
        setIndex(addr, leafIdx + idxOffset);
        if (thash2Into)
            thash2Into(out, outOff, buffer, addr);
        else
            copyN(out, outOff, context.thashN(2, buffer, addr), 0, N);
    };
    const internal = Object.freeze({
        info: Object.freeze({ type: 'internal-slh-dsa' }),
        lengths: Object.freeze({
            publicKey: PK_LEN,
            secretKey: SK_LEN,
            signature: SIG_LEN,
            seed: SEED_LEN,
            signRand: N,
        }),
        keygen(seed) {
            const ownSeed = seed === undefined;
            if (!ownSeed)
                abytes(seed, SEED_LEN, 'seed');
            const s = ownSeed ? randomBytes(SEED_LEN) : seed;
            const secretSeed = s.subarray(0, N);
            const secretPRF = s.subarray(N, 2 * N);
            const publicSeed = s.subarray(2 * N, SEED_LEN);
            const context = getContext(publicSeed, secretSeed);
            const topTreeAddr = new Uint8Array(ADDR_BYTES);
            const wotsAddr = new Uint8Array(ADDR_BYTES);
            const leafAddr = new Uint8Array(ADDR_BYTES);
            const pkAddr = new Uint8Array(ADDR_BYTES);
            const wotsPk = new Uint8Array(WOTS_BYTES);
            const stack = new Uint8Array(AUTH_BYTES);
            const current = new Uint8Array(2 * N);
            try {
                topTreeAddr[OFFSET_LAYER] = D - 1;
                wotsAddr[OFFSET_LAYER] = D - 1;
                const publicKey = new Uint8Array(PK_LEN);
                publicKey.set(publicSeed, 0);
                // PK.root ← xmss_node(SK.seed, 0, h', PK.seed, ADRS)
                merkleSign(context, wotsAddr, topTreeAddr, ~0 >>> 0, null, wotsPk, stack, current, leafAddr, pkAddr, null, 0, null, 0, publicKey, N);
                const secretKey = new Uint8Array(SK_LEN);
                secretKey.set(secretSeed, 0);
                secretKey.set(secretPRF, N);
                secretKey.set(publicKey, 2 * N);
                return { publicKey, secretKey };
            }
            finally {
                context.clean();
                topTreeAddr.fill(0);
                wotsAddr.fill(0);
                leafAddr.fill(0);
                pkAddr.fill(0);
                wotsPk.fill(0);
                stack.fill(0);
                current.fill(0);
                if (ownSeed)
                    s.fill(0);
            }
        },
        getPublicKey: (secretKey) => {
            abytes(secretKey, SK_LEN, 'secretKey');
            return Uint8Array.from(secretKey.subarray(2 * N, SK_LEN));
        },
        sign: (msg, sk, opts = {}) => {
            opts = validateSigOpts(opts, INTERNAL_SIG_OPT_KEYS);
            abytes(sk, SK_LEN, 'secretKey');
            const skSeed = sk.subarray(0, N);
            const skPRF = sk.subarray(N, 2 * N);
            const pk = sk.subarray(2 * N, SK_LEN);
            const pkSeed = pk.subarray(0, N);
            const { extraEntropy } = opts;
            const ownRand = extraEntropy === undefined;
            const random = extraEntropy === false ? pkSeed : ownRand ? randomBytes(N) : abytes(extraEntropy, N);
            const context = getContext(pkSeed, skSeed);
            const wotsAddr = new Uint8Array(ADDR_BYTES);
            const forsLeaf = new Uint8Array(ADDR_BYTES);
            const forsTreeAddr = new Uint8Array(ADDR_BYTES);
            const forsPkAddr = new Uint8Array(ADDR_BYTES);
            const treeAddr = new Uint8Array(ADDR_BYTES);
            const leafAddr = new Uint8Array(ADDR_BYTES);
            const pkAddr = new Uint8Array(ADDR_BYTES);
            const forsRoots = new Uint8Array(K * N);
            const forsStack = new Uint8Array(A * N);
            const htStack = new Uint8Array(AUTH_BYTES);
            const current = new Uint8Array(2 * N);
            const wotsPk = new Uint8Array(WOTS_BYTES);
            const wotsSteps = new Uint32Array(WOTS_LEN);
            const root = new Uint8Array(N);
            let indices;
            let R;
            try {
                const SIG = new Uint8Array(SIG_LEN);
                // Generate randomizer R ← PRFmsg(SK.prf, opt_rand, M)
                R = context.PRFmsg(skPRF, random, msg);
                SIG.set(R, 0);
                let { tree, leafIdx, md } = hashMessage(R, pk, msg, context);
                wotsAddr[OFFSET_TYPE] = AddressType.WOTS;
                setTree(wotsAddr, tree);
                setKeypair(wotsAddr, leafIdx);
                copyKeypairAddr(forsLeaf, wotsAddr);
                copyKeypairAddr(forsTreeAddr, wotsAddr);
                indices = messageToIndices(md);
                // FORS signatures directly into SIG[N..]
                let sigOff = N;
                const prfInto = context.prfInto;
                for (let i = 0; i < K; i++) {
                    const idxOffset = i << A;
                    forsTreeAddr[OFFSET_TYPE] = AddressType.FORSPRF;
                    forsTreeAddr[OFFSET_CHAIN_ADDR] = 0;
                    setIndex(forsTreeAddr, indices[i] + idxOffset);
                    if (prfInto)
                        prfInto(SIG, sigOff, forsTreeAddr);
                    else
                        copyN(SIG, sigOff, context.PRFaddr(forsTreeAddr), 0, N);
                    sigOff += N;
                    forsTreeAddr[OFFSET_TYPE] = AddressType.FORSTREE;
                    forsTreehash(context, indices[i], idxOffset, forsTreeAddr, forsLeaf, forsStack, current, SIG, sigOff, forsRoots, i * N);
                    sigOff += A * N;
                }
                copyKeypairAddr(forsPkAddr, wotsAddr);
                forsPkAddr[OFFSET_TYPE] = AddressType.FORSPK;
                root.set(context.thashN(K, forsRoots, forsPkAddr));
                // Hypertree WOTS+ signatures directly into SIG
                treeAddr[OFFSET_TYPE] = AddressType.HASHTREE;
                for (let i = 0; i < D; i++, tree >>= TREE_HEIGHT_BIG) {
                    treeAddr[OFFSET_LAYER] = i;
                    setTree(treeAddr, tree);
                    copySubtree(wotsAddr, treeAddr);
                    setKeypair(wotsAddr, leafIdx);
                    chainLengthsInto(root, wotsSteps);
                    merkleSign(context, wotsAddr, treeAddr, leafIdx, wotsSteps, wotsPk, htStack, current, leafAddr, pkAddr, SIG, sigOff, SIG, sigOff + WOTS_BYTES, root, 0);
                    sigOff += HT_LAYER_BYTES;
                    leafIdx = Number(tree & BigInt(LEAF_MASK));
                }
                return SIG;
            }
            finally {
                context.clean();
                if (R !== undefined)
                    R.fill(0);
                if (ownRand)
                    random.fill(0);
                if (indices !== undefined)
                    indices.fill(0);
                wotsAddr.fill(0);
                forsLeaf.fill(0);
                forsTreeAddr.fill(0);
                forsPkAddr.fill(0);
                treeAddr.fill(0);
                leafAddr.fill(0);
                pkAddr.fill(0);
                forsRoots.fill(0);
                forsStack.fill(0);
                htStack.fill(0);
                current.fill(0);
                wotsPk.fill(0);
                wotsSteps.fill(0);
                root.fill(0);
            }
        },
        verify: (sig, msg, publicKey, opts = {}) => {
            // The internal verify reads no options; reject any so a stray key (e.g. a caller
            // mistaking this for the public verify and passing `context`) is reported rather than
            // silently swallowed by this function's arity.
            validateVerOpts(opts, INTERNAL_VER_OPT_KEYS);
            abytes(publicKey, PK_LEN, 'publicKey');
            // FIPS 205 Algorithm 20 step 1 rejects wrong-length signatures. Like ml-dsa, treat that as
            // API misuse and throw (TypeError for non-bytes, RangeError for a wrong length); only
            // correctly-sized signatures that fail verification return false.
            abytes(sig, SIG_LEN, 'signature');
            const pkSeed = publicKey.subarray(0, N);
            const pubRoot = publicKey.subarray(N, PK_LEN);
            const context = getContext(pkSeed);
            const wotsAddr = new Uint8Array(ADDR_BYTES);
            const forsTreeAddr = new Uint8Array(ADDR_BYTES);
            const forsPkAddr = new Uint8Array(ADDR_BYTES);
            const treeAddr = new Uint8Array(ADDR_BYTES);
            const wotsPkAddr = new Uint8Array(ADDR_BYTES);
            const forsRoots = new Uint8Array(K * N);
            const wotsPk = new Uint8Array(WOTS_BYTES);
            const wotsSteps = new Uint32Array(WOTS_LEN);
            const buffer = new Uint8Array(2 * N);
            const leafBuf = new Uint8Array(N);
            const root = new Uint8Array(N);
            try {
                const random = sig.subarray(0, N);
                let { tree, leafIdx, md } = hashMessage(random, publicKey, msg, context);
                wotsAddr[OFFSET_TYPE] = AddressType.WOTS;
                setTree(wotsAddr, tree);
                setKeypair(wotsAddr, leafIdx);
                // FORS signature verification
                copyKeypairAddr(forsTreeAddr, wotsAddr);
                forsTreeAddr[OFFSET_TYPE] = AddressType.FORSTREE;
                const indices = messageToIndices(md);
                const thash1Into = context.thash1Into;
                let sigOff = N;
                for (let i = 0; i < K; i++) {
                    const idxOffset = i << A;
                    forsTreeAddr[OFFSET_CHAIN_ADDR] = 0;
                    setIndex(forsTreeAddr, indices[i] + idxOffset);
                    if (thash1Into)
                        thash1Into(leafBuf, 0, sig, sigOff, forsTreeAddr);
                    else
                        copyN(leafBuf, 0, context.thash1(sig.subarray(sigOff, sigOff + N), forsTreeAddr), 0, N);
                    sigOff += N;
                    computeRootInto(leafBuf, 0, indices[i], idxOffset, sig, sigOff, A, context, forsTreeAddr, buffer, forsRoots, i * N);
                    sigOff += A * N;
                }
                copyKeypairAddr(forsPkAddr, wotsAddr);
                forsPkAddr[OFFSET_TYPE] = AddressType.FORSPK;
                root.set(context.thashN(K, forsRoots, forsPkAddr));
                // Hypertree WOTS+ verification
                treeAddr[OFFSET_TYPE] = AddressType.HASHTREE;
                wotsPkAddr[OFFSET_TYPE] = AddressType.WOTSPK;
                const wotsChainVer = context.wotsChainVer;
                for (let i = 0; i < D; i++, tree >>= TREE_HEIGHT_BIG) {
                    treeAddr[OFFSET_LAYER] = i;
                    setTree(treeAddr, tree);
                    copySubtree(wotsAddr, treeAddr);
                    setKeypair(wotsAddr, leafIdx);
                    copyKeypairAddr(wotsPkAddr, wotsAddr);
                    chainLengthsInto(root, wotsSteps);
                    if (wotsChainVer) {
                        for (let j = 0; j < WOTS_LEN; j++) {
                            wotsAddr[OFFSET_CHAIN_ADDR] = j;
                            wotsChainVer(wotsPk, j * N, sig, sigOff + j * N, wotsAddr, wotsSteps[j]);
                        }
                    }
                    else {
                        for (let j = 0; j < WOTS_LEN; j++) {
                            wotsAddr[OFFSET_CHAIN_ADDR] = j;
                            const start = wotsSteps[j];
                            const pkOff = j * N;
                            const out = wotsPk.subarray(pkOff, pkOff + N);
                            copyN(wotsPk, pkOff, sig, sigOff + pkOff, N);
                            for (let k = start; k < W - 1; k++) {
                                wotsAddr[OFFSET_HASH_ADDR] = k;
                                out.set(context.thash1(out, wotsAddr));
                            }
                        }
                    }
                    sigOff += WOTS_BYTES;
                    leafBuf.set(context.thashN(WOTS_LEN, wotsPk, wotsPkAddr));
                    computeRootInto(leafBuf, 0, leafIdx, 0, sig, sigOff, TREE_HEIGHT, context, treeAddr, buffer, root, 0);
                    sigOff += AUTH_BYTES;
                    leafIdx = Number(tree & BigInt(LEAF_MASK));
                }
                return equalBytes(root, pubRoot);
            }
            finally {
                context.clean();
            }
        },
    });
    return Object.freeze({
        info: Object.freeze({ type: 'slh-dsa' }),
        internal,
        securityLevel,
        lengths: internal.lengths,
        keygen: internal.keygen,
        getPublicKey: internal.getPublicKey,
        sign: (msg, secretKey, opts = {}) => {
            opts = validateSigOpts(opts);
            const M = getMessage(msg, opts.context);
            // `context` is consumed by getMessage() above; forwarding it would make the internal
            // surface accept a key it never reads.
            const res = internal.sign(M, secretKey, { extraEntropy: opts.extraEntropy });
            cleanBytes(M);
            return res;
        },
        verify: (sig, msg, publicKey, opts = {}) => {
            opts = validateVerOpts(opts);
            return internal.verify(sig, getMessage(msg, opts.context), publicKey);
        },
        prehash: (hash) => {
            checkHash(hash, securityLevel);
            const rawHash = hash;
            return Object.freeze({
                info: Object.freeze({ type: 'hashslh-dsa' }),
                lengths: internal.lengths,
                keygen: internal.keygen,
                getPublicKey: internal.getPublicKey,
                sign: (msg, secretKey, opts = {}) => {
                    opts = validateSigOpts(opts);
                    const M = getMessagePrehash(rawHash, msg, opts.context);
                    // As above: getMessagePrehash() consumes `context`, so it must not travel further.
                    const res = internal.sign(M, secretKey, { extraEntropy: opts.extraEntropy });
                    cleanBytes(M);
                    return res;
                },
                verify: (sig, msg, publicKey, opts = {}) => {
                    opts = validateVerOpts(opts);
                    return internal.verify(sig, getMessagePrehash(rawHash, msg, opts.context), publicKey);
                },
            });
        },
    });
}
// FIPS 205 §11.1 SHAKE instantiation: this path hashes the full uncompressed 32-byte address,
// unlike the compressed 22-byte SHA2 path in §11.2.
// Single-block inputs (PRFaddr, thash1, thashN(2): 64..128 bytes < 136 rate) run directly on a
// per-context 200-byte keccakP sponge; multi-block thashN(WOTS_LEN/K) keeps shake256's absorbBlocksBI.
const genShake = () => (opts) => (pubSeed, skSeed) => {
    const { N } = opts;
    const h0 = shake256.create({}).update(pubSeed);
    const h0tmp = h0.clone();
    const st = new Uint8Array(200);
    const st32 = new Uint32Array(st.buffer);
    const thashOut = new Uint8Array(N);
    const prfOut = new Uint8Array(N);
    const chainBuf = new Uint8Array(N);
    const off1 = N + 32;
    const pad1 = off1 + N; // 64 / 80 / 96 (< 136)
    const pad2 = off1 + 2 * N; // 80 / 104 / 128 (< 136)
    const permute = () => {
        swap32IfBE(st32);
        keccakP(st32);
        swap32IfBE(st32);
    };
    const hash1Block = (addr, inp, inpOff) => {
        st32.fill(0);
        for (let i = 0; i < N; i++)
            st[i] = pubSeed[i];
        for (let i = 0; i < 32; i++)
            st[N + i] = addr[i];
        for (let i = 0; i < N; i++)
            st[off1 + i] = inp[inpOff + i];
        st[pad1] = 0x1f;
        st[135] = 0x80;
        permute();
    };
    const thash = (blocks, input, addr) => {
        const len = blocks * N;
        if (blocks === 1) {
            hash1Block(addr, input, 0);
            copyN(thashOut, 0, st, 0, N);
            return thashOut;
        }
        if (blocks === 2) {
            st32.fill(0);
            for (let i = 0; i < N; i++)
                st[i] = pubSeed[i];
            for (let i = 0; i < 32; i++)
                st[N + i] = addr[i];
            const n2 = N << 1;
            for (let i = 0; i < n2; i++)
                st[off1 + i] = input[i];
            st[pad2] = 0x1f;
            st[135] = 0x80;
            permute();
            copyN(thashOut, 0, st, 0, N);
            return thashOut;
        }
        h0._cloneInto(h0tmp)
            .update(addr)
            .update(input.length === len ? input : input.subarray(0, len))
            .xofInto(thashOut);
        return thashOut;
    };
    return {
        PRFaddr: (addr) => {
            if (!skSeed)
                throw new Error('no sk seed');
            hash1Block(addr, skSeed, 0);
            copyN(prfOut, 0, st, 0, N);
            return prfOut;
        },
        prfInto: (out, outOff, addr) => {
            if (!skSeed)
                throw new Error('no sk seed');
            hash1Block(addr, skSeed, 0);
            copyN(out, outOff, st, 0, N);
        },
        PRFmsg: (skPRF, random, msg) => {
            return shake256
                .create({})
                .update(skPRF)
                .update(random)
                .update(msg)
                .digest()
                .subarray(0, N);
        },
        Hmsg: (R, pk, m, outLen) => {
            return shake256.create({}).update(R.subarray(0, N)).update(pk).update(m).xof(outLen);
        },
        thash1: thash.bind(null, 1),
        thashN: thash,
        thash1Into: (out, outOff, inp, inpOff, addr) => {
            hash1Block(addr, inp, inpOff);
            copyN(out, outOff, st, 0, N);
        },
        thash2Into: (out, outOff, inp, addr) => {
            st32.fill(0);
            for (let i = 0; i < N; i++)
                st[i] = pubSeed[i];
            for (let i = 0; i < 32; i++)
                st[N + i] = addr[i];
            const n2 = N << 1;
            for (let i = 0; i < n2; i++)
                st[off1 + i] = inp[i];
            st[pad2] = 0x1f;
            st[135] = 0x80;
            permute();
            copyN(out, outOff, st, 0, N);
        },
        forsLeafInto: (out, outOff, addr) => {
            if (!skSeed)
                throw new Error('no sk seed');
            addr[19] = AddressType.FORSPRF;
            hash1Block(addr, skSeed, 0);
            copyN(chainBuf, 0, st, 0, N);
            addr[19] = AddressType.FORSTREE;
            hash1Block(addr, chainBuf, 0);
            copyN(out, outOff, st, 0, N);
        },
        wotsChainGen: (pkOut, pkOff, sigOut, sigOff, addr, sigStep) => {
            if (!skSeed)
                throw new Error('no sk seed');
            addr[31] = 0;
            addr[19] = AddressType.WOTSPRF;
            hash1Block(addr, skSeed, 0);
            copyN(chainBuf, 0, st, 0, N);
            addr[19] = AddressType.WOTS;
            if (sigStep === 0)
                copyN(sigOut, sigOff, chainBuf, 0, N);
            for (let k = 0; k < 15; k++) {
                addr[31] = k;
                hash1Block(addr, chainBuf, 0);
                copyN(chainBuf, 0, st, 0, N);
                if (k + 1 === sigStep)
                    copyN(sigOut, sigOff, chainBuf, 0, N);
            }
            copyN(pkOut, pkOff, chainBuf, 0, N);
        },
        wotsChainVer: (pkOut, pkOff, sigIn, sigOff, addr, start) => {
            copyN(chainBuf, 0, sigIn, sigOff, N);
            for (let k = start; k < 15; k++) {
                addr[31] = k;
                hash1Block(addr, chainBuf, 0);
                copyN(chainBuf, 0, st, 0, N);
            }
            copyN(pkOut, pkOff, chainBuf, 0, N);
        },
        clean: () => {
            h0.destroy();
            h0tmp.destroy();
            st.fill(0);
            thashOut.fill(0);
            prfOut.fill(0);
            chainBuf.fill(0);
        },
    };
};
const SHAKE_SIMPLE = /* @__PURE__ */ (() => ({ isCompressed: false, getContext: genShake() }))();
/**
 * SLH-DSA-SHAKE-128f: Table 2 row `n=16, h=66, d=22, h'=3, a=6, k=33, lg w=4, m=34`;
 * lengths `publicKey=32`, `secretKey=64`, `signature=17088`, `seed=48`, `signRand=16`.
 * Also exposes `.prehash(...)`.
 */
export const slh_dsa_shake_128f = /* @__PURE__ */ (() => gen(PARAMS['128f'], SHAKE_SIMPLE))();
/**
 * SLH-DSA-SHAKE-128s: Table 2 row `n=16, h=63, d=7, h'=9, a=12, k=14, lg w=4, m=30`;
 * lengths `publicKey=32`, `secretKey=64`, `signature=7856`, `seed=48`, `signRand=16`.
 * Also exposes `.prehash(...)`.
 */
export const slh_dsa_shake_128s = /* @__PURE__ */ (() => gen(PARAMS['128s'], SHAKE_SIMPLE))();
/**
 * SLH-DSA-SHAKE-192f: Table 2 row `n=24, h=66, d=22, h'=3, a=8, k=33, lg w=4, m=42`;
 * lengths `publicKey=48`, `secretKey=96`, `signature=35664`, `seed=72`, `signRand=24`.
 * Also exposes `.prehash(...)`.
 */
export const slh_dsa_shake_192f = /* @__PURE__ */ (() => gen(PARAMS['192f'], SHAKE_SIMPLE))();
/**
 * SLH-DSA-SHAKE-192s: Table 2 row `n=24, h=63, d=7, h'=9, a=14, k=17, lg w=4, m=39`;
 * lengths `publicKey=48`, `secretKey=96`, `signature=16224`, `seed=72`, `signRand=24`.
 * Also exposes `.prehash(...)`.
 */
export const slh_dsa_shake_192s = /* @__PURE__ */ (() => gen(PARAMS['192s'], SHAKE_SIMPLE))();
/**
 * SLH-DSA-SHAKE-256f: Table 2 row `n=32, h=68, d=17, h'=4, a=9, k=35, lg w=4, m=49`;
 * lengths `publicKey=64`, `secretKey=128`, `signature=49856`, `seed=96`, `signRand=32`.
 * Also exposes `.prehash(...)`.
 */
export const slh_dsa_shake_256f = /* @__PURE__ */ (() => gen(PARAMS['256f'], SHAKE_SIMPLE))();
/**
 * SLH-DSA-SHAKE-256s: Table 2 row `n=32, h=64, d=8, h'=8, a=14, k=22, lg w=4, m=47`;
 * lengths `publicKey=64`, `secretKey=128`, `signature=29792`, `seed=96`, `signRand=32`.
 * Also exposes `.prehash(...)`.
 */
export const slh_dsa_shake_256s = /* @__PURE__ */ (() => gen(PARAMS['256s'], SHAKE_SIMPLE))();
// Write first `words` big-endian int32 words from `S` into `dst[dstOff..]`.
function writeWordsBE(dst, dstOff, S, words) {
    for (let i = 0, p = dstOff; i < words; i++, p += 4) {
        const w = S[i];
        dst[p] = w >>> 24;
        dst[p + 1] = w >>> 16;
        dst[p + 2] = w >>> 8;
        dst[p + 3] = w;
    }
}
// Reuses `@noble/hashes`'s `_SHA256` compression engine directly on fixed 1-block SLH-DSA inputs
// (`PK.seed || 0^(64-N)` pre-hashed once, then 22-byte ADRS_c || N-byte input <= 54 bytes),
// bypassing per-call `HashMD` `_cloneInto` / `update` / `digestInto` overhead.
class FastSHA256 extends _SHA256 {
    initS;
    blk;
    blkView;
    prfBlk;
    prfView;
    N;
    words;
    bits1Hi;
    bits1Lo;
    hasSk;
    constructor(pubSeed, N, skSeed) {
        super();
        this.N = N;
        this.words = N >>> 2;
        this.initS = new Int32Array(8);
        this.blk = new Uint8Array(64);
        this.blkView = new DataView(this.blk.buffer);
        this.blk.set(pubSeed, 0);
        this.process(this.blkView, 0);
        this.initS.set(this.S);
        this.roundClean();
        this.blk.fill(0);
        const bits1 = (86 + N) * 8; // (64 + 22 + N) * 8
        this.bits1Hi = bits1 >>> 8;
        this.bits1Lo = bits1 & 0xff;
        this.prfBlk = new Uint8Array(64);
        this.prfView = new DataView(this.prfBlk.buffer);
        this.hasSk = skSeed !== undefined;
        if (skSeed !== undefined) {
            this.prfBlk.set(skSeed, 22);
            this.prfBlk[22 + N] = 0x80;
            this.prfBlk[62] = this.bits1Hi;
            this.prfBlk[63] = this.bits1Lo;
        }
    }
    loadInit() {
        const { S, initS } = this;
        S[0] = initS[0];
        S[1] = initS[1];
        S[2] = initS[2];
        S[3] = initS[3];
        S[4] = initS[4];
        S[5] = initS[5];
        S[6] = initS[6];
        S[7] = initS[7];
        return S;
    }
    compressPrf(addr) {
        if (!this.hasSk)
            throw new Error('No sk seed');
        const { prfBlk, prfView } = this;
        for (let i = 0; i < 22; i++)
            prfBlk[i] = addr[i];
        const S = this.loadInit();
        this.process(prfView, 0);
        // Immediately wipe shared SHA256_W schedule after hashing sk_seed.
        this.roundClean();
        return S;
    }
    prfInto(out, outOff, addr) {
        writeWordsBE(out, outOff, this.compressPrf(addr), this.words);
    }
    thash1Into(out, outOff, inp, inpOff, addr) {
        const { blk, blkView, N } = this;
        for (let i = 0; i < 22; i++)
            blk[i] = addr[i];
        for (let i = 0; i < N; i++)
            blk[22 + i] = inp[inpOff + i];
        blk[22 + N] = 0x80;
        for (let i = 23 + N; i < 62; i++)
            blk[i] = 0;
        blk[62] = this.bits1Hi;
        blk[63] = this.bits1Lo;
        const S = this.loadInit();
        this.process(blkView, 0);
        writeWordsBE(out, outOff, S, this.words);
    }
    // Only used for N = 16 (`sha2_128f/s`), where 22 + 32 = 54 <= 55 fits in 1 SHA-256 block.
    thash2Into16(out, outOff, inp, addr) {
        const { blk, blkView } = this;
        for (let i = 0; i < 22; i++)
            blk[i] = addr[i];
        for (let i = 0; i < 32; i++)
            blk[22 + i] = inp[i];
        blk[54] = 0x80;
        blk[55] = 0;
        blk[56] = 0;
        blk[57] = 0;
        blk[58] = 0;
        blk[59] = 0;
        blk[60] = 0;
        blk[61] = 0;
        blk[62] = 3; // (64 + 54) * 8 = 944 = (3 << 8) | 176
        blk[63] = 176;
        const S = this.loadInit();
        this.process(blkView, 0);
        writeWordsBE(out, outOff, S, 4);
    }
    forsLeafInto(out, outOff, addr) {
        const { blk, blkView, N, words } = this;
        addr[9] = AddressType.FORSPRF;
        const S0 = this.compressPrf(addr);
        for (let i = 0; i < 22; i++)
            blk[i] = addr[i];
        blk[9] = AddressType.FORSTREE;
        writeWordsBE(blk, 22, S0, words);
        blk[22 + N] = 0x80;
        for (let i = 23 + N; i < 62; i++)
            blk[i] = 0;
        blk[62] = this.bits1Hi;
        blk[63] = this.bits1Lo;
        const S = this.loadInit();
        this.process(blkView, 0);
        writeWordsBE(out, outOff, S, words);
    }
    wotsChainGen(pkOut, pkOff, sigOut, sigOff, addr, sigStep) {
        const { blk, blkView, N, words } = this;
        addr[21] = 0;
        addr[9] = AddressType.WOTSPRF;
        const S0 = this.compressPrf(addr);
        for (let i = 0; i < 22; i++)
            blk[i] = addr[i];
        blk[9] = AddressType.WOTS;
        writeWordsBE(blk, 22, S0, words);
        blk[22 + N] = 0x80;
        for (let i = 23 + N; i < 62; i++)
            blk[i] = 0;
        blk[62] = this.bits1Hi;
        blk[63] = this.bits1Lo;
        if (sigStep === 0)
            copyN(sigOut, sigOff, blk, 22, N);
        for (let k = 0; k < 15; k++) {
            blk[21] = k;
            const S = this.loadInit();
            this.process(blkView, 0);
            writeWordsBE(blk, 22, S, words);
            if (k + 1 === sigStep)
                copyN(sigOut, sigOff, blk, 22, N);
        }
        copyN(pkOut, pkOff, blk, 22, N);
    }
    wotsChainVer(pkOut, pkOff, sigIn, sigOff, addr, start) {
        const { blk, blkView, N, words } = this;
        for (let i = 0; i < 22; i++)
            blk[i] = addr[i];
        for (let i = 0; i < N; i++)
            blk[22 + i] = sigIn[sigOff + i];
        blk[22 + N] = 0x80;
        for (let i = 23 + N; i < 62; i++)
            blk[i] = 0;
        blk[62] = this.bits1Hi;
        blk[63] = this.bits1Lo;
        for (let k = start; k < 15; k++) {
            blk[21] = k;
            const S = this.loadInit();
            this.process(blkView, 0);
            writeWordsBE(blk, 22, S, words);
        }
        copyN(pkOut, pkOff, blk, 22, N);
    }
    clean() {
        this.initS.fill(0);
        this.blk.fill(0);
        this.prfBlk.fill(0);
        this.roundClean();
        this.destroy();
    }
}
// Reuses `@noble/hashes`'s `_SHA512` compression engine on 1-block `thashN(2)` inputs
// for `192f/s` and `256f/s` (`22 + 2*N = 70 or 86 <= 111` bytes).
class FastSHA512 extends _SHA512 {
    initS;
    blk;
    blkView;
    N;
    words;
    len2;
    bits2Hi;
    bits2Lo;
    constructor(pubSeed, N) {
        super();
        this.N = N;
        this.words = N >>> 2;
        this.len2 = 22 + 2 * N;
        const bits2 = (128 + this.len2) * 8;
        this.bits2Hi = bits2 >>> 8;
        this.bits2Lo = bits2 & 0xff;
        this.initS = new Int32Array(16);
        this.blk = new Uint8Array(128);
        this.blkView = new DataView(this.blk.buffer);
        this.blk.set(pubSeed, 0);
        this.process(this.blkView, 0);
        this.initS.set(this.S);
        this.roundClean();
        this.blk.fill(0);
    }
    thash2Into(out, outOff, inp, addr) {
        const { S, initS, blk, blkView, len2, N } = this;
        for (let i = 0; i < 16; i++)
            S[i] = initS[i];
        for (let i = 0; i < 22; i++)
            blk[i] = addr[i];
        const n2 = N << 1;
        for (let i = 0; i < n2; i++)
            blk[22 + i] = inp[i];
        blk[len2] = 0x80;
        for (let i = len2 + 1; i < 126; i++)
            blk[i] = 0;
        blk[126] = this.bits2Hi;
        blk[127] = this.bits2Lo;
        this.process(blkView, 0);
        writeWordsBE(out, outOff, S, this.words);
    }
    clean() {
        this.initS.fill(0);
        this.blk.fill(0);
        this.roundClean();
        this.destroy();
    }
}
// FIPS 205 §11.2 SHA2 instantiation. Category-1 keeps everything on SHA-256, while category-3/5
// keep `PRFaddr` / `thash1` on SHA-256 and switch `PRFmsg`, `Hmsg`, and `thashN` to SHA-512.
const genSha = (h1, mkFast512) => (opts) => (pub_seed, sk_seed) => {
    const { N } = opts;
    const fast256 = new FastSHA256(pub_seed, N, sk_seed);
    const fast512 = mkFast512 ? mkFast512(pub_seed, N) : null;
    // Multi-block `thashN` (WOTS_LEN and K blocks) uses `HashMD` with pre-hashed `PK.seed || 0...`.
    const h1ps = h1
        .create()
        .update(pub_seed)
        .update(new Uint8Array(h1.blockLen - N));
    const h1tmp = h1ps.clone();
    const h0out = new Uint8Array(N);
    const h1out = new Uint8Array(h1.outputLen);
    const prfOut = new Uint8Array(N);
    const h1outN = h1out.subarray(0, N);
    const counterB = new Uint8Array(4);
    // https://www.rfc-editor.org/rfc/rfc8017.html#appendix-B.2.1
    // This local helper is intentionally stricter than generic MGF1 reuse: current SLH-DSA callers
    // only request tiny `m`-byte outputs, but the guard below rejects `length > 2^32` instead of
    // RFC 8017's broader `maskLen > 2^32 * hLen` bound.
    function mgf1(seed, length, hash) {
        const out = new Uint8Array(Math.ceil(length / hash.outputLen) * hash.outputLen);
        // NOT 2^32-1
        if (length > 2 ** 32)
            throw new Error('mask too long');
        for (let counter = 0, o = out; o.length; counter++) {
            counterB[0] = counter >>> 24;
            counterB[1] = counter >>> 16;
            counterB[2] = counter >>> 8;
            counterB[3] = counter;
            hash.create().update(seed).update(counterB).digestInto(o);
            o = o.subarray(hash.outputLen);
        }
        cleanBytes(out.subarray(length));
        return out.subarray(0, length);
    }
    return {
        PRFaddr: (addr) => {
            fast256.prfInto(prfOut, 0, addr);
            return prfOut;
        },
        prfInto: (out, outOff, addr) => {
            fast256.prfInto(out, outOff, addr);
        },
        PRFmsg: (skPRF, random, msg) => {
            return hmac
                .create(h1, skPRF)
                .update(random)
                .update(msg)
                .digest()
                .subarray(0, N);
        },
        Hmsg: (R, pk, m, outLen) => {
            const seed = concatBytes(R.subarray(0, N), pk.subarray(0, N), h1.create().update(R.subarray(0, N)).update(pk).update(m).digest());
            return mgf1(seed, outLen, h1);
        },
        thash1: (input, addr) => {
            fast256.thash1Into(h0out, 0, input, 0, addr);
            return h0out;
        },
        thash1Into: (out, outOff, inp, inpOff, addr) => {
            fast256.thash1Into(out, outOff, inp, inpOff, addr);
        },
        thash2Into: fast512 === null
            ? (out, outOff, inp, addr) => fast256.thash2Into16(out, outOff, inp, addr)
            : (out, outOff, inp, addr) => fast512.thash2Into(out, outOff, inp, addr),
        forsLeafInto: (out, outOff, addr) => {
            fast256.forsLeafInto(out, outOff, addr);
        },
        wotsChainGen: (pkOut, pkOff, sigOut, sigOff, addr, sigStep) => {
            fast256.wotsChainGen(pkOut, pkOff, sigOut, sigOff, addr, sigStep);
        },
        wotsChainVer: (pkOut, pkOff, sigIn, sigOff, addr, start) => {
            fast256.wotsChainVer(pkOut, pkOff, sigIn, sigOff, addr, start);
        },
        thashN: (blocks, input, addr) => {
            const len = blocks * N;
            h1ps
                ._cloneInto(h1tmp)
                .update(addr)
                .update(input.length === len ? input : input.subarray(0, len))
                .digestInto(h1out);
            return h1outN;
        },
        clean: () => {
            fast256.clean();
            if (fast512 !== null)
                fast512.clean();
            h1ps.destroy();
            h1tmp.destroy();
            h0out.fill(0);
            h1out.fill(0);
            prfOut.fill(0);
        },
    };
};
const SHA256_SIMPLE = /* @__PURE__ */ (() => ({
    isCompressed: true,
    getContext: genSha(sha256),
}))();
const SHA512_SIMPLE = /* @__PURE__ */ (() => ({
    isCompressed: true,
    getContext: genSha(sha512, (pubSeed, N) => new FastSHA512(pubSeed, N)),
}))();
/**
 * SLH-DSA-SHA2-128f: Table 2 row `n=16, h=66, d=22, h'=3, a=6, k=33, lg w=4, m=34`;
 * lengths `publicKey=32`, `secretKey=64`, `signature=17088`, `seed=48`, `signRand=16`.
 * Also exposes `.prehash(...)`.
 * @example
 * Generate deterministic SLH-DSA keys, sign one message, and verify the signature.
 * ```ts
 * import { sha256 } from '@noble/hashes/sha2.js';
 * import { slh_dsa_sha2_128f } from '@noble/post-quantum/slh-dsa.js';
 * const seed = new Uint8Array(slh_dsa_sha2_128f.lengths.seed!);
 * const { secretKey, publicKey } = slh_dsa_sha2_128f.keygen(seed);
 * const msg = new TextEncoder().encode('hello noble');
 * const sig = slh_dsa_sha2_128f.sign(msg, secretKey);
 * const isValid = slh_dsa_sha2_128f.verify(sig, msg, publicKey);
 * const recovered = slh_dsa_sha2_128f.getPublicKey(secretKey);
 * const context = new Uint8Array([1, 2, 3]);
 * const prehash = slh_dsa_sha2_128f.prehash(sha256);
 * const preSig = prehash.sign(msg, secretKey, { context });
 * const preValid = prehash.verify(preSig, msg, publicKey, { context });
 * const internalSig = slh_dsa_sha2_128f.internal.sign(msg, secretKey);
 * ```
 */
export const slh_dsa_sha2_128f = /* @__PURE__ */ (() => gen(PARAMS['128f'], SHA256_SIMPLE))();
/**
 * SLH-DSA-SHA2-128s: Table 2 row `n=16, h=63, d=7, h'=9, a=12, k=14, lg w=4, m=30`;
 * lengths `publicKey=32`, `secretKey=64`, `signature=7856`, `seed=48`, `signRand=16`.
 * Also exposes `.prehash(...)`.
 */
export const slh_dsa_sha2_128s = /* @__PURE__ */ (() => gen(PARAMS['128s'], SHA256_SIMPLE))();
/**
 * SLH-DSA-SHA2-192f: Table 2 row `n=24, h=66, d=22, h'=3, a=8, k=33, lg w=4, m=42`;
 * lengths `publicKey=48`, `secretKey=96`, `signature=35664`, `seed=72`, `signRand=24`.
 * Also exposes `.prehash(...)`.
 */
export const slh_dsa_sha2_192f = /* @__PURE__ */ (() => gen(PARAMS['192f'], SHA512_SIMPLE))();
/**
 * SLH-DSA-SHA2-192s: Table 2 row `n=24, h=63, d=7, h'=9, a=14, k=17, lg w=4, m=39`;
 * lengths `publicKey=48`, `secretKey=96`, `signature=16224`, `seed=72`, `signRand=24`.
 * Also exposes `.prehash(...)`.
 */
export const slh_dsa_sha2_192s = /* @__PURE__ */ (() => gen(PARAMS['192s'], SHA512_SIMPLE))();
/**
 * SLH-DSA-SHA2-256f: Table 2 row `n=32, h=68, d=17, h'=4, a=9, k=35, lg w=4, m=49`;
 * lengths `publicKey=64`, `secretKey=128`, `signature=49856`, `seed=96`, `signRand=32`.
 * Also exposes `.prehash(...)`.
 */
export const slh_dsa_sha2_256f = /* @__PURE__ */ (() => gen(PARAMS['256f'], SHA512_SIMPLE))();
/**
 * SLH-DSA-SHA2-256s: Table 2 row `n=32, h=64, d=8, h'=8, a=14, k=22, lg w=4, m=47`;
 * lengths `publicKey=64`, `secretKey=128`, `signature=29792`, `seed=96`, `signRand=32`.
 * Also exposes `.prehash(...)`.
 */
export const slh_dsa_sha2_256s = /* @__PURE__ */ (() => gen(PARAMS['256s'], SHA512_SIMPLE))();
// NOTE: for tests only, don't use. Exposes the internal fast-path hash contexts and helpers so
// test/slh-dsa.test.ts can compare them directly against plain @noble/hashes on boundary inputs.
export const __tests = /* @__PURE__ */ (() => Object.freeze({
    AddressType,
    SHAKE_SIMPLE,
    SHA256_SIMPLE,
    SHA512_SIMPLE,
    FastSHA256,
    FastSHA512,
    bytesToBigIntBE,
    gen,
}))();
