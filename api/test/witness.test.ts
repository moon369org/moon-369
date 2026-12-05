import { describe, it, expect } from 'vitest';
import { generateKeyPairSync, randomBytes, sign } from 'node:crypto';
import { Signer, PqSigner } from '../src/receipt';
import { memoryStore, record, sealDue, luneOf, luneStartNs, luneEndNs } from '../src/tideline';
import { cosignatureBytes, cosignatureOk, witnessKeyId, witnessStatus, observationBytes, type WitnessSet } from '../src/witness';
import { formatMoonmark, toMoon } from '../src/moon';
import { handle, type Env } from '../src/index';

const signer = new Signer(generateKeyPairSync('ed25519').privateKey, new PqSigner(new Uint8Array(randomBytes(32))));
const mkWitness = (name: string) => {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const public_key = publicKey.export({ format: 'jwk' }).x as string;
  return { priv: privateKey, w: { name, key_id: witnessKeyId(public_key), public_key, operator: name.toUpperCase(), since: '2026-12-04' } };
};
const A = mkWitness('alpha'), B = mkWitness('bravo'), C = mkWitness('charlie');
const set: WitnessSet = { quorum: 2, witnesses: [A.w, B.w, C.w] };

async function sealed() {
  const store = memoryStore();
  const l0 = luneOf(1_794_682_325_000_000_000n);
  for (let i = 0; i < 3; i++) {
    const ns = luneStartNs(l0 + i) + 1_000_000_000n;
    await record(store, await signer.sign(String(i).repeat(64), formatMoonmark(toMoon(ns)), ns, null));
  }
  const tides = await sealDue(store, signer, luneEndNs(l0 + 2) + 1n);
  return { store, tides };
}
const cosig = (x: typeof A, t: { lune: string; lune_index: number; hash: string }, time = Math.floor(Date.now() / 1000)) => ({
  witness: x.w.name, lune: t.lune, tide: t.hash, time,
  signature: sign(null, cosignatureBytes({ witness: x.w.name, key_id: x.w.key_id, lune: t.lune, lune_index: t.lune_index, tide: t.hash, time }), x.priv).toString('base64url'),
});
const post = (env: Env, body: unknown) => handle(new Request('https://api.moon369.org/v1/witness/cosign', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }), env);
const get = async (env: Env, path: string) => (await handle(new Request('https://api.moon369.org' + path), env)).json() as Promise<any>;

describe('Tideline witnesses', () => {
  it('checks co-signatures offline: right key, right tide, nothing else', async () => {
    const { tides } = await sealed();
    const t = tides[0], c = cosig(A, t);
    const full = { witness: c.witness, key_id: A.w.key_id, time: c.time, signature: c.signature };
    expect(cosignatureOk(t, full, set)).toBe(true);
    expect(cosignatureOk(tides[1], full, set)).toBe(false);                                   // another tide
    expect(cosignatureOk(t, { ...full, time: c.time + 1 }, set)).toBe(false);                 // another time
    expect(cosignatureOk(t, { ...full, witness: 'bravo', key_id: B.w.key_id }, set)).toBe(false); // another witness's name
    expect(cosignatureOk(t, full, { quorum: 2, witnesses: [B.w] })).toBe(false);              // not registered
  });

  it('a tide becomes final once the quorum co-signs it', async () => {
    const { store, tides } = await sealed();
    const env: Env = { TIDES: store, WITNESSES: set };
    const t = tides[1];
    let r = await post(env, cosig(A, t));
    expect(r.status).toBe(200);
    expect(await r.json()).toMatchObject({ accepted: true, count: 1, quorum: 2, final: false });
    r = await post(env, cosig(A, t));                    // the same witness again replaces, it does not count twice
    expect(((await r.json()) as any).count).toBe(1);
    r = await post(env, cosig(B, t));
    expect(await r.json()).toMatchObject({ count: 2, final: true });
    const one = await get(env, '/v1/tideline/' + t.lune);
    expect(one.witnesses).toMatchObject({ quorum: 2, count: 2, of: 3, final: true });
    expect(one.witnesses.cosignatures.map((c: any) => c.witness).sort()).toEqual(['alpha', 'bravo']);
    const list = await get(env, '/v1/tideline');
    expect(list.witnesses).toMatchObject({ quorum: 2, registered: 3 });
    expect(list.tides.find((x: any) => x.lune === t.lune).witnesses.final).toBe(true);
    expect(list.tides.find((x: any) => x.lune === tides[0].lune).witnesses.final).toBe(false);
  });

  it('refuses bad co-signatures', async () => {
    const { store, tides } = await sealed();
    const env: Env = { TIDES: store, WITNESSES: set };
    const t = tides[0], stranger = mkWitness('stranger');
    expect((await post(env, cosig(stranger, t))).status).toBe(403);                              // not a registered witness
    expect((await post(env, { ...cosig(A, t), tide: tides[1].hash })).status).toBe(409);          // wrong hash for that lune
    expect((await post(env, { ...cosig(A, t), signature: cosig(B, t).signature })).status).toBe(403); // someone else's signature
    expect((await post(env, cosig(A, t, Math.floor(Date.now() / 1000) - 3 * 86400))).status).toBe(400); // stale
    expect((await post(env, { ...cosig(A, t), lune: '1950.01.01' })).status).toBe(404);          // no tide there
    expect((await handle(new Request('https://api.moon369.org/v1/witness/cosign'), env)).status).toBe(405);
    expect(witnessStatus(t, await store.cosigs(t.lune_index), set).count).toBe(0);
  });

  it('lists tides after an index, oldest first, for witnesses catching up', async () => {
    const { store, tides } = await sealed();
    const env: Env = { TIDES: store, WITNESSES: set };
    const b = await get(env, `/v1/tideline?after=${tides[0].lune_index}&limit=5`);
    expect(b.tides.map((t: any) => t.lune)).toEqual([tides[1].lune, tides[2].lune]);
    expect((await get(env, `/v1/tideline?after=${tides[2].lune_index}`)).tides).toEqual([]);
    const w = await get(env, '/v1/witnesses');
    expect(w).toMatchObject({ witness: 'moon-witness/1', quorum: 2 });
    expect(w.witnesses).toHaveLength(3);
  });
});

