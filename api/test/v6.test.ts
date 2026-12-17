import { describe, it, expect } from 'vitest';
import { generateKeyPairSync, randomBytes, createHash } from 'node:crypto';
import { Signer, PqSigner, batchCommitment, batchReceipt, type Receipt } from '../src/receipt';
import { memoryStore, record, sealDue, slhBackfill, luneEndNs, luneStartNs, luneOf } from '../src/tideline';
import { leafHash, merkleRoot, inclusionProof, fromHex } from '../src/merkle';
import { formatMoonmark, toMoon } from '../src/moon';
import { SlhSigner, SLH_ALG } from '../src/slh';
import { verifyV6, RECEIPT_V6, type ReceiptV6 } from '../src/v6';
import { handle, type Env } from '../src/index';

const pq = new PqSigner(new Uint8Array(randomBytes(32)));
const signer = new Signer(generateKeyPairSync('ed25519').privateKey, pq);
const slh = new SlhSigner(new Uint8Array(randomBytes(96)));
const keys = () => ({ [signer.keyId]: signer.info().public_key, [pq.keyId]: pq.info().public_key, [slh.keyId]: slh.publicKey });
const signAt = (ns: bigint, sha: string) => signer.sign(sha, formatMoonmark(toMoon(ns)), ns, null);
const post = (env: Env, path: string, body: unknown) => handle(new Request('https://api.moon369.org' + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }), env);

describe('v6: receipts upgraded to Moon\'s hash-based signature', () => {
  it('upgrades a receipt once its tide is sealed and hash-signed, and the upgrade checks out', async () => {
    const store = memoryStore();
    const l0 = luneOf(1_794_682_325_123_456_789n);
    const rs: Receipt[] = [];
    for (let i = 0; i < 5; i++) { const r = await signAt(luneStartNs(l0) + BigInt(i) * 1_000_000_000n, createHash('sha256').update('f' + i).digest('hex')); rs.push(r); await record(store, r); }
    // A v5 batch receipt in the same lune: its batch receipt is what the Tideline holds.
    const files = ['a', 'b', 'c'].map((x) => createHash('sha256').update(x).digest('hex')), leaves = files.map((f) => leafHash(fromHex(f))), root = merkleRoot(leaves);
    const sealedBatch = await signAt(luneStartNs(l0) + 9_000_000_000n, batchCommitment(root, 3)); await record(store, sealedBatch);
    const v5 = batchReceipt(sealedBatch, files[1], { root, size: 3, index: 1, proof: inclusionProof(1, leaves) });

    const env: Env = { SIGNER: signer, TIDES: store, SLH: slh };
    // Before the lune ends: pending.
    let res = await post(env, '/v1/upgrade', { receipt: rs[2] });
    expect(res.status).toBe(202);
    const [tide] = await sealDue(store, signer, luneEndNs(l0) + 1n, undefined, 40, undefined, slh);
    expect((await store.getSlh(l0))?.alg).toBe(SLH_ALG);

    res = await post(env, '/v1/upgrade', { receipt: rs[2] });
    expect(res.status).toBe(200);
    const v6 = ((await res.json()) as { receipt: ReceiptV6 }).receipt;
    expect(v6.receipt).toBe(RECEIPT_V6);
    expect(v6.tide.hash).toBe(tide.hash);
    expect(verifyV6(v6, keys())).toMatchObject({ valid: true, hash_based: true, post_quantum: true });
    const chk = await (await post(env, '/v1/verify', { receipt: v6, sha256: rs[2].sha256 })).json() as Record<string, unknown>;
    expect(chk).toMatchObject({ valid: true, hash_based: true, signatures: ['Ed25519', 'ML-DSA-65', SLH_ALG] });

    const b6 = ((await (await post(env, '/v1/upgrade', { receipt: v5 })).json()) as { receipt: ReceiptV6 }).receipt;
    expect(verifyV6(b6, keys())).toMatchObject({ valid: true, hash_based: true, batch: { index: 1, size: 3 } });

    // Tampering anywhere on the hash path fails.
    const bad = (f: (x: ReceiptV6) => void) => { const x = JSON.parse(JSON.stringify(v6)) as ReceiptV6; f(x); return verifyV6(x, keys()); };
    expect(bad((x) => { x.tideline.index = 3; })).toMatchObject({ valid: false, reason: 'not_in_tide' });
    expect(bad((x) => { x.tide.root = 'ab'.repeat(32); })).toMatchObject({ valid: false, reason: 'not_in_tide' });
    expect(bad((x) => { x.tide.sealed_unix_ns = (BigInt(x.tide.sealed_unix_ns) + 1n).toString(); })).toMatchObject({ valid: false, reason: 'not_in_tide' });
    expect(bad((x) => { const s = x.tide.slh.signature; x.tide.slh.signature = s.slice(0, 40) + (s[40] === 'A' ? 'B' : 'A') + s.slice(41); })).toMatchObject({ valid: false, reason: 'bad_slh_signature' });
    expect(bad((x) => { x.sha256 = 'cd'.repeat(32); })).toMatchObject({ valid: false, reason: 'moonmark_mismatch' });
    // A receipt from another lune can't borrow this tide.
    const other = await signAt(luneStartNs(l0 + 1) + 5n, rs[2].sha256);
    expect(bad((x) => { x.base = other; x.unix_ns = other.unix_ns; x.moonmark = other.moonmark; })).toMatchObject({ valid: false });
    // Without Moon's hash-based key in the key set, nothing passes.
    const k = keys(); delete k[slh.keyId];
    expect(verifyV6(v6, k)).toMatchObject({ valid: false, reason: 'unknown_key' });
  }, 60_000);

  it('signs tides sealed before the key existed, and publishes the key vouched for by Moon\'s keys', async () => {
    const store = memoryStore();
    const l0 = luneOf(1_794_682_325_123_456_789n);
    await record(store, await signAt(luneStartNs(l0) + 5n, 'ab'.repeat(32)));
    await sealDue(store, signer, luneEndNs(l0) + 1n);            // sealed with no hash-based key
    expect(await store.getSlh(l0)).toBeNull();
    expect(await slhBackfill(store, slh, 2)).toHaveLength(1);
    expect(await slhBackfill(store, slh, 2)).toHaveLength(0);
    const env: Env = { SIGNER: signer, TIDES: store, SLH: slh };
    const one = await (await handle(new Request('https://api.moon369.org/v1/tideline/' + (await store.getTide(l0))!.lune), env)).json() as Record<string, any>;
    expect(one.slh.alg).toBe(SLH_ALG);
    const list = await (await handle(new Request('https://api.moon369.org/v1/tideline'), env)).json() as Record<string, any>;
    expect(list.tides[0].hash_signed).toBe(true);
    expect(list.tides[0].slh).toBeUndefined();
    const k = await (await handle(new Request('https://api.moon369.org/v1/keys'), env)).json() as Record<string, any>;
    expect(k.keys.find((x: any) => x.alg === SLH_ALG)).toMatchObject({ key_id: slh.keyId, public_key: slh.publicKey, use: 'tides' });
    expect(k.endorsements.at(-1).keys[0]).toMatchObject({ alg: SLH_ALG, key_id: slh.keyId });
    expect(k.receipts_accepted).toContain(RECEIPT_V6);
  }, 60_000);
});
