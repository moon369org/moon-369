import { describe, it, expect } from 'vitest';
import { generateKeyPairSync, randomBytes, createHash } from 'node:crypto';
import { ml_dsa87 } from '@noble/post-quantum/ml-dsa.js';
import { Signer } from '../../../api/src/receipt.js';
import { envKeyStore, hashKey } from '../../../api/src/keys.js';
import { merkleRoot as apiRoot, inclusionProof as apiProof, leafHash, fromHex } from '../../../api/src/merkle.js';
import { handle } from '../../../api/src/index.js';
import { createSealer, sealMany, buildTree, fileLeaf, verify, merkleRoot, verifyInclusion, RECEIPT_V5 } from '../src/index.js';
import { bytesOf } from '../src/merkle.js';

const k = ml_dsa87.keygen(new Uint8Array(randomBytes(32))), pub = Buffer.from(k.publicKey).toString('base64url');
const pqId = createHash('sha256').update(k.publicKey).digest('hex').slice(0, 16);
const S = new Signer(generateKeyPairSync('ed25519').privateKey, { keyId: pqId, info: () => ({ key_id: pqId, alg: 'ML-DSA-87' as const, public_key: pub, status: 'active' as const }), sign: (b: Uint8Array) => Buffer.from(ml_dsa87.sign(b, k.secretKey)).toString('base64url') });
const keys = { [S.keyId]: S.info().public_key, [pqId]: pub };
const KEY = 'moon_testkey_sealer';
const env = { SIGNER: S, API_KEYS: envKeyStore(JSON.stringify({ [hashKey(KEY)]: { owner: 'Sealer Co', plan: 'pro' } })) };
let calls = 0;
const fakeFetch = (async (url: string, init: RequestInit) => { calls++; return handle(new Request(url, init as RequestInit), env as any); }) as unknown as typeof fetch;
const shaOf = (s: string) => createHash('sha256').update(s).digest('hex');

describe('batch trees', () => {
  it('builds exactly the RFC 9162 tree, with proofs that match the API for every size', () => {
    for (let n = 1; n <= 40; n++) {
      const files = Array.from({ length: n }, (_, i) => shaOf(n + ':' + i));
      const leaves = files.map(fileLeaf);
      expect(leaves[0]).toBe(leafHash(fromHex(files[0])));
      const t = buildTree(leaves.map(bytesOf));
      expect(t.root).toBe(apiRoot(leaves));
      expect(t.root).toBe(merkleRoot(leaves));
      for (let i = 0; i < n; i++) {
        expect(t.proof(i)).toEqual(apiProof(i, leaves));
        expect(verifyInclusion(leaves[i], i, n, t.proof(i), t.root)).toBe(true);
      }
    }
  });
});

describe('sealing in batches', () => {
  it('seals many files with one request, each with its own v5 receipt that checks out offline', async () => {
    calls = 0;
    const files = Array.from({ length: 1000 }, (_, i) => shaOf('doc ' + i));
    const out = await sealMany(files, { key: KEY, api: 'https://api.example.org', fetch: fakeFetch });
    expect(calls).toBe(1);
    expect(out).toHaveLength(1000);
    expect(new Set(out.map((r) => r.sealed.signature)).size).toBe(1);
    for (const i of [0, 1, 499, 998, 999]) {
      expect(out[i].receipt).toBe(RECEIPT_V5);
      expect(await verify(out[i], { keys, sha256: files[i] })).toMatchObject({ valid: true, post_quantum: true, batch: { index: i, size: 1000 } });
    }
    expect(await verify(out[3], { keys, sha256: files[4] })).toMatchObject({ valid: false, reason: 'content_mismatch' });
    expect(await verify({ ...out[3], sha256: files[4] }, { keys })).toMatchObject({ valid: false, reason: 'not_in_batch' });
    expect(await verify({ ...out[3], batch: { ...out[3].batch, size: 999 } }, { keys })).toMatchObject({ valid: false, reason: 'not_in_batch' });
    // The whole receipt survives a trip through JSON.
    expect(await verify(JSON.parse(JSON.stringify(out[7])), { keys, content: 'doc 7' })).toMatchObject({ valid: true });
  });

  it('batches automatically: one call per file, one request per batch', async () => {
    calls = 0;
    const sealer = createSealer({ key: KEY, api: 'https://api.example.org', fetch: fakeFetch, maxItems: 10, maxWaitMs: 50 });
    const ps = Array.from({ length: 25 }, (_, i) => sealer.sealContent('note ' + i));
    const rs = await Promise.all(ps);
    expect(calls).toBe(3);   // 10 + 10 right away, the last 5 after 50 ms
    expect(rs.map((r) => r.batch.size)).toEqual([...Array(20).fill(10), ...Array(5).fill(5)]);
    for (const [i, r] of rs.entries()) expect(await verify(r, { keys, content: 'note ' + i })).toMatchObject({ valid: true });
    await sealer.close();
    await expect(sealer.seal(shaOf('late'))).rejects.toThrow('closed');
  });

  it('fails every waiting file when Moon refuses the batch', async () => {
    const sealer = createSealer({ key: 'moon_not_a_key', api: 'https://api.example.org', fetch: fakeFetch, maxWaitMs: 0 });
    await expect(sealer.seal(shaOf('x'))).rejects.toThrow();
  });
});
