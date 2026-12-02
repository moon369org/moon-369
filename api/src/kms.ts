/**
 * Signing keys held in AWS KMS hardware security modules (FIPS 140-3 Level 3).
 *
 * The private keys are created inside KMS and can never be exported: Moon's server asks KMS to sign
 * and gets a signature back. Every signature is checked against the published public key before it
 * is used, so a misconfigured key or algorithm fails loudly instead of issuing a bad receipt.
 *
 * Environment (all set together; otherwise Moon uses the keys in MOON_SIGNING_KEY / MOON_PQ_KEY):
 *   MOON_KMS_REGION                    e.g. us-west-2
 *   MOON_KMS_ED25519, MOON_KMS_MLDSA   key ARNs (ECC_NIST_EDWARDS25519 and ML_DSA_65 keys, usage SIGN_VERIFY)
 *   MOON_KMS_ED25519_PUB, MOON_KMS_MLDSA_PUB   the raw public keys, base64url (printed by scripts/kms-setup.mjs)
 *   MOON_AWS_ACCESS_KEY_ID, MOON_AWS_SECRET_ACCESS_KEY   an IAM user allowed kms:Sign on those two keys only
 */
import { createHash, createPublicKey, verify } from 'node:crypto';
import { ml_dsa65 } from '@noble/post-quantum/ml-dsa.js';
import { KMSClient, SignCommand } from '@aws-sdk/client-kms';
import { PQ_ALG, type KeySigner, type PublicKeyInfo } from './receipt.js';

/** The one KMS call Moon makes. Injected so tests can stand in for KMS. */
export type KmsSign = (req: { KeyId: string; Message: Uint8Array; MessageType: 'RAW'; SigningAlgorithm: 'ED25519_SHA_512' | 'ML_DSA_SHAKE_256' }) => Promise<{ Signature?: Uint8Array }>;

const sha16 = (b: Uint8Array) => createHash('sha256').update(b).digest('hex').slice(0, 16);
const b64u = (b: Uint8Array) => Buffer.from(b).toString('base64url');

export class KmsKey implements KeySigner {
  readonly keyId: string; private readonly pub: Uint8Array; private readonly edPub?: ReturnType<typeof createPublicKey>;
  constructor(private readonly send: KmsSign, readonly keyArn: string, readonly alg: 'Ed25519' | typeof PQ_ALG, publicRaw: string) {
    this.pub = new Uint8Array(Buffer.from(publicRaw, 'base64url'));
    if (alg === 'Ed25519' && this.pub.length !== 32) throw new Error('Ed25519 public key must be 32 bytes');
    if (alg === PQ_ALG && this.pub.length !== 1952) throw new Error('ML-DSA-65 public key must be 1,952 bytes');
    if (alg === 'Ed25519') this.edPub = createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: publicRaw }, format: 'jwk' });
    this.keyId = sha16(this.pub);
  }
  info(): PublicKeyInfo { return { key_id: this.keyId, alg: this.alg, public_key: b64u(this.pub), status: 'active' }; }
  async sign(bytes: Uint8Array): Promise<string> {
    if (bytes.length > 4096) throw new Error('KMS signs at most 4,096 bytes as RAW');
    const out = await this.send({ KeyId: this.keyArn, Message: bytes, MessageType: 'RAW', SigningAlgorithm: this.alg === 'Ed25519' ? 'ED25519_SHA_512' : 'ML_DSA_SHAKE_256' });
    const sig = out.Signature; if (!sig) throw new Error('KMS returned no signature');
    const ok = this.alg === 'Ed25519' ? verify(null, bytes, this.edPub!, sig) : ml_dsa65.verify(sig, bytes, this.pub);
    if (!ok) throw new Error(`KMS signature for ${this.alg} key ${this.keyId} does not verify against its published public key`);
    return b64u(sig);
  }
}

/** Raw public key from the DER SubjectPublicKeyInfo KMS returns: the key is the last 32 (Ed25519) or 1,952 (ML-DSA-65) bytes. */
export function rawFromSpki(spki: Uint8Array, alg: 'Ed25519' | typeof PQ_ALG): string {
  const n = alg === 'Ed25519' ? 32 : 1952;
  if (spki.length < n) throw new Error('public key too short for ' + alg);
  return b64u(spki.slice(spki.length - n));
}

/** Both KMS keys from the environment, or null when KMS is not configured. */
export function kmsFromEnv(env: Record<string, string | undefined>): { ed: KmsKey; pq: KmsKey } | null {
  const { MOON_KMS_REGION: region, MOON_KMS_ED25519: edArn, MOON_KMS_MLDSA: pqArn, MOON_KMS_ED25519_PUB: edPub, MOON_KMS_MLDSA_PUB: pqPub } = env;
  if (!region || !edArn || !pqArn || !edPub || !pqPub) return null;
  const client = new KMSClient({
    region, maxAttempts: 3,
    ...(env.MOON_AWS_ACCESS_KEY_ID && env.MOON_AWS_SECRET_ACCESS_KEY ? { credentials: { accessKeyId: env.MOON_AWS_ACCESS_KEY_ID, secretAccessKey: env.MOON_AWS_SECRET_ACCESS_KEY } } : {}),
  });
  const send: KmsSign = (req) => client.send(new SignCommand(req));
  return { ed: new KmsKey(send, edArn, 'Ed25519', edPub), pq: new KmsKey(send, pqArn, PQ_ALG, pqPub) };
}
