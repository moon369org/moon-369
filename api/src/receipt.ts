// Signed Moonmarks: a receipt that says "Moon saw this SHA-256 fingerprint at this exact moment".
// Anyone can verify a receipt offline with Moon's public keys.
//
// Versions (the method can change without breaking old receipts; every version stays verifiable):
//   moonmark-receipt/1  Ed25519
//   moonmark-receipt/2  Ed25519 + drand beacon (proves the receipt wasn't signed earlier)
//   moonmark-receipt/3  hybrid: Ed25519 AND ML-DSA-65 (post-quantum, FIPS 204) over the same bytes,
//                       beacon when available. A full v3 receipt needs both signatures to check out,
//                       so it can't be forged unless both algorithms are broken.
//   moonmark-receipt/4  the same with ML-DSA-87 (FIPS 204 level 5, the parameter set NSA's CNSA 2.0 requires).
import { leafHash, fromHex, verifyInclusion } from './merkle.js';
import { createHash, createPrivateKey, createPublicKey, sign, verify, type KeyObject } from 'node:crypto';
import { ml_dsa65, ml_dsa87 } from '@noble/post-quantum/ml-dsa.js';
import { verifyBeacon, roundTimeNs, BEACON_NETWORK, QUICKNET, type Beacon, type Chain } from './beacon.js';

export const RECEIPT_V1 = 'moonmark-receipt/1';
export const RECEIPT_V2 = 'moonmark-receipt/2';
export const RECEIPT_V3 = 'moonmark-receipt/3';
export const RECEIPT_V4 = 'moonmark-receipt/4';
/**
 * v5: a batch receipt. Moon signs one v4 receipt over a batch commitment (a Merkle root of many
 * fingerprints and the batch size); each file's v5 receipt carries that signed receipt and a short
 * inclusion proof. One signature covers millions of files.
 */
export const RECEIPT_V5 = 'moonmark-receipt/5';
export const BATCH_V1 = 'moon-batch/1';
export const RECEIPT_VERSIONS = [RECEIPT_V1, RECEIPT_V2, RECEIPT_V3, RECEIPT_V4] as const;
/** Every version /v1/verify accepts. */
export const RECEIPTS_ACCEPTED = [...RECEIPT_VERSIONS, RECEIPT_V5] as const;
/** Largest batch Moon signs: 2^32 files. A proof is then at most 32 hashes. */
export const MAX_BATCH = 2 ** 32;
export const RECEIPT_VERSION = RECEIPT_V4;
/** v3's post-quantum algorithm. */
export const PQ_ALG = 'ML-DSA-65';
/** v4's post-quantum algorithm (CNSA 2.0). */
export const PQ_ALG_87 = 'ML-DSA-87';
export type PqAlg = typeof PQ_ALG | typeof PQ_ALG_87;
/** Which post-quantum algorithm each hybrid version uses. */
export const PQ_OF: Record<string, PqAlg> = { [RECEIPT_V3]: PQ_ALG, [RECEIPT_V4]: PQ_ALG_87 };
/** Raw public key sizes: Ed25519 32, ML-DSA-65 1,952, ML-DSA-87 2,592 bytes. */
export const PUB_LEN: Record<'Ed25519' | PqAlg, number> = { 'Ed25519': 32, [PQ_ALG]: 1952, [PQ_ALG_87]: 2592 };
/** The algorithm of a published public key, from its length. */
export const algOfKey = (b64url: string): 'Ed25519' | PqAlg | 'SLH-DSA-SHA2-256s' | null => {
  const n = Buffer.from(b64url, 'base64url').length;
  return n === 32 ? 'Ed25519' : n === 1952 ? PQ_ALG : n === 2592 ? PQ_ALG_87 : n === 64 ? 'SLH-DSA-SHA2-256s' : null;
};
const mldsa = (alg: string | undefined) => (alg === PQ_ALG_87 ? ml_dsa87 : ml_dsa65);
/** Check an ML-DSA signature with the parameter set its algorithm names. */
export function verifyPq(alg: string | undefined, sig: Uint8Array, msg: Uint8Array, pub: Uint8Array): boolean {
  try { return mldsa(alg).verify(sig, msg, pub); } catch { return false; }
}
/** How far Moon's clock may sit behind a beacon's nominal time and still count. */
export const BEACON_SKEW_NS = 10_000_000_000n;

