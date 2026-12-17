/**
 * v6 receipts: a receipt plus the proof that it is in a sealed tide signed with Moon's hash-based key.
 *
 * Any earlier receipt (v1 to v5) can be upgraded once its lune's tide is sealed. The proof runs on
 * SHA-256 alone: the receipt's leaf, a Merkle path to the tide's root, the tide's bytes, and an
 * SLH-DSA signature over them. So even if elliptic curves (Ed25519) and lattices (ML-DSA) both fall,
 * a v6 receipt still shows the file existed by the end of that lune, and that Moon recorded it then.
 *
 *   { receipt: "moonmark-receipt/6", sha256, moonmark, unix_ns,
 *     base: <the v1-v5 receipt>,
 *     tideline: { index, size, proof: [hex...] },
 *     tide: { tideline, lune, lune_index, size, root, prev, ends_unix_ns, sealed_unix_ns, hash, slh: { alg, key_id, signature } } }
 */
import { createHash } from 'node:crypto';
import { verifyReceipt, RECEIPT_V5, isSha256Hex, type Receipt, type BatchReceipt, type VerifyOut } from './receipt.js';
import { receiptLeaf, tideBytes, luneOf, TIDELINE, type Tide } from './tideline.js';
import { verifyInclusion } from './merkle.js';
import { verifySlh, SLH_ALG, type SlhSig } from './slh.js';
import { QUICKNET, type Chain } from './beacon.js';

export const RECEIPT_V6 = 'moonmark-receipt/6';

export interface V6Tide { tideline: typeof TIDELINE; lune: string; lune_index: number; size: number; root: string; prev: string | null; ends_unix_ns: string; sealed_unix_ns: string; hash: string; slh: SlhSig }
export interface ReceiptV6 {
  receipt: typeof RECEIPT_V6;
  sha256: string; moonmark: string; unix_ns: string;
  base: Receipt | BatchReceipt;
  tideline: { index: number; size: number; proof: string[] };
  tide: V6Tide;
}

/** The receipt Moon itself signed and recorded: the receipt, or for a v5 batch receipt, the receipt over its batch. */
export const recordedOf = (r: Receipt | BatchReceipt): Receipt => ((r as BatchReceipt).receipt === RECEIPT_V5 ? (r as BatchReceipt).sealed : (r as Receipt));

export function upgradeTo6(base: Receipt | BatchReceipt, p: { index: number; size: number; path: string[] }, tide: Tide & { slh: SlhSig }): ReceiptV6 {
  const t = tide;
  return { receipt: RECEIPT_V6, sha256: base.sha256, moonmark: base.moonmark, unix_ns: base.unix_ns, base,
    tideline: { index: p.index, size: p.size, proof: p.path },
    tide: { tideline: TIDELINE, lune: t.lune, lune_index: t.lune_index, size: t.size, root: t.root, prev: t.prev, ends_unix_ns: t.ends_unix_ns, sealed_unix_ns: t.sealed_unix_ns, hash: t.hash, slh: t.slh } };
}

const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');
const isInt = (s: unknown) => typeof s === 'string' && /^-?\d+$/.test(s);

/** Check a v6 receipt: the base receipt and its signatures, and the hash-only path to Moon's SLH-DSA signature on the tide. */
export function verifyV6(r: ReceiptV6, keys: Record<string, string>, chain: Chain = QUICKNET): VerifyOut & { hash_based?: boolean; tide?: { lune: string; hash: string } } {
  const t = r.tide, p = r.tideline;
  if (!isSha256Hex(r.sha256) || typeof r.moonmark !== 'string' || !isInt(r.unix_ns) || !r.base || typeof r.base !== 'object' || !t || typeof t !== 'object' || !p || typeof p !== 'object')
    return { valid: false, reason: 'malformed' };
  if ((r.base.receipt as string) === RECEIPT_V6) return { valid: false, reason: 'malformed' };
  if (r.base.sha256 !== r.sha256 || r.base.moonmark !== r.moonmark || r.base.unix_ns !== r.unix_ns) return { valid: false, reason: 'moonmark_mismatch' };
  if (!Number.isSafeInteger(p.index) || !Number.isSafeInteger(p.size) || p.index < 0 || p.index >= p.size || !Array.isArray(p.proof) || p.proof.length > 64 || !p.proof.every(isSha256Hex))
    return { valid: false, reason: 'malformed' };
  if (t.tideline !== TIDELINE || typeof t.lune !== 'string' || !Number.isSafeInteger(t.lune_index) || t.size !== p.size || !isSha256Hex(t.root) || !(t.prev === null || isSha256Hex(t.prev)) ||
      !isInt(t.ends_unix_ns) || !isInt(t.sealed_unix_ns) || !isSha256Hex(t.hash) || !t.slh || t.slh.alg !== SLH_ALG || typeof t.slh.key_id !== 'string' || typeof t.slh.signature !== 'string')
    return { valid: false, reason: 'malformed' };
  const base = verifyReceipt(r.base, keys, chain);
  if (!base.valid) return base;
  const rec = recordedOf(r.base);
  // The tide is the one for the receipt's own lune, and it ended after the receipt's moment.
  if (t.lune_index !== luneOf(BigInt(rec.unix_ns)) || BigInt(t.ends_unix_ns) <= BigInt(rec.unix_ns)) return { valid: false, reason: 'not_in_tide' };
  if (!verifyInclusion(receiptLeaf(rec), p.index, p.size, p.proof, t.root)) return { valid: false, reason: 'not_in_tide' };
  const bytes = tideBytes(t);
  if (sha(bytes) !== t.hash) return { valid: false, reason: 'not_in_tide' };
  const pub = keys[t.slh.key_id];
  if (!pub) return { valid: false, reason: 'unknown_key' };
  if (!verifySlh(pub, t.slh.signature, bytes)) return { valid: false, reason: 'bad_slh_signature' };
  return { ...base, hash_based: true, tide: { lune: t.lune, hash: t.hash } };
}

/** Verify any receipt version, v6 included. */
export function verifyAny(r: unknown, keys: Record<string, string>, chain: Chain = QUICKNET) {
  const x = r as { receipt?: string } | null;
  return x && typeof x === 'object' && x.receipt === RECEIPT_V6 ? verifyV6(r as ReceiptV6, keys, chain) : verifyReceipt(r, keys, chain);
}
