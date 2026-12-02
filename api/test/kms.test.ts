import { describe, it, expect } from 'vitest';
import { generateKeyPairSync, sign as edSign, createPublicKey } from 'node:crypto';
import { ml_dsa65, ml_dsa87 } from '@noble/post-quantum/ml-dsa.js';
import { KmsKey, rawFromSpki, kmsFromEnv, type KmsSign } from '../src/kms';
import { Signer, verifyReceipt, signedBytes, PQ_ALG, PQ_ALG_87 } from '../src/receipt';

// A stand-in for AWS KMS: holds the private keys and signs the way KMS does (raw message, pure algorithms).
function fakeKms(level: 65 | 87 = 87) {
  const ed = generateKeyPairSync('ed25519');
  const ml = level === 87 ? ml_dsa87 : ml_dsa65;
  const pq = ml.keygen(new Uint8Array(32).fill(7));
  const calls: string[] = [];
  const send: KmsSign = async (req) => {
    calls.push(req.SigningAlgorithm);
    if (req.KeyId === 'arn:ed') return { Signature: new Uint8Array(edSign(null, req.Message, ed.privateKey)) };
    if (req.KeyId === 'arn:pq') return { Signature: ml.sign(req.Message, pq.secretKey) };
    throw new Error('no such key');
  };
  const edSpki = new Uint8Array(createPublicKey(ed.privateKey).export({ format: 'der', type: 'spki' }));
  return { send, calls, edPub: rawFromSpki(edSpki, 'Ed25519'), pqPub: Buffer.from(pq.publicKey).toString('base64url') };
}

describe('signing keys in AWS KMS', () => {
  it('issues v4 receipts (ML-DSA-87, CNSA 2.0) that verify offline with the published keys', async () => {
    const k = fakeKms();
    const signer = new Signer(new KmsKey(k.send, 'arn:ed', 'Ed25519', k.edPub), new KmsKey(k.send, 'arn:pq', PQ_ALG_87, k.pqPub));
    const r = await signer.sign('ab'.repeat(32), '1928.05.14 15:00:41.000000000', 1795999212000000000n, null);
    expect(r.receipt).toBe('moonmark-receipt/4');
    expect(r.pq?.alg).toBe('ML-DSA-87');
    expect(Buffer.from(r.pq!.signature!, 'base64url').length).toBe(4627);
    expect(signedBytes(r).toString().split('\n').pop()).toBe('ml-dsa-87:' + r.pq!.key_id);
    expect(k.calls.sort()).toEqual(['ED25519_SHA_512', 'ML_DSA_SHAKE_256']);
    const keys = { [signer.info().key_id]: signer.info().public_key, [signer.pq!.info().key_id]: signer.pq!.info().public_key };
    const v = verifyReceipt(r, keys); expect(v.valid).toBe(true); expect(v.post_quantum).toBe(true);
    const tides = await signer.signBytes(new TextEncoder().encode('tideline/1'));
    expect(tides.pq?.alg).toBe('ML-DSA-87');
    // A v4 receipt relabelled as v3 (or its key swapped for an ML-DSA-65 one) fails.
    expect(verifyReceipt({ ...r, receipt: 'moonmark-receipt/3', pq: { ...r.pq, alg: 'ML-DSA-65' } }, keys).valid).toBe(false);
    expect(verifyReceipt({ ...r, pq: { ...r.pq, alg: 'ML-DSA-65' } }, keys).valid).toBe(false);
  });

  it('still issues v3 receipts from an ML-DSA-65 key', async () => {
    const k = fakeKms(65);
    const signer = new Signer(new KmsKey(k.send, 'arn:ed', 'Ed25519', k.edPub), new KmsKey(k.send, 'arn:pq', PQ_ALG, k.pqPub));
    const r = await signer.sign('cd'.repeat(32), '1928.05.14 15:00:41.000000000', 1795999212000000000n, null);
    expect(r.receipt).toBe('moonmark-receipt/3');
    const keys = { [signer.info().key_id]: signer.info().public_key, [signer.pq!.info().key_id]: signer.pq!.info().public_key };
    expect(verifyReceipt(r, keys)).toMatchObject({ valid: true, post_quantum: true });
  });

  it('refuses a signature that does not match the published key', async () => {
    const k = fakeKms(), other = fakeKms();
    const wrong = new KmsKey(k.send, 'arn:ed', 'Ed25519', other.edPub);
    await expect(wrong.sign(new Uint8Array([1, 2, 3]))).rejects.toThrow(/does not verify/);
    const wrongPq = new KmsKey(k.send, 'arn:pq', PQ_ALG_87, Buffer.from(ml_dsa87.keygen(new Uint8Array(32).fill(9)).publicKey).toString('base64url'));
    await expect(wrongPq.sign(new Uint8Array([1, 2, 3]))).rejects.toThrow(/does not verify/);
  });

  it('checks key sizes and the 4 KB RAW limit', async () => {
    const k = fakeKms();
    expect(() => new KmsKey(k.send, 'arn:ed', 'Ed25519', k.pqPub)).toThrow(/32 bytes/);
    expect(() => new KmsKey(k.send, 'arn:pq', PQ_ALG_87, k.edPub)).toThrow(/2,592 bytes/);
    expect(() => new KmsKey(k.send, 'arn:pq', PQ_ALG, k.pqPub)).toThrow(/1,952 bytes/);
    await expect(new KmsKey(k.send, 'arn:ed', 'Ed25519', k.edPub).sign(new Uint8Array(5000))).rejects.toThrow(/4,096/);
  });

  it('is off unless every setting is present', () => {
    expect(kmsFromEnv({})).toBeNull();
    expect(kmsFromEnv({ MOON_KMS_REGION: 'us-west-2', MOON_KMS_ED25519: 'arn:ed' })).toBeNull();
    const k = fakeKms();
    const both = kmsFromEnv({ MOON_KMS_REGION: 'us-west-2', MOON_KMS_ED25519: 'arn:ed', MOON_KMS_MLDSA: 'arn:pq', MOON_KMS_ED25519_PUB: k.edPub, MOON_KMS_MLDSA_PUB: k.pqPub });
    expect(both?.ed.keyId).toMatch(/^[0-9a-f]{16}$/);
    expect(both?.pq.alg).toBe('ML-DSA-87');
    expect(() => kmsFromEnv({ MOON_KMS_REGION: 'us-west-2', MOON_KMS_ED25519: 'arn:ed', MOON_KMS_MLDSA: 'arn:pq', MOON_KMS_ED25519_PUB: k.edPub, MOON_KMS_MLDSA_PUB: k.edPub })).toThrow(/ML-DSA/);
  });
});
