/**
 * Verify signed Moonmark receipts. Pure Ed25519, no server needed when you pass the keys.
 * Works in browsers, Node 18+, Deno, Bun and edge runtimes.
 */
import { verifyAsync } from '@noble/ed25519';
import { bls12_381 as bls } from '@noble/curves/bls12-381.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { ml_dsa65, ml_dsa87 } from '@noble/post-quantum/ml-dsa.js';
import { toMoon, formatMoonmark } from './moon.js';
import { signedFetch } from './signed.js';
import { fileLeaf, verifyInclusion, hexOf } from './merkle.js';
import { verifyV6, RECEIPT_V6, type ReceiptV6 } from './v6.js';

export const RECEIPT_V1 = 'moonmark-receipt/1';
export const RECEIPT_V2 = 'moonmark-receipt/2';
export const RECEIPT_V3 = 'moonmark-receipt/3';
/** v4: Ed25519 + ML-DSA-87, the post-quantum parameter set NSA's CNSA 2.0 requires. */
export const RECEIPT_V4 = 'moonmark-receipt/4';
export const RECEIPT_VERSION = RECEIPT_V4;
/** v5: one file's receipt from a batch. Moon signed one v4 receipt over the batch; this adds the file's Merkle proof. */
export const RECEIPT_V5 = 'moonmark-receipt/5';
export const BATCH_V1 = 'moon-batch/1';
/** v3's post-quantum algorithm. */
export const PQ_ALG = 'ML-DSA-65';
/** v4's post-quantum algorithm. */
export const PQ_ALG_87 = 'ML-DSA-87';
export type PqAlg = typeof PQ_ALG | typeof PQ_ALG_87;
const PQ_OF: Record<string, PqAlg> = { [RECEIPT_V3]: PQ_ALG, [RECEIPT_V4]: PQ_ALG_87 };
const PQ_LEN: Record<PqAlg, number> = { [PQ_ALG]: 1952, [PQ_ALG_87]: 2592 };
/** Check an ML-DSA signature with the parameter set its algorithm names (tides, checkpoints and receipts). */
export function verifyPq(alg: string | undefined, sig: Uint8Array, msg: Uint8Array, pub: Uint8Array): boolean {
  try { return (alg === PQ_ALG_87 ? ml_dsa87 : ml_dsa65).verify(sig, msg, pub); } catch { return false; }
}

/** drand quicknet (League of Entropy): the public randomness beacon in v2 receipts. */
export const QUICKNET = {
  network: 'drand-quicknet',
  hash: '52db9ba70e0cc0f6eaf7803dd07447a1f5477735fd3f661792ba94600c84e971',
  public_key: '83cf0f2896adee7eb8b5f01fcad3912212c437e0073e911fb90022d3e760183c8c4b450b6a0a6c3ac6a5776a2d1064510d1fec758c921cc22b0e17e63aaf4bcb5ed66304de9cf809bd274ca73bab4af5a6e9c76a4bc09e76eae8991ef5ece45a',
  period: 3,
  genesis_time: 1692803367,
} as const;
export interface BeaconChain { public_key: string; period: number; genesis_time: number }
export interface Beacon { network: 'drand-quicknet'; round: number; signature: string }
const SKEW_NS = 10_000_000_000n;

/** Unix nanoseconds when a drand round is first published. */
export const beaconRoundTime = (round: number, chain: BeaconChain = QUICKNET): bigint =>
  (BigInt(chain.genesis_time) + BigInt(round - 1) * BigInt(chain.period)) * 1_000_000_000n;

/** Check a drand round against the network's public key. Offline. */
export function verifyBeacon(b: { round: unknown; signature: unknown }, chain: BeaconChain = QUICKNET): boolean {
  if (!Number.isSafeInteger(b.round) || (b.round as number) < 1 || typeof b.signature !== 'string' || !/^[0-9a-f]{96}$/.test(b.signature)) return false;
  try {
    const msg = new Uint8Array(8);
    new DataView(msg.buffer).setBigUint64(0, BigInt(b.round as number));
    const ss = bls.shortSignatures;
    return ss.verify(ss.Signature.fromHex(b.signature), ss.hash(sha256(msg), 'BLS_SIG_BLS12381G1_XMD:SHA-256_SSWU_RO_NUL_'), bls.G2.Point.fromHex(chain.public_key));
  } catch { return false; }
}
export const KEYS_URL = 'https://api.moon369.org/v1/keys';