describe('Tideline observers', () => {
  const mkObs = () => {
    const { privateKey, publicKey } = generateKeyPairSync('ed25519');
    const public_key = publicKey.export({ format: 'jwk' }).x as string;
    return { priv: privateKey, public_key, key_id: witnessKeyId(public_key) };
  };
  const observe = (o: ReturnType<typeof mkObs>, t: { lune: string; lune_index: number; hash: string }, time = Math.floor(Date.now() / 1000)) => ({
    public_key: o.public_key, lune: t.lune, tide: t.hash, time,
    signature: sign(null, observationBytes({ key_id: o.key_id, lune: t.lune, lune_index: t.lune_index, tide: t.hash, time }), o.priv).toString('base64url'),
  });
  const postObs = (env: Env, body: unknown, ip = '1.2.3.4') => handle(new Request('https://api.moon369.org/v1/observe', { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-real-ip': ip }, body: JSON.stringify(body) }), env);

  it('counts each observer once per tide, never toward the quorum', async () => {
    const { store, tides } = await sealed();
    const env: Env = { TIDES: store, WITNESSES: set };
    const t = tides[1], o1 = mkObs(), o2 = mkObs();
    let r = await postObs(env, observe(o1, t));
    expect(r.status).toBe(200);
    expect(await r.json()).toMatchObject({ accepted: true, counted: true, observers: 1, you: { key_id: o1.key_id, tides_checked: 1 } });
    r = await postObs(env, observe(o1, t));
    expect(await r.json()).toMatchObject({ counted: false, observers: 1 });
    r = await postObs(env, observe(o2, t), '5.6.7.8');
    expect(((await r.json()) as any).observers).toBe(2);
    await postObs(env, observe(o1, tides[0]));
    const one = await get(env, '/v1/tideline/' + t.lune);
    expect(one.observers).toBe(2);
    expect(one.witnesses).toMatchObject({ count: 0, final: false });
    const list = await get(env, '/v1/observers');
    expect(list).toMatchObject({ total: 2, top: [{ key_id: o1.key_id, tides_checked: 2 }, { tides_checked: 1 }] });
  });

  it('rejects bad signatures, wrong tides and too many from one network', async () => {
    const { store, tides } = await sealed();
    const env: Env = { TIDES: store, WITNESSES: set };
    const t = tides[1], o = mkObs();
    expect((await postObs(env, { ...observe(o, t), time: Math.floor(Date.now() / 1000) + 5 })).status).toBe(403);
    expect((await postObs(env, observe(o, { ...t, hash: tides[0].hash }))).status).toBe(409);
    for (let i = 0; i < 5; i++) expect(((await (await postObs(env, observe(mkObs(), t), '9.9.9.9')).json()) as any).counted).toBe(true);
    expect(await (await postObs(env, observe(mkObs(), t), '9.9.9.9')).json()).toMatchObject({ accepted: false, counted: false, observers: 5 });
  });
});
