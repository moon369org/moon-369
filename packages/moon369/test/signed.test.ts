import { describe, it, expect } from 'vitest';
import { generateKeyPairSync, randomBytes, createHash } from 'node:crypto';
import { ml_dsa87 } from '@noble/post-quantum/ml-dsa.js';
import { Signer, PqSigner } from '../../../api/src/receipt.js';
import { endorseKeys } from '../../../api/src/signed-response.js';
import { handle } from '../../../api/src/index.js';
import * as api from '../../../api/src/moon.js';
import { checkSignedResponse, trustedKeys } from '../src/index.js';

const hybrid65 = () => { const pq = new PqSigner(new Uint8Array(randomBytes(32))); return new Signer(generateKeyPairSync('ed25519').privateKey, pq); };
const hybrid87 = () => {
  const k = ml_dsa87.keygen(new Uint8Array(randomBytes(32))), pub = Buffer.from(k.publicKey).toString('base64url');
  const keyId = createHash('sha256').update(k.publicKey).digest('hex').slice(0, 16);
  return new Signer(generateKeyPairSync('ed25519').privateKey, { keyId, info: () => ({ key_id: keyId, alg: 'ML-DSA-87' as const, public_key: pub, status: 'active' as const }), sign: (b: Uint8Array) => Buffer.from(ml_dsa87.sign(b, k.secretKey)).toString('base64url') });
};
const keysOf = (s: Signer) => ({ [s.keyId]: s.info().public_key, [s.pq!.keyId]: s.pq!.info().public_key });
const get = async (env: any, path: string) => (await handle(new Request('https://api.example.org' + path, { headers: { Accept: 'application/moon-signed+json' } }), env));

describe('signed responses', () => {
  const S = hybrid65(), pinned = keysOf(S), env = { SIGNER: S };

  it('signs a GET and checks out against the pinned keys', async () => {
    const path = '/v1/keys?signed=1&nonce=abc123';
    const res = await get(env, path);
    expect(res.headers.get('content-type')).toContain('application/moon-signed+json');
    const e: any = await res.json();
    expect(e.moon_response).toBe('moon-response/1');
    const c = await checkSignedResponse(e, { method: 'GET', path, pinned });
    expect(c.valid).toBe(true);
    expect((c as any).body.keys.length).toBe(2);
    expect(JSON.parse(e.body).signed_responses).toContain('signed=1');
  });

  it('binds the request body of a POST', async () => {
    const ns = 1_794_682_325_000_000_000n, r = await S.sign('a'.repeat(64), api.formatMoonmark(api.toMoon(ns)), ns, null);
    const body = JSON.stringify({ receipt: r }), path = '/v1/verify?signed=1&nonce=n1';
    const e: any = await (await handle(new Request('https://api.example.org' + path, { method: 'POST', body }), env)).json();
    expect(await checkSignedResponse(e, { method: 'POST', path, requestBody: body, pinned })).toMatchObject({ valid: true, body: { valid: true } });
    // the same answer presented for a different receipt fails
    expect(await checkSignedResponse(e, { method: 'POST', path, requestBody: body.replace('aaaa', 'bbbb'), pinned })).toEqual({ valid: false, reason: 'wrong_request' });
  });

  it('rejects tampering, the wrong request, other keys and old answers', async () => {
    const path = '/v1/keys?signed=1&nonce=zz';
    const e: any = await (await get(env, path)).json();
    expect(await checkSignedResponse({ ...e, body: e.body.replace('hybrid', 'enabled') }, { method: 'GET', path, pinned })).toEqual({ valid: false, reason: 'bad_signature' });
    expect(await checkSignedResponse({ ...e, status: 404 }, { method: 'GET', path, pinned })).toEqual({ valid: false, reason: 'bad_signature' });
    expect(await checkSignedResponse(e, { method: 'GET', path: '/v1/keys?signed=1&nonce=other', pinned })).toEqual({ valid: false, reason: 'wrong_request' });
    expect(await checkSignedResponse(e, { method: 'GET', path, pinned: keysOf(hybrid65()) })).toEqual({ valid: false, reason: 'untrusted_key' });
    expect(await checkSignedResponse(e, { method: 'GET', path, pinned, now: Date.now() + 600_000 })).toEqual({ valid: false, reason: 'stale' });
    expect(await checkSignedResponse(JSON.parse(e.body), { method: 'GET', path, pinned })).toEqual({ valid: false, reason: 'not_signed' });
    // with only Ed25519 trusted, a valid Ed25519 signature is not enough
    expect(await checkSignedResponse(e, { method: 'GET', path, pinned: { [S.keyId]: S.info().public_key } })).toEqual({ valid: false, reason: 'untrusted_key' });
  });

  it('follows an endorsement from the old keys to new ML-DSA-87 keys, and only that', async () => {
    const neu = hybrid87(), stranger = hybrid87();
    const endorsement = await endorseKeys(S, [neu.info(), neu.pq!.info()].map(({ key_id, alg, public_key }) => ({ key_id, alg, public_key })), 1_794_682_325_000_000_000n);
    const path = '/v1/keys?signed=1&nonce=rot';
    const e: any = await (await get({ SIGNER: neu, ENDORSEMENTS: [endorsement], RETIRED_KEYS: pinned }, path)).json();
    expect(e.pq.alg).toBe('ML-DSA-87');
    const c: any = await checkSignedResponse(e, { method: 'GET', path, pinned });
    expect(c.valid).toBe(true);
    expect(c.body.keys.map((k: any) => k.status).sort()).toEqual(['active', 'active', 'retired', 'retired']);
    // a stranger copying the endorsement still can't sign for Moon
    const e2: any = await (await get({ SIGNER: stranger, ENDORSEMENTS: [endorsement] }, path)).json();
    expect(await checkSignedResponse(e2, { method: 'GET', path, pinned })).toEqual({ valid: false, reason: 'untrusted_key' });
    // an endorsement with a swapped key fails
    const forged = { ...endorsement, keys: [{ ...endorsement.keys[0], public_key: stranger.info().public_key, key_id: stranger.keyId }, endorsement.keys[1]] };
    expect(Object.keys(await trustedKeys([forged as any], pinned))).toHaveLength(2);
  });

  it('says so when it cannot sign', async () => {
    const res = await get({ SIGNER: new Signer(generateKeyPairSync('ed25519').privateKey) }, '/v1/keys?signed=1');
    expect(res.status).toBe(503);
    const plain = await handle(new Request('https://api.example.org/v1/keys'), env);
    expect(plain.headers.get('content-type')).toContain('application/json');
  });
});
