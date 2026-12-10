type MLKEMName = 'ML-KEM-512' | 'ML-KEM-768' | 'ML-KEM-1024';
/** Byte lengths for a WebCrypto wrapper's serialized keys and ciphertexts. */
type KEMLengths = {
    /** Deterministic key-generation seed length. */
    seed: number;
    /**
     * Raw seed private-key length. Note this is the *seed*, not the expanded decapsulation key:
     * for ML-KEM the synchronous `lengths.secretKey` is much larger (1632 / 2400 / 3168 bytes), so
     * these private keys only fit the synchronous `keygen(seed)`, never its `decapsulate(ct, sk)`.
     */
    secretKey: number;
    /** Serialized public-key length. */
    publicKey: number;
    /** Encapsulated ciphertext length. */
    cipherText: number;
};
/** Async KEM interface backed by the current runtime's WebCrypto implementation. */
export type WebCryptoKEM = {
    /** WebCrypto algorithm name passed to `crypto.subtle`. */
    webCryptoName: string;
    /** Byte lengths for this WebCrypto wrapper's serialized keys and ciphertexts. */
    lengths: KEMLengths;
    /**
     * Checks whether the runtime implements the complete WebCrypto surface used by this wrapper.
     * Concurrent calls share one key generation and encapsulation round-trip per wrapper.
     * The wrapper caches both successful and unsuccessful results.
     * @returns Whether key generation, serialization, encapsulation, and decapsulation are supported.
     */
    isSupported(): Promise<boolean>;
    /**
     * Generates a KEM key pair.
     * @param seed - Optional raw seed for deterministic key generation.
     * @returns Raw seed private key and serialized public key.
     */
    keygen(seed?: Uint8Array): Promise<{
        secretKey: Uint8Array<ArrayBuffer>;
        publicKey: Uint8Array<ArrayBuffer>;
    }>;
    /**
     * Derives a serialized public key from a raw seed private key.
     * @param secretKey - Raw seed private key.
     * @returns Serialized public key.
     */
    getPublicKey(secretKey: Uint8Array): Promise<Uint8Array<ArrayBuffer>>;
    /**
     * Encapsulates a new random shared secret to a serialized public key.
     * @param publicKey - Recipient public key.
     * @returns Ciphertext and 32-byte shared secret.
     */
    encapsulate(publicKey: Uint8Array): Promise<{
        cipherText: Uint8Array<ArrayBuffer>;
        sharedSecret: Uint8Array<ArrayBuffer>;
    }>;
    /**
     * Decapsulates a ciphertext with a raw seed private key.
     * @param cipherText - Encapsulated ciphertext bytes.
     * @param secretKey - Private key in WebCrypto `raw-seed` format.
     * @returns Decapsulated 32-byte shared secret.
     */
    decapsulate(cipherText: Uint8Array, secretKey: Uint8Array): Promise<Uint8Array<ArrayBuffer>>;
};
/** Async ML-KEM interface backed by the current runtime's WebCrypto implementation. */
export type WebCryptoMLKEM = WebCryptoKEM & {
    webCryptoName: MLKEMName;
};
/** WebCrypto ML-KEM-512 wrapper. */
export declare const ml_kem512: WebCryptoMLKEM;
/** WebCrypto ML-KEM-768 wrapper. */
export declare const ml_kem768: WebCryptoMLKEM;
/** WebCrypto ML-KEM-1024 wrapper. */
export declare const ml_kem1024: WebCryptoMLKEM;
/** WebCrypto ML-KEM-768 + X25519 (X-Wing) wrapper. */
export declare const ml_kem768_x25519: WebCryptoKEM;
export {};
