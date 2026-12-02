/**
 * Signing keys held in AWS KMS hardware security modules (FIPS 140-3 Level 3).
 *
 * The private keys are created inside KMS and can never be exported: Moon's server asks KMS to sign
 * and gets a signature back. Every signature is checked against the published public key before it
 * is used, so a misconfigured key or algorithm fails loudly instead of issuing a bad receipt.
 *
 * Environment (all set together; otherwise Moon uses the keys in MOON_SIGNING_KEY / MOON_PQ_KEY):
 *   MOON_KMS_REGION                    e.g. us-west-2
 *   MOON_KMS_ED25519, MOON_KMS_MLDSA   key ARNs (ECC_NIST_EDWARDS25519 and ML_DSA_87 keys, usage SIGN_VERIFY;
 *                                      an ML_DSA_65 key also works and issues v3 receipts)
 *   MOON_KMS_ED25519_PUB, MOON_KMS_MLDSA_PUB   the raw public keys, base64url (printed by scripts/kms-setup.sh)
 *   MOON_AWS_ACCESS_KEY_ID, MOON_AWS_SECRET_ACCESS_KEY   an IAM user allowed kms:Sign on those two keys only
 */
import { createHash, createPublicKey, verify } from 'node:crypto';
import { KMSClient, SignCommand } from '@aws-sdk/client-kms';
import { PUB_LEN, algOfKey, verifyPq, type PqAlg, type KeySigner, type PublicKeyInfo } from './receipt.js';

/** The one KMS call Moon makes. Injected so tests can stand in for KMS. */
export type KmsSign = (req: { KeyId: string; Message: Uint8Array; MessageType: 'RAW'; SigningAlgorithm: 'ED25519_SHA_512' | 'ML_DSA_SHAKE_256' }) => Promise<{ Signature?: Uint8Array }>;

const sha16 = (b: Uint8Array) => createHash('sha256').update(b).digest('hex').slice(0, 16);
const b64u = (b: Uint8Array) => Buffer.from(b).toString('base64url');

export class KmsKey implements KeySigner {
  readonly keyId: string; private readonly pub: Uint8Array; private readonly edPub?: ReturnType<typeof createPublicKey>;
  constructor(private readonly send: KmsSign, readonly keyArn: string, readonly alg: 'Ed25519' | PqAlg, publicRaw: string) {
    this.pub = new Uint8Array(Buffer.from(publicRaw, 'base64url'));
    const want = PUB_LEN[alg];
    if (this.pub.length !== want) throw new Error(`${alg} public key must be ${want.toLocaleString('en-US')} bytes`);
    if (alg === 'Ed25519') this.edPub = createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: publicRaw }, format: 'jwk' });
    this.keyId = sha16(this.pub);
  }
  info(): PublicKeyInfo { return { key_id: this.keyId, alg: this.alg, public_key: b64u(this.pub), status: 'active' }; }
  async sign(bytes: Uint8Array): Promise<string> {
    if (bytes.length > 4096) throw new Error('KMS signs at most 4,096 bytes as RAW');
    const out = await this.send({ KeyId: this.keyArn, Message: bytes, MessageType: 'RAW', SigningAlgorithm: this.alg === 'Ed25519' ? 'ED25519_SHA_512' : 'ML_DSA_SHAKE_256' });
    const sig = out.Signature; if (!sig) throw new Error('KMS returned no signature');
    const ok = this.alg === 'Ed25519' ? verify(null, bytes, this.edPub!, sig) : verifyPq(this.alg, sig, bytes, this.pub);
    if (!ok) throw new Error(`KMS signature for ${this.alg} key ${this.keyId} does not verify against its published public key`);
    return b64u(sig);
  }
}

/** Raw public key from the DER SubjectPublicKeyInfo KMS returns: the key is its last 32, 1,952 or 2,592 bytes. */
export function rawFromSpki(spki: Uint8Array, alg: 'Ed25519' | PqAlg): string {
  const n = PUB_LEN[alg];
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
  const pqAlg = algOfKey(pqPub);
  if (pqAlg !== 'ML-DSA-65' && pqAlg !== 'ML-DSA-87') throw new Error('MOON_KMS_MLDSA_PUB is not an ML-DSA-65 or ML-DSA-87 public key');
  return { ed: new KmsKey(send, edArn, 'Ed25519', edPub), pq: new KmsKey(send, pqArn, pqAlg, pqPub) };
}