export interface PqPart { alg: PqAlg; key_id: string; signature?: string }

export interface Receipt {
  receipt: (typeof RECEIPT_VERSIONS)[number];
  sha256: string;      // lowercase hex fingerprint of the signed content
  moonmark: string;    // YEAR.MM.DD HH:MM:SS.NNNNNNNNN
  unix_ns: string;     // the same moment as Unix nanoseconds
  key_id: string;      // which Moon Ed25519 key signed it
  beacon?: Beacon;     // v2 (required), v3 (when available): the latest drand round Moon had seen
  pq?: PqPart;         // v3, v4: the post-quantum signature
  signature: string;   // base64url Ed25519 signature over signedBytes(...)
}

export interface BatchPart { root: string; size: number; index: number; proof: string[] }
/** One file's receipt from a batch. `sealed` is the v4 receipt Moon signed over the batch commitment. */
export interface BatchReceipt {
  receipt: typeof RECEIPT_V5;
  sha256: string;      // this file's fingerprint
  moonmark: string;    // the same moment as sealed.moonmark
  unix_ns: string;     // the same moment as sealed.unix_ns
  batch: BatchPart;
  sealed: Receipt;
}

export interface PublicKeyInfo { key_id: string; alg: 'Ed25519' | PqAlg; public_key: string; status: 'active' | 'retired' }

const HEX64 = /^[0-9a-f]{64}$/;
export const isSha256Hex = (s: unknown): s is string => typeof s === 'string' && HEX64.test(s);

/**
 * The exact bytes that are signed. One field per line, fixed order:
 * receipt, "sha256:" + hex, moonmark, unix_ns, key_id,
 * then the beacon line "drand-quicknet:<round>:<signature>" (v2 always, v3 when present),
 * then for v3 "ml-dsa-65:<pq key_id>", for v4 "ml-dsa-87:<pq key_id>". Both signatures sign these same bytes.
 */
export function signedBytes(r: Omit<Receipt, 'signature'>): Buffer {
  const lines = [r.receipt, 'sha256:' + r.sha256, r.moonmark, r.unix_ns, r.key_id];
  if (r.beacon && r.receipt !== RECEIPT_V1) lines.push(`${r.beacon.network}:${r.beacon.round}:${r.beacon.signature}`);
  if (r.receipt === RECEIPT_V3) lines.push(`ml-dsa-65:${r.pq!.key_id}`);
  if (r.receipt === RECEIPT_V4) lines.push(`ml-dsa-87:${r.pq!.key_id}`);
  return Buffer.from(lines.join('\n'), 'utf8');
}

/** The fingerprint Moon signs for a batch: SHA-256 of "moon-batch/1", "root:<hex>", "size:<n>" joined by newlines. */
export const batchCommitment = (root: string, size: number): string =>
  createHash('sha256').update([BATCH_V1, 'root:' + root, 'size:' + size].join('\n'), 'utf8').digest('hex');

/** Turn Moon's receipt for a batch into one file's v5 receipt. */
export const batchReceipt = (sealed: Receipt, sha256: string, batch: BatchPart): BatchReceipt =>
  ({ receipt: RECEIPT_V5, sha256, moonmark: sealed.moonmark, unix_ns: sealed.unix_ns, batch, sealed });

const rawPublic = (k: KeyObject) => Buffer.from(k.export({ format: 'jwk' }).x as string, 'base64url');
const sha16 = (b: Uint8Array) => createHash('sha256').update(b).digest('hex').slice(0, 16);

