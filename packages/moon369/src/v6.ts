/**
 * v6 receipts: a receipt plus the proof that it is in a sealed tide signed with Moon's hash-based
 * key (SLH-DSA-SHA2-256s, FIPS 205). That path runs on SHA-256 alone, so it outlasts a break in
 * elliptic curves (Ed25519) or lattices (ML-DSA). Upgrade any receipt with upgrade() once its tide
 * is sealed; verify() checks v6 like any other receipt.
 */
import { sha256 } from '@noble/hashes/sha2.js';
import { slh_dsa_sha2_256s } from '@noble/post-quantum/slh-dsa.js';
import { verify, b64urlToBytes, RECEIPT_V5, type Receipt, type BatchReceipt, type KeySet, type VerifyOptions, type VerifyResult } from './receipt.js';
import { receiptLeaf, tideBytes, type Tide } from './tideline.js';
import { verifyInclusion, hexOf } from './merkle.js';
import { unixNsToMoonNs, MOON_DAY_NS } from './moon.js';
import { API_BASE } from './signed.js';

export const RECEIPT_V6 = 'moonmark-receipt/6';
export const SLH_ALG = 'SLH-DSA-SHA2-256s';
const HEX64 = /^[0-9a-f]{64}$/, INT = /^-?\d+$/;

export interface ReceiptV6 {
  receipt: typeof RECEIPT_V6;
  sha256: string; moonmark: string; unix_ns: string;
  base: Receipt | BatchReceipt;
  tideline: { index: number; size: number; proof: string[] };
  tide: { tideline: 'tideline/1'; lune: string; lune_index: number; size: number; root: string; prev: string | null; ends_unix_ns: string; sealed_unix_ns: string; hash: string; slh: { alg: typeof SLH_ALG; key_id: string; signature: string } };
}

/** Check an SLH-DSA-SHA2-256s signature (milliseconds). */
export function verifySlh(publicKey: string, signature: string, bytes: Uint8Array): boolean {
  try { const pub = b64urlToBytes(publicKey); return pub.length === 64 && slh_dsa_sha2_256s.verify(b64urlToBytes(signature), bytes, pub); } catch { return false; }
}

/** The lune (Moon day) index a moment falls in. */
const luneIndexOf = (unixNs: bigint): number => { const m = unixNsToMoonNs(unixNs); return Number(m / MOON_DAY_NS - (m % MOON_DAY_NS < 0n ? 1n : 0n)); };
const recorded = (r: Receipt | BatchReceipt): Receipt => ((r as BatchReceipt).receipt === RECEIPT_V5 ? (r as BatchReceipt).sealed : (r as Receipt));

export async function verifyV6(r: ReceiptV6, opts: VerifyOptions & { keys: KeySet }): Promise<VerifyResult | { valid: false; reason: 'not_in_tide' | 'bad_slh_signature' }> {
  const t = r.tide, p = r.tideline;
  if (typeof r.sha256 !== 'string' || !HEX64.test(r.sha256) || typeof r.moonmark !== 'string' || typeof r.unix_ns !== 'string' || !INT.test(r.unix_ns) || !r.base || typeof r.base !== 'object' || !t || typeof t !== 'object' || !p || typeof p !== 'object')
    return { valid: false, reason: 'malformed' };
  if ((r.base.receipt as string) === RECEIPT_V6) return { valid: false, reason: 'malformed' };
  if (r.base.sha256 !== r.sha256 || r.base.moonmark !== r.moonmark || r.base.unix_ns !== r.unix_ns) return { valid: false, reason: 'moonmark_mismatch' };
  if (!Number.isSafeInteger(p.index) || !Number.isSafeInteger(p.size) || p.index < 0 || p.index >= p.size || !Array.isArray(p.proof) || p.proof.length > 64 || !p.proof.every((x) => typeof x === 'string' && HEX64.test(x)))
    return { valid: false, reason: 'malformed' };
  if (t.tideline !== 'tideline/1' || typeof t.lune !== 'string' || !Number.isSafeInteger(t.lune_index) || t.size !== p.size || !HEX64.test(String(t.root)) || !(t.prev === null || HEX64.test(String(t.prev))) ||
      !INT.test(String(t.ends_unix_ns)) || !INT.test(String(t.sealed_unix_ns)) || !HEX64.test(String(t.hash)) || !t.slh || t.slh.alg !== SLH_ALG || typeof t.slh.key_id !== 'string' || typeof t.slh.signature !== 'string')
    return { valid: false, reason: 'malformed' };
  const base = await verify(r.base, opts);
  if (!base.valid) return base;
  const rec = recorded(r.base);
  if (t.lune_index !== luneIndexOf(BigInt(rec.unix_ns)) || BigInt(t.ends_unix_ns) <= BigInt(rec.unix_ns)) return { valid: false, reason: 'not_in_tide' };
  if (!verifyInclusion(receiptLeaf(rec), p.index, p.size, p.proof, t.root)) return { valid: false, reason: 'not_in_tide' };
  const bytes = tideBytes(t as unknown as Tide);
  if (hexOf(sha256(bytes)) !== t.hash) return { valid: false, reason: 'not_in_tide' };
  const pub = opts.keys[t.slh.key_id];
  if (!pub) return { valid: false, reason: 'unknown_key' };
  if (!verifySlh(pub, t.slh.signature, bytes)) return { valid: false, reason: 'bad_slh_signature' };
  return { ...base, hash_based: true, tide: { lune: t.lune, hash: t.hash } } as VerifyResult;
}

/**
 * Upgrade a receipt to v6 once its tide is sealed and hash-signed (within about a day).
 * Returns { status: 'upgraded', receipt } or { status: 'pending', seals_after_utc }.
 */
export async function upgrade(receipt: Receipt | BatchReceipt | ReceiptV6, opts: { api?: string; fetch?: typeof fetch } = {}):
  Promise<{ status: 'upgraded'; receipt: ReceiptV6 } | { status: 'pending'; lune?: string; seals_after_utc?: string; note?: string }> {
  const f = opts.fetch ?? fetch;
  const r = await f((opts.api ?? API_BASE).replace(/\/$/, '') + '/v1/upgrade', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ receipt }) });
  const b = await r.json().catch(() => ({})) as { status?: string; receipt?: ReceiptV6; error?: { message?: string } };
  if (r.status === 202) return b as { status: 'pending' };
  if (!r.ok || b.status !== 'upgraded' || !b.receipt) throw new Error(b?.error?.message || `Moon returned ${r.status}`);
  return { status: 'upgraded', receipt: b.receipt };
}
