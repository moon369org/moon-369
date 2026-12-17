import { describe, it, expect } from 'vitest';
import { generateKeyPairSync, randomBytes, createHash } from 'node:crypto';
import { Signer, PqSigner } from '../../../api/src/receipt.js';
import { memoryStore, record, sealDue, luneOf, luneStartNs, luneEndNs } from '../../../api/src/tideline.js';
import { SlhSigner } from '../../../api/src/slh.js';
import { formatMoonmark, toMoon } from '../../../api/src/moon.js';
import { handle } from '../../../api/src/index.js';
import { upgrade, verify, RECEIPT_V6, SLH_ALG } from '../src/index.js';

const pq = new PqSigner(new Uint8Array(randomBytes(32)));
const signer = new Signer(generateKeyPairSync('ed25519').privateKey, pq);
const slh = new SlhSigner(new Uint8Array(randomBytes(96)));
const keys = { [signer.keyId]: signer.info().public_key, [pq.keyId]: pq.info().public_key, [slh.keyId]: slh.publicKey };

describe('v6 in the SDK', () => {
  it('upgrades a receipt and checks the hash-only path offline', async () => {
    const store = memoryStore(), env = { SIGNER: signer, TIDES: store, SLH: slh };
    const fakeFetch = (async (url: string, init: RequestInit) => handle(new Request(url, init), env as any)) as unknown as typeof fetch;
    const l = luneOf(1_794_682_325_123_456_789n), ns = luneStartNs(l) + 77n;
    const sha = createHash('sha256').update('contract.pdf').digest('hex');
    const r = await signer.sign(sha, formatMoonmark(toMoon(ns)), ns, null);
    await record(store, r);
    await record(store, await signer.sign('ab'.repeat(32), formatMoonmark(toMoon(ns + 1n)), ns + 1n, null));
    expect((await upgrade(r, { api: 'https://api.example.org', fetch: fakeFetch })).status).toBe('pending');
    await sealDue(store, signer, luneEndNs(l) + 1n, undefined, 40, undefined, slh);
    const up = await upgrade(r, { api: 'https://api.example.org', fetch: fakeFetch });
    expect(up.status).toBe('upgraded');
    const v6 = (up as { receipt: any }).receipt;
    expect(v6.receipt).toBe(RECEIPT_V6);
    expect(await verify(v6, { keys, content: 'contract.pdf' })).toMatchObject({ valid: true, hash_based: true, post_quantum: true });
    expect(await verify(v6, { keys, content: 'other.pdf' })).toMatchObject({ valid: false, reason: 'content_mismatch' });
    const t = JSON.parse(JSON.stringify(v6)); t.tide.slh.signature = t.tide.slh.signature.replace(/^./, (c: string) => (c === 'A' ? 'B' : 'A'));
    expect(await verify(t, { keys })).toMatchObject({ valid: false, reason: 'bad_slh_signature' });
    const u = JSON.parse(JSON.stringify(v6)); u.tideline.index = 1;
    expect(await verify(u, { keys })).toMatchObject({ valid: false, reason: 'not_in_tide' });
    expect(v6.tide.slh.alg).toBe(SLH_ALG);
  }, 60_000);
});
