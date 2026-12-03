import { describe, it, expect } from 'vitest';
import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { Signer, PqSigner } from '../src/receipt';
import { handle } from '../src/index';
import { stepSha256 } from '../src/custody';

describe('chain of custody', () => {
  const S = new Signer(generateKeyPairSync('ed25519').privateKey, new PqSigner(new Uint8Array(randomBytes(32))));
  const env = { SIGNER: S };
  const post = (path: string, body: unknown) => handle(new Request('https://api.example.org' + path, { method: 'POST', body: JSON.stringify(body) }), env);
  const sign = async (body: unknown) => {
    const res = await post('/v1/custody/sign', body);
    const j = await res.json() as any;
    if (res.status !== 200) throw new Error(j.error.message);
    return j;
  };
  const verify = async (steps: any[]) => await (await post('/v1/custody/verify', { steps: steps.map((s) => ({ statement: s.statement, receipt: s.receipt })) })).json() as any;
  const chain = async () => {
    const a = await sign({ kind: 'start', by: 'Officer Diaz', item: { label: 'Evidence bag 0412', seal: 'S-88231' }, place: 'Scene' });
    const b = await sign({ kind: 'transfer', by: 'Officer Diaz', to: 'Lab tech Kim', after: a.statement });
    const c = await sign({ kind: 'receive', by: 'Lab tech Kim', after: b.statement, note: 'Seal intact' });
    return [a, b, c];
  };

  it('links each step to the one before it', async () => {
    const [a, b, c] = await chain();
    expect(a.statement.step).toBe(1);
    expect(a.chain).toBe(a.step_sha256);
    expect(b.statement.chain).toBe(a.step_sha256);
    expect(b.statement.prev).toBe(a.step_sha256);
    expect(c.statement.prev).toBe(b.step_sha256);
    expect(c.statement.from).toBe('Officer Diaz');
    expect(c.receipt.sha256).toBe(stepSha256(c.statement));
  });

  it('checks a whole chain and says who holds the item', async () => {
    const steps = await chain();
    const v = await verify(steps);
    expect(v.valid).toBe(true);
    expect(v.status).toBe('held');
    expect(v.holder).toBe('Lab tech Kim');
    expect(v.item.seal).toBe('S-88231');
    expect(v.steps.map((s: any) => s.kind)).toEqual(['start', 'transfer', 'receive']);
    const open = await verify(steps.slice(0, 2));
    expect(open.valid).toBe(true);
    expect(open.status).toBe('in_transit');
    expect(open.in_transit_to).toBe('Lab tech Kim');
  });

  it('catches a changed, missing or reordered step', async () => {
    const [a, b, c] = await chain();
    const changed = await verify([a, { ...b, statement: { ...b.statement, to: 'Someone else' } }, c]);
    expect(changed.valid).toBe(false);
    expect(changed.issues[0].problem).toContain('changed after signing');
    expect((await verify([a, c])).valid).toBe(false);
    expect((await verify([b, a, c])).valid).toBe(false);
  });

  it('only the person it was handed to can receive it', async () => {
    const [a, b] = await chain();
    await expect(sign({ kind: 'receive', by: 'Stranger', after: b.statement })).rejects.toThrow('only they can receive it');
    await expect(sign({ kind: 'transfer', by: 'Officer Diaz', to: 'X', after: b.statement })).rejects.toThrow('not been received');
    await expect(sign({ kind: 'start', by: 'A', after: a.statement })).rejects.toThrow('starts once');
    await expect(sign({ kind: 'start', by: 'A' })).rejects.toThrow('item');
  });

  it('flags a handoff by someone who did not hold it', async () => {
    const [a] = await chain();
    await expect(sign({ kind: 'transfer', by: 'Not Diaz', to: 'Kim', after: a.statement })).rejects.toThrow('holds the item');
    // Signed some other way, a forged step still fails the chain check.
    const st = { ...a.statement, chain: a.step_sha256, step: 2, prev: a.step_sha256, kind: 'transfer', by: 'Not Diaz', to: 'Kim', item: null };
    const r = await (await post('/v1/sign', { sha256: stepSha256(st) })).json() as any;
    const v = await verify([a, { statement: st, receipt: r.receipt }]);
    expect(v.valid).toBe(false);
    expect(v.issues[0].problem).toContain('held it');
  });

  it('ends a chain', async () => {
    const [, , c] = await chain();
    const all = await chain();
    const end = await sign({ kind: 'end', by: 'Lab tech Kim', after: all[2].statement, note: 'Destroyed per order 22' });
    const v = await verify([...all, end]);
    expect(v.status).toBe('ended');
    await expect(sign({ kind: 'check', by: 'Lab tech Kim', after: end.statement })).rejects.toThrow('ended');
    expect(c).toBeTruthy();
  });
});
