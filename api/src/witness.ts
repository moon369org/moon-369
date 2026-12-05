/**
 * Tideline witnesses: independent operators who check that every new tide extends the one before it,
 * then co-sign it. Moon signs receipts on its own, instantly. A tide becomes final once a quorum of
 * witnesses has co-signed it, so not even Moon can quietly rewrite, fork or backdate the history:
 * a witness that has co-signed tide N will refuse any tide N+1 whose prev is not tide N's hash.
 *
 * A witness never sees receipts or files, only tide hashes. Its program is witness/moon-witness.mjs.
 *
 * Co-signed bytes (UTF-8, one field per line):
 *   moon-witness/1
 *   witness:<name>
 *   key:<witness key_id>
 *   lune:<YEAR.MM.DD>
 *   index:<lune_index>
 *   tide:<tide hash>
 *   time:<unix seconds when the witness signed>
 * signed with the witness's Ed25519 key.
 */
import { createHash, createPublicKey, verify } from 'node:crypto';
import type { Tide } from './tideline.js';

export const WITNESS_V1 = 'moon-witness/1';

/** A registered witness. Public data only. */
export interface Witness {
  name: string;          // short, lowercase: [a-z0-9-]{2,40}
  key_id: string;        // first 16 hex of SHA-256 of the raw public key
  public_key: string;    // raw Ed25519 public key, base64url
  operator: string;      // who runs it, as they want to be named
  url?: string;          // where the operator publishes about it
  since: string;         // YYYY-MM-DD it joined
}

/** One witness's co-signature on one tide. */
export interface Cosignature {
  witness: string;
  key_id: string;
  time: number;          // unix seconds
  signature: string;     // base64url Ed25519
}

export interface WitnessSet { quorum: number; witnesses: Witness[] }

export const cosignatureBytes = (c: { witness: string; key_id: string; lune: string; lune_index: number; tide: string; time: number }): Buffer =>
  Buffer.from([WITNESS_V1, `witness:${c.witness}`, `key:${c.key_id}`, `lune:${c.lune}`, `index:${c.lune_index}`, `tide:${c.tide}`, `time:${c.time}`].join('\n'), 'utf8');

export const witnessKeyId = (publicKey: string): string => createHash('sha256').update(Buffer.from(publicKey, 'base64url')).digest('hex').slice(0, 16);

/** Check one co-signature against a tide and the registered witnesses. Pure and offline. */
export function cosignatureOk(tide: Pick<Tide, 'lune' | 'lune_index' | 'hash'>, c: Cosignature, set: WitnessSet): boolean {
  const w = set.witnesses.find((x) => x.name === c.witness);
  if (!w || w.key_id !== c.key_id || !Number.isSafeInteger(c.time) || typeof c.signature !== 'string') return false;
  try {
    const key = createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: w.public_key }, format: 'jwk' });
    return verify(null, cosignatureBytes({ witness: w.name, key_id: w.key_id, lune: tide.lune, lune_index: tide.lune_index, tide: tide.hash, time: c.time }), key, Buffer.from(c.signature, 'base64url'));
  } catch { return false; }
}

/** What a tide's witnesses say: the valid co-signatures, one per witness, and whether the quorum is met. */
export function witnessStatus(tide: Pick<Tide, 'lune' | 'lune_index' | 'hash'>, cosigs: Cosignature[], set: WitnessSet) {
  const seen = new Set<string>(), good: Cosignature[] = [];
  for (const c of cosigs) if (!seen.has(c.witness) && cosignatureOk(tide, c, set)) { seen.add(c.witness); good.push(c); }
  good.sort((a, b) => a.time - b.time || a.witness.localeCompare(b.witness));
  return { quorum: set.quorum, count: good.length, of: set.witnesses.length, final: set.quorum > 0 && good.length >= set.quorum, cosignatures: good };
}

/** Check a submitted co-signature before storing it. Returns an error message, or null when it is good. */
export function checkSubmission(tide: Tide | null, body: Record<string, unknown>, set: WitnessSet, nowSec: number): { error: string; status: number } | { cosig: Cosignature } {
  const name = body.witness, hash = body.tide, time = body.time, signature = body.signature;
  if (typeof name !== 'string' || typeof hash !== 'string' || typeof time !== 'number' || typeof signature !== 'string')
    return { error: 'Send {"witness", "lune", "tide", "time", "signature"}', status: 400 };
  const w = set.witnesses.find((x) => x.name === name);
  if (!w) return { error: 'Unknown witness. Witnesses are listed at /v1/witnesses', status: 403 };
  if (!tide) return { error: 'No sealed tide for that lune', status: 404 };
  if (hash !== tide.hash) return { error: 'That is not the hash of this tide', status: 409 };
  if (!Number.isSafeInteger(time) || Math.abs(nowSec - time) > 86_400) return { error: 'time must be the unix seconds when the witness signed, within a day of now', status: 400 };
  const cosig: Cosignature = { witness: w.name, key_id: w.key_id, time, signature };
  if (!cosignatureOk(tide, cosig, set)) return { error: 'The signature does not check out with this witness\'s key', status: 403 };
  return { cosig };
}

/**
 * Observers: anyone whose browser checks a tide and signs that it did. They are public evidence of how
 * many people are watching, never part of the quorum, because anyone can make as many observer keys as
 * they like. Co-signed bytes (UTF-8, one field per line):
 *   moon-observer/1
 *   key:<observer key_id>
 *   lune:<YEAR.MM.DD>
 *   index:<lune_index>
 *   tide:<tide hash>
 *   time:<unix seconds>
 * signed with the observer's own Ed25519 key, which the browser makes and keeps.
 */
export const OBSERVER_V1 = 'moon-observer/1';

export const observationBytes = (o: { key_id: string; lune: string; lune_index: number; tide: string; time: number }): Buffer =>
  Buffer.from([OBSERVER_V1, `key:${o.key_id}`, `lune:${o.lune}`, `index:${o.lune_index}`, `tide:${o.tide}`, `time:${o.time}`].join('\n'), 'utf8');

/** Check a submitted observation. Returns an error, or the observer's key_id. */
export function checkObservation(tide: Tide | null, body: Record<string, unknown>, nowSec: number): { error: string; status: number } | { key_id: string } {
  const pub = body.public_key, hash = body.tide, time = body.time, signature = body.signature;
  if (typeof pub !== 'string' || typeof hash !== 'string' || typeof time !== 'number' || typeof signature !== 'string')
    return { error: 'Send {"public_key", "lune", "tide", "time", "signature"}', status: 400 };
  if (!/^[A-Za-z0-9_-]{43}$/.test(pub)) return { error: 'public_key must be a raw Ed25519 public key, base64url', status: 400 };
  if (!tide) return { error: 'No sealed tide for that lune', status: 404 };
  if (hash !== tide.hash) return { error: 'That is not the hash of this tide', status: 409 };
  if (!Number.isSafeInteger(time) || Math.abs(nowSec - time) > 86_400) return { error: 'time must be the unix seconds when it was signed, within a day of now', status: 400 };
  const key_id = witnessKeyId(pub);
  try {
    const key = createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: pub }, format: 'jwk' });
    if (!verify(null, observationBytes({ key_id, lune: tide.lune, lune_index: tide.lune_index, tide: tide.hash, time }), key, Buffer.from(signature, 'base64url')))
      return { error: 'The signature does not check out with that key', status: 403 };
  } catch { return { error: 'The signature does not check out with that key', status: 403 }; }
  return { key_id };
}
