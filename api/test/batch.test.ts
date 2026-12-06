import { describe, it, expect } from 'vitest';
import { generateKeyPairSync, randomBytes, createHash } from 'node:crypto';
import { handle, type Env } from '../src/index.js';
import { Signer, batchCommitment, batchReceipt, verifyReceipt, RECEIPT_V4, RECEIPT_V5, type Receipt, type BatchReceipt } from '../src/receipt.js';
import { envKeyStore, hashKey } from '../src/keys.js';
import { leafHash, merkleRoot, inclusionProof, fromHex } from '../src/merkle.js';
import { ml_dsa87 } from '@noble/post-quantum/ml-dsa.js';

const KEY = 'moon_testkey_batch';
const k87 = ml_dsa87.keygen(new Uint8Array(randomBytes(32)));
const pqId = createHash('sha256').update(k87.publicKey).digest('hex').slice(0, 16), pqPub = Buffer.from(k87.publicKey).toString('base64url');
const pq87 = { keyId: pqId, info: () => ({ key_id: pqId, alg: 'ML-DSA-87' as const, public_key: pqPub, status: 'active' as const }), sign: async (b: Uint8Array) => Buffer.from(ml_dsa87.sign(b, k87.secretKey)).toString('base64url') };
const signer = new Signer(generateKeyPairSync('ed25519').privateKey, pq87);
const env = (): Env => ({ SIGNER: signer, API_KEYS: envKeyStore(JSON.stringify({ [hashKey(KEY)]: { owner: 'Batch Co', plan: 'pro' } })) });
const post = (e: Env, path: string, body: unknown, key?: string) => handle(new Request('http://x' + path, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(key ? { Authorization: 'Bearer ' + key } : {}) }, body: JSON.stringify(body) }), e);
const keys = () => { const a = signer.info(), b = signer.pq!.info(); return { [a.key_id]: a.public_key, [b.key_id]: b.public_key }; };

const files = Array.from({ length: 13 }, (_, i) => createHash('sha256').update('file ' + i).digest('hex'));
const leaves = files.map((f) => leafHash(fromHex(f)));
const root = merkleRoot(leaves);

describe('v5 batch receipts', () => {
  it('signs one root for many files, and every file gets a receipt that checks out', async () => {
    const e = env();
    expect((await post(e, '/v1/sign/root', { root, size: files.length })).status).toBe(403);
    const r = await post(e, '/v1/sign/root', { root, size: files.length }, KEY);
    expect(r.status).toBe(200);
    const out = await r.json() as { batch: { commitment: string }; receipt: Receipt };
    expect(out.receipt.receipt).toBe(RECEIPT_V4);
    expect(out.receipt.sha256).toBe(batchCommitment(root, files.length));
    expect(out.batch.commitment).toBe(out.receipt.sha256);
    for (const [i, f] of files.entries()) {
      const v5 = batchReceipt(out.receipt, f, { root, size: files.length, index: i, proof: inclusionProof(i, leaves) });
      expect(v5.receipt).toBe(RECEIPT_V5);
      expect(verifyReceipt(v5, keys())).toMatchObject({ valid: true, post_quantum: true, batch: { root, size: 13, index: i } });
    }
    const v5 = batchReceipt(out.receipt, files[4], { root, size: files.length, index: 4, proof: inclusionProof(4, leaves) });
    const chk = await (await post(e, '/v1/verify', { receipt: v5, sha256: files[4] })).json() as Record<string, unknown>;
    expect(chk).toMatchObject({ valid: true, post_quantum: true, signatures: ['Ed25519', 'ML-DSA-87'], batch: { index: 4, size: 13 } });
    expect(await (await post(e, '/v1/verify', { receipt: v5, sha256: files[5] })).json()).toMatchObject({ valid: false, reason: 'content_mismatch' });
  });

  it('rejects a file that is not in the batch, a wrong size and a swapped moment', async () => {
    const e = env();
    const out = await (await post(e, '/v1/sign/root', { root, size: files.length }, KEY)).json() as { receipt: Receipt };
    const good = batchReceipt(out.receipt, files[2], { root, size: files.length, index: 2, proof: inclusionProof(2, leaves) });
    const bad = (x: BatchReceipt) => verifyReceipt(x, keys());
    expect(bad({ ...good, sha256: 'ab'.repeat(32) })).toMatchObject({ valid: false, reason: 'not_in_batch' });
    expect(bad({ ...good, batch: { ...good.batch, index: 3 } })).toMatchObject({ valid: false, reason: 'not_in_batch' });
    expect(bad({ ...good, batch: { ...good.batch, proof: good.batch.proof.slice(1) } })).toMatchObject({ valid: false });
    expect(bad({ ...good, unix_ns: '1' })).toMatchObject({ valid: false, reason: 'moonmark_mismatch' });
    // A one-file batch: no proof, the root is the file's leaf.
    const solo = leafHash(fromHex(files[0]));
    const one = await (await post(e, '/v1/sign/root', { root: solo, size: 1 }, KEY)).json() as { receipt: Receipt };
    expect(bad(batchReceipt(one.receipt, files[0], { root: solo, size: 1, index: 0, proof: [] }))).toMatchObject({ valid: true });
    // The size is part of what Moon signed.
    const other = await (await post(e, '/v1/sign/root', { root, size: 14 }, KEY)).json() as { receipt: Receipt };
    expect(bad(batchReceipt(other.receipt, files[2], good.batch))).toMatchObject({ valid: false, reason: 'not_in_batch' });
    expect((await post(e, '/v1/sign/root', { root, size: 0 }, KEY)).status).toBe(400);
  });
});
