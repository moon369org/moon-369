/**
 * Signed responses: check that an answer really came from Moon, without trusting HTTPS.
 *
 * Moon signs the answer, the request it answers and the time with the same keys as receipts
 * (Ed25519 + ML-DSA). This package ships with Moon's keys pinned, and follows key endorsements
 * (old keys vouching for new ones), so a forged certificate or a tampered proxy can't fake an
 * answer: it would need Moon's private keys.
 */
import { verifyAsync } from '@noble/ed25519';
import { sha256 } from '@noble/hashes/sha2.js';
import { b64urlToBytes, verifyPq, type KeySet } from './receipt.js';

export const RESPONSE_V1 = 'moon-response/1';
export const ENDORSEMENT_V1 = 'moon-key-endorsement/1';
export const API_BASE = 'https://api.moon369.org';

/**
 * Moon's signing keys, pinned (public halves). Ed25519 8efd3211b23533ed and ML-DSA-65 ba9ac6c331f7528a,
 * Moon's first keys. Keys that replace them are trusted when these keys endorse them.
 */
export const PINNED_KEYS: KeySet = {
  '8efd3211b23533ed': '5jDbxW9WcpFMgLIjmu0QKtaDpzHzh1MqcNFCR3levJ0',
  'ba9ac6c331f7528a': 'C9HyKsElg5WRdsklb63kzefr9dF3OyiTauXddqiXMquEbhfrYCcq7ctD64C0oKXKFG04GGry2Tfw43SiBwLYWK4DRDygLaJ28nKwGk5azRXQkSW9Z9f1T8FB-kP9V5J7pSRnAvRhT8NENu37PR4ndz4wn5cssS3RgbmI1_vCz5uKAYskpOmnYkjqhMdN0r737a_NBi73XZkU_Z0UHPn91KZw3ehVvwZ63IsejYOiX_PsrE4nYeg4dbMwQImCY-cmy7UF5c-gyY-pNoTKv2XEq3a6VWVcZ10Wm_YcAUQm7Zw2BmV0RqoQTKp9_MQuNwJVykjOagd1lfyQl35HgEZ3jzsxACm8kAM8KTuYhS-N4aIk-uwivknrgg0wnhcPnJ__bN2PBED4Miz0lwcBjhkNwp7Dc6pwWUJBgtxkbickMYUqGEw_nA-cct97dmL_mAJX0ZU1oC5qk_f7AtUEls7px3rUK4ZPJq83U_DfArqs21_dnaJmLbc0vfoQfB1ThuVG4iIp8kvYDZU_n4elJsB9YSOx22sRyoQdMI6kb1dE2F1nRVek-mVR1Iy8b0PqKpiu1IDY-JKWyPR2vtCsOeKEfTC4yviRAhf5gFLqKDThvnk8_M5yeLVgUZ6I8bZZZScbwfCViZGCMidD_cF9RGUn8z5dVxi9xA1dN8xJxOBZheLqi38XJqeVxRVPxJQ74B9-GJzAwH4Vplr2PlSKa7-Pbnb-XRVPUOCihmPFL6WEZtsImYn3naMkBGfkJYHYMLFOlo0GRdc_YcLg6BrjOkJy9G7Gxyb0pZN5xPe79ZV5pzsavLpXWnEDKVhDB5FDvGnTO664cNXkACoAudU45f1Me1qZYDxwvuQmHAAHHvzagxmkonMi5ohvBQoOzMIotM0iO61Mg-3T6bdGtCT5EsWk9ml1Nd-dlmqt8h3hGBo78v8QsYfI1P7-QKkrNTs6HZw4piq0adLxr1gAW-wIKkMXAfF-Z-736YAncNwMOTxvJ4_AfrD1zf3__Ukd4EIyhO6ov93WOjfjGhhyDyco7PqJWkCcDDYRdnws_8e-JHMYU06SAC5HCnZhYr3ROysgH2I-u_N1PAMuzt4vcng_h246xAxrnNc39GqHt2agkDHYISoE7yTOKWKSNbQMHtqc94fHEKks5O_FyESK1mdm0pUFE1XY9B7JbYeis5n0164NfIWeaLHx8ZwD-ykLB-ti9RI6290b7vIH3DI5662zjMAg2_g05S7nzUTVQ7MZAePTZSk56rwV9Kp5LAA9iDHassGMLky5q1pCbZG5mPM3b3sd9TiS1oRoTTm_3frPzmYjh8BAgSkAJYOW2wMC5SxEf68pKjlIGNHXrabfaPHfgPpaJgJbiOLqBdKEyirGW8tSxjBS6CtiB-UqrIVLdLVt_yEDPaLK8YIF_4WkkVC3Lf2OUHiUSvZqWnHi_PVxMOaaJXr4CPAR0vNVnTRPwsDX5yjf0e8bfJSlYG79CXxmZHUWS4oiR-jCefNf62rcpdAqZo-1zaGDRHieEdkEQkFSwYyYcYosR01a1ZGDIQglPzLh2Vqm5_KwgZ66UKQ4wiB4yKLHy45O96vs1PeZaQtjagQbk-Vdautl_yLxsDD9iLZCJDIyVkz3E5TzA8jUbg_PsKa-orcVEgmVrSrFZ_MfBJCoNSnusRphrr8OCRTX1hqjM6K6DqisXwQWDrDb7aTcoXSgvdcHCGwJmOTqoXfOcKDRyQ1Yez0WBjiMjYE2LSW6fYk3e9J4rYrEK7_ud3B7Xmiv-zMrwnwo3WHenc33qo8p5qsIW2sPMscezIIRXZPqYVRbJHAQTX8W6fVkEECm2JLYrizDMenfL3ksNQ3oExe2nbRAWXd-YZWFEZPu85HoYOcju8mCWpyIZRp4RJ2KDY8t4SdqMoUFpOw8LuWdwnBVYA7H-StHQ8xSeP2kJ9lpSI_HQt8bx4JUl8YDNHfZNkqmQTuMxnZLM68CuboCxX-OFahZrDvJbPrBTsqDqxLwSYNnl_ccWX440YkIZXg8WpMArM0b8w04q3N94ABkMxy7WhjCT-z41tY9k7DKQLmPTqziizC-OfLu7WZYajyw1k6GRId2xK2nHO9E6Ay4PH7OIT8RgrNgbsHc8QLwLa3DNVVw2ZVvL4_TnmUCXclH-cO8pLdgym5KCMKg-bpxMPqxTG1B-bcN73FhoNayIsj0kS-wLGbFDpLt7MfxWevUvSEk2bo7pqLWATbblzdv_NVLyI5Uj-8hnMxdoA29_a2NIF7183Yv0vjo9dNPBM5U8PQjZfIMiZciLrpJTITBKgkL_nIqyNlVZAr0_bAmNSmjIJogE81FExgz_xXxxOlxOXURTh0ITkKbrsbH45RpOq9Gi2FlGkTUHOggR_MClx7pZIjkP2_BZi36lffxtCOzDW2EDE-Av5Hk6heyYPJTfHLnWu7ls4Y1wqxt4QxtF9Cr25MyagmUhROjGCNp5j45OuSt3Ixdwb2kjMTDd1TY5IPi4K3f9nJ2uYp6FO3unUV41lAq1J24o4RZ7SxeN2psUPwDfm6l2Hi_joR8u4MfO_vZS-A13cijGIpOuAnk9H-rqJSFcOVJ0lUB7vbXj8RygNE',
};

