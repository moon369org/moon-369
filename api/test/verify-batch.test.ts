import { describe, it, expect } from 'vitest';
import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { Signer, PqSigner } from '../src/receipt';
import { handle } from '../src/index';

describe('POST /v1/verify/batch', () => {
  const S = new Signer(generateKeyPairSync('ed25519').privateKey, new PqSigner(new Uint8Array(randomBytes(32))));
  const env = { SIGNER: S };
  const post = (path: string, body: unknown) => handle(new Request('https://api.example.org' + path, { method: 'POST', body: JSON.stringify(body) }), env);

  it('checks many receipts in one call, in order', async () => {
    const a = (await (await post('/v1/sign', { sha256: 'a'.repeat(64) })).json() as any).receipt;
    const b = (await (await post('/v1/sign', { sha256: 'b'.repeat(64) })).json() as any).receipt;
    const res = await post('/v1/verify/batch', { items: [{ receipt: a }, { receipt: { ...b, sha256: 'c'.repeat(64) } }, { receipt: b, sha256: 'b'.repeat(64) }, { receipt: 'nope' }] });
    expect(res.status).toBe(200);
    const j = await res.json() as any;
    expect(j.count).toBe(4);
    expect(j.results.map((r: any) => r.valid)).toEqual([true, false, true, false]);
  });

  it('takes 1 to 100 items', async () => {
    expect((await post('/v1/verify/batch', { items: [] })).status).toBe(400);
    expect((await post('/v1/verify/batch', { items: Array(101).fill({}) })).status).toBe(400);
  });
});