/** Key id: first 16 hex chars of SHA-256 over the raw public key (32 bytes Ed25519, 1,952 ML-DSA-65, 2,592 ML-DSA-87). */
export const keyIdOf = (pub: KeyObject) => sha16(rawPublic(pub));

/** Load a private key from env: PEM, or base64 of PKCS8 DER. */
export function loadPrivateKey(v: string): KeyObject {
  const s = v.trim();
  const k = s.includes('BEGIN') ? createPrivateKey(s) : createPrivateKey({ key: Buffer.from(s, 'base64'), format: 'der', type: 'pkcs8' });
  if (k.asymmetricKeyType !== 'ed25519') throw new Error('Signing key must be Ed25519');
  return k;
}

/** Load a public key from its raw 32 bytes, base64url (as published at /v1/keys). */
export function publicKeyFromRaw(b64url: string): KeyObject {
  return createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: b64url }, format: 'jwk' });
}

/** One signing key: where it lives (this process or a hardware key service) is its own business. */
export interface KeySigner {
  readonly keyId: string;
  info(): PublicKeyInfo;
  /** base64url signature over the bytes. */
  sign(bytes: Uint8Array): string | Promise<string>;
}

/** An Ed25519 key held in this process (MOON_SIGNING_KEY). */
export class LocalEd25519 implements KeySigner {
  readonly pub: KeyObject; readonly keyId: string;
  constructor(private readonly priv: KeyObject) { this.pub = createPublicKey(priv); this.keyId = keyIdOf(this.pub); }
  info(): PublicKeyInfo { return { key_id: this.keyId, alg: 'Ed25519', public_key: rawPublic(this.pub).toString('base64url'), status: 'active' }; }
  sign(bytes: Uint8Array): string { return sign(null, bytes, this.priv).toString('base64url'); }
}

/** An ML-DSA-65 key held in this process (MOON_PQ_KEY, a 32-byte seed). */
export class PqSigner implements KeySigner {
  readonly keyId: string; private readonly pub: Uint8Array; private readonly sec: Uint8Array;
  constructor(seed: Uint8Array) {
    if (seed.length !== 32) throw new Error('ML-DSA seed must be 32 bytes');
    const k = ml_dsa65.keygen(seed); this.pub = k.publicKey; this.sec = k.secretKey; this.keyId = sha16(this.pub);
  }
  static fromEnv(v: string) { return new PqSigner(new Uint8Array(Buffer.from(v.trim(), 'base64'))); }
  info(): PublicKeyInfo { return { key_id: this.keyId, alg: PQ_ALG, public_key: Buffer.from(this.pub).toString('base64url'), status: 'active' }; }
  sign(msg: Uint8Array): string { return Buffer.from(ml_dsa65.sign(msg, this.sec)).toString('base64url'); }
}

/** Moon's signer: an Ed25519 key and a post-quantum key (ML-DSA-65 for v3 receipts, ML-DSA-87 for v4). Either may live in a hardware key service. */
export class Signer {
  readonly keyId: string; readonly ed: KeySigner;
  constructor(ed: KeySigner | KeyObject, readonly pq?: KeySigner) {
    this.ed = (ed as KeySigner).sign && (ed as KeySigner).info ? (ed as KeySigner) : new LocalEd25519(ed as KeyObject);
    this.keyId = this.ed.keyId;
  }
  info(): PublicKeyInfo { return this.ed.info(); }
  /** Sign arbitrary bytes with every key Moon holds (tides, checkpoints, evidence, passes, registrations). */
  get pqAlg(): PqAlg | undefined { return this.pq ? (this.pq.info().alg as PqAlg) : undefined; }
  async signBytes(bytes: Uint8Array): Promise<{ key_id: string; signature: string; pq?: { alg: PqAlg; key_id: string; signature: string } }> {
    const [ed, pq] = await Promise.all([this.ed.sign(bytes), this.pq ? this.pq.sign(bytes) : null]);
    return { key_id: this.keyId, signature: ed, ...(this.pq && pq ? { pq: { alg: this.pqAlg!, key_id: this.pq.keyId, signature: pq } } : {}) };
  }
  async sign(sha256: string, moonmark: string, unixNs: bigint, beacon?: Beacon | null): Promise<Receipt> {
    const base = { sha256, moonmark, unix_ns: unixNs.toString(), key_id: this.keyId };
    if (this.pq) {
      const alg = this.pqAlg!;
      const body = { receipt: alg === PQ_ALG_87 ? RECEIPT_V4 : RECEIPT_V3, ...base, ...(beacon ? { beacon } : {}), pq: { alg, key_id: this.pq.keyId } } as Omit<Receipt, 'signature'>;
      const bytes = signedBytes(body);
      const [ed, pq] = await Promise.all([this.ed.sign(bytes), this.pq.sign(bytes)]);
      return { ...body, pq: { ...body.pq!, signature: pq }, signature: ed };
    }
    const body = (beacon ? { receipt: RECEIPT_V2, ...base, beacon } : { receipt: RECEIPT_V1, ...base }) as Omit<Receipt, 'signature'>;
    return { ...body, signature: await this.ed.sign(signedBytes(body)) };
  }
}