export interface SigPart { key_id: string; signature: string; pq: { alg: string; key_id: string; signature: string } }
export interface KeyEndorsement { endorsement: typeof ENDORSEMENT_V1; unix_ns: string; keys: { key_id: string; alg: string; public_key: string }[]; by: SigPart }
export interface SignedResponse extends SigPart {
  moon_response: typeof RESPONSE_V1;
  request: { method: string; path: string; sha256: string };
  status: number; unix_ns: string; body: string;
  endorsements?: KeyEndorsement[];
}

export type SignedCheck =
  | { valid: true; body: unknown; status: number; unix_ns: bigint; key_id: string; pq_key_id: string }
  | { valid: false; reason: 'not_signed' | 'malformed' | 'untrusted_key' | 'bad_signature' | 'wrong_request' | 'stale' };

const enc = new TextEncoder();
const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
const sha = (b: Uint8Array | string) => hex(sha256(typeof b === 'string' ? enc.encode(b) : b));
const PQ_LEN: Record<string, number> = { 'ML-DSA-65': 1952, 'ML-DSA-87': 2592 };
const algOf = (pub: string) => { const n = b64urlToBytes(pub).length; return n === 32 ? 'Ed25519' : n === 1952 ? 'ML-DSA-65' : n === 2592 ? 'ML-DSA-87' : n === 64 ? 'SLH-DSA-SHA2-256s' : null; };