export interface Receipt {
  receipt: typeof RECEIPT_V1 | typeof RECEIPT_V2 | typeof RECEIPT_V3 | typeof RECEIPT_V4;
  sha256: string;
  moonmark: string;
  unix_ns: string;
  key_id: string;
  beacon?: Beacon;
  /** v3, v4: post-quantum signature (ML-DSA-65 in v3, ML-DSA-87 in v4) over the same bytes. */
  pq?: { alg: PqAlg; key_id: string; signature?: string };
  signature: string;
}

/** One file's receipt from a batch (v5). `sealed` is the receipt Moon signed over the batch commitment. */
export interface BatchReceipt {
  receipt: typeof RECEIPT_V5;
  sha256: string;
  moonmark: string;
  unix_ns: string;
  batch: { root: string; size: number; index: number; proof: string[] };
  sealed: Receipt;
}

/** The fingerprint Moon signs for a batch: SHA-256 of "moon-batch/1", "root:<hex>", "size:<n>" joined by newlines. */
export const batchCommitment = (root: string, size: number): string => hexOf(sha256(new TextEncoder().encode([BATCH_V1, 'root:' + root, 'size:' + size].join('\n'))));

/** key_id -> base64url raw 32-byte Ed25519 public key */
export type KeySet = Record<string, string>;

export type VerifyResult =
  | { valid: true; moonmark: string; unix_ns: bigint; key_id: string; not_before?: { unix_ns: bigint; round: number }; post_quantum?: boolean; batch?: { root: string; size: number; index: number };
      /** v6: the receipt also reaches Moon's hash-based (SLH-DSA) signature through its sealed tide. */
      hash_based?: boolean; tide?: { lune: string; hash: string } }
  | { valid: false; reason: 'not_a_receipt' | 'unknown_version' | 'malformed' | 'unknown_key' | 'bad_signature' | 'bad_pq_signature' | 'bad_beacon' | 'beacon_after_moment' | 'moonmark_mismatch' | 'content_mismatch' | 'not_in_batch' | 'not_in_tide' | 'bad_slh_signature' };

const enc = new TextEncoder();
const HEX64 = /^[0-9a-f]{64}$/;

export function b64urlToBytes(s: string): Uint8Array {
  const b = s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4);
  const bin = atob(b);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** The exact bytes Moon signs: one field per line, fixed order. */
export const signedBytes = (r: Omit<Receipt, 'signature'>): Uint8Array =>
  enc.encode([r.receipt, 'sha256:' + r.sha256, r.moonmark, r.unix_ns, r.key_id,
    ...(r.receipt !== RECEIPT_V1 && r.beacon ? [`${r.beacon.network}:${r.beacon.round}:${r.beacon.signature}`] : []),
    ...(r.receipt === RECEIPT_V3 && r.pq ? [`ml-dsa-65:${r.pq.key_id}`] : []),
    ...(r.receipt === RECEIPT_V4 && r.pq ? [`ml-dsa-87:${r.pq.key_id}`] : [])].join('\n'));

/** SHA-256 of bytes or text, as lowercase hex. This is the fingerprint Moon signs. */
export async function fingerprint(data: ArrayBuffer | ArrayBufferView | Blob | string): Promise<string> {
  let buf: ArrayBuffer | ArrayBufferView;
  if (typeof data === 'string') buf = enc.encode(data);
  else if (typeof Blob !== 'undefined' && data instanceof Blob) buf = await data.arrayBuffer();
  else buf = data as ArrayBuffer | ArrayBufferView;
  const d = await crypto.subtle.digest('SHA-256', buf as BufferSource);
  return Array.from(new Uint8Array(d), (b) => b.toString(16).padStart(2, '0')).join('');
}

let keyCache: { at: number; keys: KeySet } | null = null;