export type VerifyOut = {
  valid: boolean; reason?: string; not_before_unix_ns?: string; beacon_round?: number;
  /** v5: where this file sits in its batch. */
  batch?: { root: string; size: number; index: number };
  /** v3, v4: true when the post-quantum signature was present and checked. A v3 receipt without it (as in a short link) is checked with Ed25519 only. */
  post_quantum?: boolean;
};

/** Check an Ed25519 signature (and, when present, the ML-DSA one) over bytes. Both must hold. */
export function verifySignedBytes(bytes: Uint8Array, sig: { key_id: string; signature: string; pq?: { alg?: string; key_id: string; signature: string } }, keys: Record<string, string>): boolean {
  const pk = keys[sig.key_id]; if (!pk) return false;
  try { if (!verify(null, bytes, publicKeyFromRaw(pk), Buffer.from(sig.signature, 'base64url'))) return false; } catch { return false; }
  if (!sig.pq) return true;
  const ppk = keys[sig.pq.key_id]; if (!ppk) return false;
  return verifyPq(sig.pq.alg, new Uint8Array(Buffer.from(sig.pq.signature, 'base64url')), bytes, new Uint8Array(Buffer.from(ppk, 'base64url')));
}

/** Verify a receipt against known public keys (key_id -> base64url raw key; Ed25519 or ML-DSA). Pure and offline. */
export function verifyReceipt(r: unknown, keys: Record<string, string>, chain: Chain = QUICKNET): VerifyOut {
  const x = r as Partial<Receipt> | null;
  if (!x || typeof x !== 'object') return { valid: false, reason: 'not_a_receipt' };
  if ((x.receipt as string) === RECEIPT_V5) return verifyBatchReceipt(r as BatchReceipt, keys, chain);
  if (!RECEIPT_VERSIONS.includes(x.receipt as never)) return { valid: false, reason: 'unknown_version' };
  if (!isSha256Hex(x.sha256) || typeof x.moonmark !== 'string' || typeof x.unix_ns !== 'string' || !/^-?\d+$/.test(x.unix_ns) || typeof x.key_id !== 'string' || typeof x.signature !== 'string')
    return { valid: false, reason: 'malformed' };
  const b = x.beacon;
  const beaconOk = (v: unknown): v is Beacon => !!v && typeof v === 'object' && (v as Beacon).network === BEACON_NETWORK && Number.isSafeInteger((v as Beacon).round) && typeof (v as Beacon).signature === 'string';
  if (x.receipt === RECEIPT_V2 && !beaconOk(b)) return { valid: false, reason: 'malformed' };
  const hybrid = x.receipt === RECEIPT_V3 || x.receipt === RECEIPT_V4;
  if (hybrid) {
    if (b !== undefined && !beaconOk(b)) return { valid: false, reason: 'malformed' };
    if (!x.pq || x.pq.alg !== PQ_OF[x.receipt!] || typeof x.pq.key_id !== 'string' || (x.pq.signature !== undefined && typeof x.pq.signature !== 'string')) return { valid: false, reason: 'malformed' };
  }
  const pk = keys[x.key_id];
  if (!pk) return { valid: false, reason: 'unknown_key' };
  const body = {
    receipt: x.receipt, sha256: x.sha256, moonmark: x.moonmark, unix_ns: x.unix_ns, key_id: x.key_id,
    ...(x.receipt !== RECEIPT_V1 && b ? { beacon: b } : {}),
    ...(hybrid ? { pq: { alg: PQ_OF[x.receipt!], key_id: x.pq!.key_id } } : {}),
  } as Omit<Receipt, 'signature'>;
  const bytes = signedBytes(body);
  try {
    if (!verify(null, bytes, publicKeyFromRaw(pk), Buffer.from(x.signature, 'base64url'))) return { valid: false, reason: 'bad_signature' };
  } catch { return { valid: false, reason: 'bad_signature' }; }
  let post_quantum: boolean | undefined;
  if (hybrid) {
    post_quantum = false;
    if (x.pq!.signature !== undefined) {
      const ppk = keys[x.pq!.key_id];
      if (!ppk) return { valid: false, reason: 'unknown_key' };
      if (algOfKey(ppk) !== PQ_OF[x.receipt!]) return { valid: false, reason: 'bad_pq_signature' };
      const ok = verifyPq(PQ_OF[x.receipt!], new Uint8Array(Buffer.from(x.pq!.signature, 'base64url')), new Uint8Array(bytes), new Uint8Array(Buffer.from(ppk, 'base64url')));
      if (!ok) return { valid: false, reason: 'bad_pq_signature' };
      post_quantum = true;
    }
  }
  const pqOut = post_quantum === undefined ? {} : { post_quantum };
  if (!body.beacon) return { valid: true, ...pqOut };
  if (!verifyBeacon(body.beacon, chain)) return { valid: false, reason: 'bad_beacon' };
  const nb = roundTimeNs(body.beacon.round, chain);
  if (BigInt(x.unix_ns) + BEACON_SKEW_NS < nb) return { valid: false, reason: 'beacon_after_moment' };
  return { valid: true, not_before_unix_ns: nb.toString(), beacon_round: body.beacon.round, ...pqOut };
}