/** Both signatures over bytes, with keys from the trusted set only. */
async function bothOk(bytes: Uint8Array, s: SigPart, trusted: KeySet): Promise<boolean> {
  const ed = trusted[s.key_id], pq = trusted[s.pq?.key_id];
  if (!ed || !pq || algOf(ed) !== 'Ed25519' || algOf(pq) !== s.pq.alg || !PQ_LEN[s.pq.alg]) return false;
  let ok = false;
  try { ok = await verifyAsync(b64urlToBytes(s.signature), bytes, b64urlToBytes(ed)); } catch { ok = false; }
  return ok && verifyPq(s.pq.alg, b64urlToBytes(s.pq.signature), bytes, b64urlToBytes(pq));
}

/** The pinned keys plus every key they endorse, directly or through a chain of endorsements. */
export async function trustedKeys(endorsements: KeyEndorsement[] = [], pinned: KeySet = PINNED_KEYS): Promise<KeySet> {
  const trusted: KeySet = { ...pinned };
  let grew = true;
  while (grew) {
    grew = false;
    for (const e of endorsements) {
      if (!e || e.endorsement !== ENDORSEMENT_V1 || !Array.isArray(e.keys) || !e.by?.pq) continue;
      if (e.keys.every((k) => trusted[k.key_id] === k.public_key)) continue;
      const okKeys = e.keys.every((k) => typeof k.public_key === 'string' && algOf(k.public_key) === k.alg && sha(b64urlToBytes(k.public_key)).slice(0, 16) === k.key_id);
      if (!okKeys) continue;
      const bytes = enc.encode([ENDORSEMENT_V1, 'unix_ns:' + e.unix_ns, ...e.keys.map((k) => `key:${k.alg}:${k.key_id}:${k.public_key}`), 'by:' + e.by.key_id, `${e.by.pq.alg.toLowerCase()}:${e.by.pq.key_id}`].join('\n'));
      if (!(await bothOk(bytes, e.by, trusted))) continue;
      for (const k of e.keys) trusted[k.key_id] = k.public_key;
      grew = true;
    }
  }
  return trusted;
}

export interface CheckOptions {
  /** The request you sent: method, path with query exactly as sent, and its body (for POST). */
  method: string; path: string; requestBody?: string | Uint8Array;
  /** Keys to trust before endorsements. Default: the pinned keys. */
  pinned?: KeySet;
  /** Reject answers signed longer ago than this. Default 5 minutes; 0 turns it off. */
  maxAgeMs?: number;
  now?: number;
}

