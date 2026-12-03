/**
 * Have Moon's current keys vouch for new ones, before the current keys are retired.
 * Run where the current private keys are (never commit them):
 *   MOON_SIGNING_KEY=... MOON_PQ_KEY=... MOON_KMS_ED25519_PUB=... MOON_KMS_MLDSA_PUB=... npx tsx scripts/endorse.ts
 * Paste the printed JSON into src/endorsements.ts. It holds public keys and signatures only.
 */
import { Signer, PqSigner, loadPrivateKey, algOfKey } from '../src/receipt.js';
import { endorseKeys } from '../src/signed-response.js';
import { createHash } from 'node:crypto';

const e = process.env;
if (!e.MOON_SIGNING_KEY || !e.MOON_PQ_KEY || !e.MOON_KMS_ED25519_PUB || !e.MOON_KMS_MLDSA_PUB) {
  console.error('Set MOON_SIGNING_KEY, MOON_PQ_KEY (the keys being retired) and MOON_KMS_ED25519_PUB, MOON_KMS_MLDSA_PUB (the new public keys).');
  process.exit(1);
}
const old = new Signer(loadPrivateKey(e.MOON_SIGNING_KEY), PqSigner.fromEnv(e.MOON_PQ_KEY));
const keys = [e.MOON_KMS_ED25519_PUB, e.MOON_KMS_MLDSA_PUB].map((public_key) => {
  const alg = algOfKey(public_key);
  if (!alg) throw new Error('not a Moon public key: ' + public_key.slice(0, 12) + '…');
  const key_id = createHash('sha256').update(Buffer.from(public_key, 'base64url')).digest('hex').slice(0, 16);
  return { key_id, alg, public_key };
});
const out = await endorseKeys(old, keys, BigInt(Date.now()) * 1_000_000n);
console.log(JSON.stringify(out, null, 2));
