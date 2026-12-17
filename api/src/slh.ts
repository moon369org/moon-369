/**
 * Moon's hash-based key: SLH-DSA-SHA2-256s (FIPS 205). Its security rests only on SHA-256, not on
 * elliptic curves or lattices, so it outlasts breaks in either. Signing is slow (seconds) and
 * signatures are about 30 KB, so Moon signs with it once per tide, not per receipt: every receipt
 * reaches it through its tide (see v6 receipts).
 *
 * Environment: MOON_SLH_KEY, a 96-byte seed, base64. AWS KMS does not offer SLH-DSA, so this key
 * lives in the API's environment.
 */
import { slh_dsa_sha2_256s } from '@noble/post-quantum/slh-dsa.js';
import { createHash } from 'node:crypto';

export const SLH_ALG = 'SLH-DSA-SHA2-256s';
export type SlhAlg = typeof SLH_ALG;
export const SLH_PUB_BYTES = 64;

export interface SlhSig { alg: SlhAlg; key_id: string; signature: string }

export class SlhSigner {
  private k: { secret: Uint8Array; publicKey: string; keyId: string } | null = null;
  constructor(private readonly seed: Uint8Array) {
    if (seed.length !== 96) throw new Error('MOON_SLH_KEY must be a 96-byte seed');
  }
  /** The key pair is derived on first use (about a quarter second), not at cold start. */
  private get key() {
    if (!this.k) {
      const k = slh_dsa_sha2_256s.keygen(this.seed);
      this.k = { secret: k.secretKey, publicKey: Buffer.from(k.publicKey).toString('base64url'), keyId: createHash('sha256').update(k.publicKey).digest('hex').slice(0, 16) };
    }
    return this.k;
  }
  get keyId() { return this.key.keyId; }
  get publicKey() { return this.key.publicKey; }
  static fromEnv(b64: string): SlhSigner { return new SlhSigner(new Uint8Array(Buffer.from(b64.trim(), 'base64'))); }
  info() { return { key_id: this.keyId, alg: SLH_ALG, public_key: this.publicKey, status: 'active' as const }; }
  sign(bytes: Uint8Array): SlhSig {
    return { alg: SLH_ALG, key_id: this.keyId, signature: Buffer.from(slh_dsa_sha2_256s.sign(bytes, this.key.secret)).toString('base64url') };
  }
}

/** Check an SLH-DSA-SHA2-256s signature. Fast (milliseconds). */
export function verifySlh(publicKeyB64u: string, signatureB64u: string, bytes: Uint8Array): boolean {
  try {
    const pub = new Uint8Array(Buffer.from(publicKeyB64u, 'base64url'));
    if (pub.length !== SLH_PUB_BYTES) return false;
    return slh_dsa_sha2_256s.verify(new Uint8Array(Buffer.from(signatureB64u, 'base64url')), bytes, pub);
  } catch { return false; }
}