/**
 * Moon's public keys, active and retired. Cache them and you never need the network again.
 * The list is fetched as a signed answer and checked against the keys pinned in this package,
 * so a forged HTTPS certificate can't slip in a fake key. Pass a URL (or unsigned: true) to fetch
 * a plain, unsigned list instead.
 */
export async function fetchKeys(url?: string, opts: { unsigned?: boolean } = {}): Promise<KeySet> {
  if (url === undefined && !opts.unsigned) {
    if (keyCache && Date.now() - keyCache.at < 600_000) return keyCache.keys;
    const b = await signedFetch<{ keys: { key_id: string; public_key: string }[] }>('/v1/keys');
    const keys = Object.fromEntries(b.keys.map((k) => [k.key_id, k.public_key]));
    keyCache = { at: Date.now(), keys };
    return keys;
  }
  const r = await fetch(url ?? KEYS_URL);
  if (!r.ok) throw new Error(`Could not fetch Moon keys (${r.status})`);
  const b = (await r.json()) as { keys: { key_id: string; public_key: string }[] };
  return Object.fromEntries(b.keys.map((k) => [k.key_id, k.public_key]));
}

export interface VerifyOptions {
  /** Known keys. Leave out to fetch them from Moon (as a signed answer, checked against the pinned keys). */
  keys?: KeySet;
  /** Also check the receipt is for this content (its fingerprint, or the bytes themselves). */
  content?: ArrayBuffer | ArrayBufferView | Blob | string;
  /** Or check against a fingerprint you already have. */
  sha256?: string;
  /** Beacon network to check v2 receipts against. Default: drand quicknet. */
  beaconChain?: BeaconChain;
}

/** Check a signed Moonmark receipt. Offline when you pass keys. */
export async function verify(receipt: unknown, opts: VerifyOptions = {}): Promise<VerifyResult> {
  const r = receipt as Partial<Receipt> | null;
  if (!r || typeof r !== 'object') return { valid: false, reason: 'not_a_receipt' };
  if ((r.receipt as string) === RECEIPT_V5) return verifyBatch(receipt as BatchReceipt, opts);
  if ((r.receipt as string) === RECEIPT_V6) return verifyV6(receipt as ReceiptV6, { ...opts, keys: opts.keys ?? await fetchKeys() }) as Promise<VerifyResult>;
  if (r.receipt !== RECEIPT_V1 && r.receipt !== RECEIPT_V2 && r.receipt !== RECEIPT_V3 && r.receipt !== RECEIPT_V4) return { valid: false, reason: 'unknown_version' };
  const hybrid = r.receipt === RECEIPT_V3 || r.receipt === RECEIPT_V4;
  const b = r.beacon;
  const beaconOk = !!b && typeof b === 'object' && b.network === 'drand-quicknet' && Number.isSafeInteger(b.round) && typeof b.signature === 'string';
  if (r.receipt === RECEIPT_V2 && !beaconOk) return { valid: false, reason: 'malformed' };
  if (hybrid && ((b !== undefined && !beaconOk) || !r.pq || r.pq.alg !== PQ_OF[r.receipt] || typeof r.pq.key_id !== 'string' || (r.pq.signature !== undefined && typeof r.pq.signature !== 'string')))
    return { valid: false, reason: 'malformed' };
  if (typeof r.sha256 !== 'string' || !HEX64.test(r.sha256) || typeof r.moonmark !== 'string' || typeof r.unix_ns !== 'string' ||
      !/^-?\d+$/.test(r.unix_ns) || typeof r.key_id !== 'string' || typeof r.signature !== 'string')
    return { valid: false, reason: 'malformed' };
  const keys = opts.keys ?? (await fetchKeys());
  const pk = keys[r.key_id];
  if (!pk) return { valid: false, reason: 'unknown_key' };
  let ok = false;
  const body = { receipt: r.receipt, sha256: r.sha256, moonmark: r.moonmark, unix_ns: r.unix_ns, key_id: r.key_id,
    ...(r.receipt !== RECEIPT_V1 && b ? { beacon: b } : {}),
    ...(hybrid ? { pq: { alg: PQ_OF[r.receipt], key_id: r.pq!.key_id } } : {}) } as Omit<Receipt, 'signature'>;
  try { ok = await verifyAsync(b64urlToBytes(r.signature), signedBytes(body), b64urlToBytes(pk)); } catch { ok = false; }
  if (!ok) return { valid: false, reason: 'bad_signature' };
  let post_quantum: boolean | undefined;
  if (hybrid) {
    post_quantum = false;
    if (r.pq!.signature !== undefined) {
      const ppk = keys[r.pq!.key_id];
      if (!ppk) return { valid: false, reason: 'unknown_key' };
      const alg = PQ_OF[r.receipt], pub = b64urlToBytes(ppk);
      const pqOk = pub.length === PQ_LEN[alg] && verifyPq(alg, b64urlToBytes(r.pq!.signature), signedBytes(body), pub);
      if (!pqOk) return { valid: false, reason: 'bad_pq_signature' };
      post_quantum = true;
    }
  }
  const ns = BigInt(r.unix_ns);
  let not_before: { unix_ns: bigint; round: number } | undefined;
  if (body.beacon) {
    if (!verifyBeacon(body.beacon, opts.beaconChain)) return { valid: false, reason: 'bad_beacon' };
    const nb = beaconRoundTime(body.beacon.round, opts.beaconChain);
    if (ns + SKEW_NS < nb) return { valid: false, reason: 'beacon_after_moment' };
    not_before = { unix_ns: nb, round: body.beacon.round };
  }
  if (formatMoonmark(toMoon(ns)) !== r.moonmark) return { valid: false, reason: 'moonmark_mismatch' };
  const want = opts.sha256 !== undefined ? opts.sha256.toLowerCase() : opts.content !== undefined ? await fingerprint(opts.content) : undefined;
  if (want !== undefined && want !== r.sha256) return { valid: false, reason: 'content_mismatch' };
  return { valid: true, moonmark: r.moonmark, unix_ns: ns, key_id: r.key_id, ...(not_before ? { not_before } : {}), ...(post_quantum !== undefined ? { post_quantum } : {}) };
}