/** Check a v5 batch receipt: the file is in the batch, the batch is what Moon signed, and Moon's signatures hold. */
export function verifyBatchReceipt(r: BatchReceipt, keys: Record<string, string>, chain: Chain = QUICKNET): VerifyOut {
  const b = r.batch, s = r.sealed;
  if (!isSha256Hex(r.sha256) || typeof r.moonmark !== 'string' || typeof r.unix_ns !== 'string' || !b || typeof b !== 'object' || !s || typeof s !== 'object')
    return { valid: false, reason: 'malformed' };
  if (!isSha256Hex(b.root) || !Number.isSafeInteger(b.size) || b.size < 1 || b.size > MAX_BATCH || !Number.isSafeInteger(b.index) || b.index < 0 || b.index >= b.size ||
      !Array.isArray(b.proof) || b.proof.length > 64 || !b.proof.every(isSha256Hex))
    return { valid: false, reason: 'malformed' };
  if ((s.receipt as string) === RECEIPT_V5) return { valid: false, reason: 'malformed' };
  if (s.moonmark !== r.moonmark || s.unix_ns !== r.unix_ns) return { valid: false, reason: 'moonmark_mismatch' };
  if (!verifyInclusion(leafHash(fromHex(r.sha256)), b.index, b.size, b.proof, b.root)) return { valid: false, reason: 'not_in_batch' };
  if (s.sha256 !== batchCommitment(b.root, b.size)) return { valid: false, reason: 'not_in_batch' };
  const out = verifyReceipt(s, keys, chain);
  return out.valid ? { ...out, batch: { root: b.root, size: b.size, index: b.index } } : out;
}
