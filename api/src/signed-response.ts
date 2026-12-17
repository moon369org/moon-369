/**
 * Signed responses: Moon's answers carry Moon's own signatures, so they can be trusted even if
 * HTTPS can't (a forged certificate, a compromised proxy, a broken RSA).
 *
 * Ask for one with ?signed=1 or "Accept: application/moon-signed+json". The JSON answer comes back
 * wrapped in an envelope signed with the same keys as receipts (Ed25519 + ML-DSA). The signature
 * covers the request (method, path and query, a hash of the request body), the status, a hash of
 * the exact body text and the time. Put a random nonce in the query and a replayed answer can't
 * pass for a fresh one.
 *
 * Signed bytes, one per line (UTF-8):
 *   moon-response/1
 *   <METHOD>
 *   <path and query, as sent>
 *   request-sha256:<hex>          (SHA-256 of the request body; of nothing for GET)
 *   status:<code>
 *   body-sha256:<hex>             (SHA-256 of the body text in the envelope)
 *   unix_ns:<when Moon signed>
 *   key:<Ed25519 key_id>
 *   <ml-dsa-65|ml-dsa-87>:<post-quantum key_id>
 *
 * Key endorsements let clients that pin Moon's keys follow a key change without trusting HTTPS:
 * the old keys sign a statement naming the new ones.
 *   moon-key-endorsement/1
 *   unix_ns:<when>
 *   key:<alg>:<key_id>:<public key, base64url>     (one line per endorsed key)
 *   by:<Ed25519 key_id>
 *   <ml-dsa-65|ml-dsa-87>:<post-quantum key_id>
 */
import { createHash } from 'node:crypto';
import type { PqAlg, PublicKeyInfo, Signer } from './receipt.js';

export const RESPONSE_V1 = 'moon-response/1';
export const ENDORSEMENT_V1 = 'moon-key-endorsement/1';
export const SIGNED_TYPE = 'application/moon-signed+json';

export interface SigPart { key_id: string; signature: string; pq: { alg: PqAlg; key_id: string; signature: string } }

export interface SignedResponse extends SigPart {
  moon_response: typeof RESPONSE_V1;
  request: { method: string; path: string; sha256: string };
  status: number;
  unix_ns: string;
  /** The answer, exactly as signed: parse it with JSON.parse. */
  body: string;
  endorsements?: KeyEndorsement[];
}

export interface KeyEndorsement {
  endorsement: typeof ENDORSEMENT_V1;
  unix_ns: string;
  keys: { key_id: string; alg: PublicKeyInfo['alg'] | 'SLH-DSA-SHA2-256s'; public_key: string }[];
  by: SigPart;
}

const hex = (b: Uint8Array | string) => createHash('sha256').update(b).digest('hex');
const pqLine = (p: { alg: string; key_id: string }) => `${p.alg.toLowerCase()}:${p.key_id}`;

export function responseBytes(r: Omit<SignedResponse, 'signature' | 'pq' | 'endorsements' | 'body'> & { body_sha256: string; pq: { alg: string; key_id: string } }): Buffer {
  return Buffer.from([RESPONSE_V1, r.request.method, r.request.path, 'request-sha256:' + r.request.sha256, 'status:' + r.status, 'body-sha256:' + r.body_sha256, 'unix_ns:' + r.unix_ns, 'key:' + r.key_id, pqLine(r.pq)].join('\n'), 'utf8');
}

export function endorsementBytes(e: { unix_ns: string; keys: KeyEndorsement['keys']; by: { key_id: string; pq: { alg: string; key_id: string } } }): Buffer {
  return Buffer.from([ENDORSEMENT_V1, 'unix_ns:' + e.unix_ns, ...e.keys.map((k) => `key:${k.alg}:${k.key_id}:${k.public_key}`), 'by:' + e.by.key_id, pqLine(e.by.pq)].join('\n'), 'utf8');
}

/** Wrap an answer in a signed envelope. Needs a hybrid signer (both keys). */
export async function signResponse(signer: Signer, req: { method: string; path: string; body: Uint8Array }, status: number, body: string, unixNs: bigint, endorsements: KeyEndorsement[] = []): Promise<SignedResponse> {
  if (!signer.pq) throw new Error('signed responses need both signing keys');
  const pqInfo = signer.pq.info();
  const base = { moon_response: RESPONSE_V1 as typeof RESPONSE_V1, request: { method: req.method, path: req.path, sha256: hex(req.body) }, status, unix_ns: unixNs.toString(), key_id: signer.keyId };
  const bytes = responseBytes({ ...base, body_sha256: hex(body), pq: { alg: pqInfo.alg, key_id: pqInfo.key_id } });
  const s = await signer.signBytes(bytes);
  if (!s.pq) throw new Error('post-quantum signature missing');
  return { ...base, body, signature: s.signature, pq: s.pq, ...(endorsements.length ? { endorsements } : {}) };
}

/** Old keys vouch for new ones (run once, with the old keys, before they are retired). */
export async function endorseKeys(oldSigner: Signer, keys: KeyEndorsement['keys'], unixNs: bigint): Promise<KeyEndorsement> {
  if (!oldSigner.pq) throw new Error('endorsements need both signing keys');
  const pqInfo = oldSigner.pq.info();
  const bytes = endorsementBytes({ unix_ns: unixNs.toString(), keys, by: { key_id: oldSigner.keyId, pq: { alg: pqInfo.alg, key_id: pqInfo.key_id } } });
  const s = await oldSigner.signBytes(bytes);
  return { endorsement: ENDORSEMENT_V1, unix_ns: unixNs.toString(), keys, by: { key_id: s.key_id, signature: s.signature, pq: s.pq! } };
}