/** Check a v5 batch receipt: the file is in the batch, the batch is what Moon signed, and Moon's signatures hold. */
async function verifyBatch(r: BatchReceipt, opts: VerifyOptions): Promise<VerifyResult> {
  const b = r.batch, s = r.sealed;
  if (typeof r.sha256 !== 'string' || !HEX64.test(r.sha256) || typeof r.moonmark !== 'string' || typeof r.unix_ns !== 'string' || !b || typeof b !== 'object' || !s || typeof s !== 'object')
    return { valid: false, reason: 'malformed' };
  if (typeof b.root !== 'string' || !HEX64.test(b.root) || !Number.isSafeInteger(b.size) || b.size < 1 || b.size > 2 ** 32 || !Number.isSafeInteger(b.index) || b.index < 0 || b.index >= b.size ||
      !Array.isArray(b.proof) || b.proof.length > 64 || !b.proof.every((p) => typeof p === 'string' && HEX64.test(p)))
    return { valid: false, reason: 'malformed' };
  if ((s.receipt as string) === RECEIPT_V5) return { valid: false, reason: 'malformed' };
  if (s.moonmark !== r.moonmark || s.unix_ns !== r.unix_ns) return { valid: false, reason: 'moonmark_mismatch' };
  if (!verifyInclusion(fileLeaf(r.sha256), b.index, b.size, b.proof, b.root) || s.sha256 !== batchCommitment(b.root, b.size)) return { valid: false, reason: 'not_in_batch' };
  const out = await verify(s, { keys: opts.keys, beaconChain: opts.beaconChain });
  if (!out.valid) return out;
  const want = opts.sha256 !== undefined ? opts.sha256.toLowerCase() : opts.content !== undefined ? await fingerprint(opts.content) : undefined;
  if (want !== undefined && want !== r.sha256) return { valid: false, reason: 'content_mismatch' };
  return { ...out, batch: { root: b.root, size: b.size, index: b.index } };
}