/** Check a signed answer offline. */
export async function checkSignedResponse(envelope: unknown, o: CheckOptions): Promise<SignedCheck> {
  const r = envelope as Partial<SignedResponse> | null;
  if (!r || typeof r !== 'object' || r.moon_response !== RESPONSE_V1) return { valid: false, reason: 'not_signed' };
  if (!r.request || typeof r.body !== 'string' || typeof r.unix_ns !== 'string' || !/^\d+$/.test(r.unix_ns) || typeof r.status !== 'number' || typeof r.key_id !== 'string' || typeof r.signature !== 'string' || !r.pq || typeof r.pq.signature !== 'string')
    return { valid: false, reason: 'malformed' };
  const reqSha = sha(o.requestBody ?? new Uint8Array(0));
  if (r.request.method !== o.method.toUpperCase() || r.request.path !== o.path || r.request.sha256 !== reqSha) return { valid: false, reason: 'wrong_request' };
  const trusted = await trustedKeys(r.endorsements ?? [], o.pinned ?? PINNED_KEYS);
  if (!trusted[r.key_id] || !trusted[r.pq.key_id]) return { valid: false, reason: 'untrusted_key' };
  const bytes = enc.encode([RESPONSE_V1, r.request.method, r.request.path, 'request-sha256:' + r.request.sha256, 'status:' + r.status, 'body-sha256:' + sha(r.body), 'unix_ns:' + r.unix_ns, 'key:' + r.key_id, `${r.pq.alg.toLowerCase()}:${r.pq.key_id}`].join('\n'));
  if (!(await bothOk(bytes, r as SigPart, trusted))) return { valid: false, reason: 'bad_signature' };
  const maxAge = o.maxAgeMs ?? 300_000, now = o.now ?? Date.now(), at = Number(BigInt(r.unix_ns) / 1_000_000n);
  if (maxAge > 0 && (now - at > maxAge || at - now > 60_000)) return { valid: false, reason: 'stale' };
  let body: unknown; try { body = JSON.parse(r.body); } catch { return { valid: false, reason: 'malformed' }; }
  return { valid: true, body, status: r.status, unix_ns: BigInt(r.unix_ns), key_id: r.key_id, pq_key_id: r.pq.key_id };
}

const nonce = () => hex(crypto.getRandomValues(new Uint8Array(16)));

/**
 * Call Moon's API and accept the answer only if Moon signed it, for this request, just now.
 * Throws if the answer isn't signed by Moon's keys. Returns the parsed body.
 *   const keys = await signedFetch('/v1/keys');
 *   const v = await signedFetch('/v1/verify', { body: { receipt } });
 */
export async function signedFetch<T = unknown>(path: string, opts: { body?: unknown; base?: string; apiKey?: string; pinned?: KeySet; maxAgeMs?: number } = {}): Promise<T> {
  const u = new URL(path, opts.base ?? API_BASE);
  u.searchParams.set('signed', '1'); u.searchParams.set('nonce', nonce());
  const method = opts.body === undefined ? 'GET' : 'POST';
  const requestBody = opts.body === undefined ? undefined : JSON.stringify(opts.body);
  const res = await fetch(u, { method, headers: { Accept: 'application/moon-signed+json', ...(requestBody ? { 'Content-Type': 'application/json' } : {}), ...(opts.apiKey ? { Authorization: 'Bearer ' + opts.apiKey } : {}) }, ...(requestBody ? { body: requestBody } : {}) });
  let env: unknown; try { env = await res.json(); } catch { throw new Error(`Moon's answer was not signed (HTTP ${res.status})`); }
  const c = await checkSignedResponse(env, { method, path: u.pathname + u.search, requestBody, pinned: opts.pinned, maxAgeMs: opts.maxAgeMs });
  if (!c.valid) {
    const err = (env as { error?: { message?: string } })?.error?.message;
    throw new Error(c.reason === 'not_signed' && err ? `Moon API: ${err}` : `Moon's answer failed its signature check (${c.reason})`);
  }
  return c.body as T;
}
