/**
 * Batch sealing. Your code seals files one at a time; the sealer quietly gathers them, builds one
 * Merkle tree on your machine, and asks Moon to sign only its root. Every file still gets its own
 * receipt (v5), checkable offline like any other. One request to Moon, whether it's 10 files or 10 million.
 */
import { fingerprint, batchCommitment, RECEIPT_V5, type BatchReceipt, type Receipt } from './receipt.js';
import { buildTree, fileLeaves } from './merkle.js';
import { API_BASE } from './signed.js';

const HEX64 = /^[0-9a-f]{64}$/;

export interface SealerOptions {
  /** Your Moon API key. Batch signing needs one. */
  key: string;
  /** API base. Default https://api.moon369.org */
  api?: string;
  /** Send a batch once this many files are waiting. Default 10,000. */
  maxItems?: number;
  /** Or once the first waiting file has waited this long. Default 1,000 ms. */
  maxWaitMs?: number;
  /** A label Moon records with each batch. */
  label?: string;
  fetch?: typeof fetch;
}

/** Sign many fingerprints with one request. Returns a v5 receipt for each, in order. */
export async function sealMany(sha256s: string[], opts: Omit<SealerOptions, 'maxItems' | 'maxWaitMs'>): Promise<BatchReceipt[]> {
  const list = sha256s.map((s) => String(s).toLowerCase());
  list.forEach((s, i) => { if (!HEX64.test(s)) throw new Error(`Item ${i} is not a 64-character hex SHA-256`); });
  if (!list.length) return [];
  const tree = buildTree(fileLeaves(list));
  const f = opts.fetch ?? fetch;
  const r = await f((opts.api ?? API_BASE).replace(/\/$/, '') + '/v1/sign/root', {
    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + opts.key },
    body: JSON.stringify({ root: tree.root, size: tree.size, ...(opts.label ? { label: opts.label.slice(0, 120) } : {}) }),
  });
  const b = await r.json().catch(() => ({})) as { receipt?: Receipt; error?: { message?: string } };
  if (!r.ok || !b.receipt) throw new Error(b?.error?.message || `Moon returned ${r.status}`);
  const sealed = b.receipt;
  if (sealed.sha256 !== batchCommitment(tree.root, tree.size)) throw new Error('Moon signed a different batch than the one sent');
  return list.map((sha256, index) => ({ receipt: RECEIPT_V5, sha256, moonmark: sealed.moonmark, unix_ns: sealed.unix_ns,
    batch: { root: tree.root, size: tree.size, index, proof: tree.proof(index) }, sealed }));
}

export interface Sealer {
  /** Seal one fingerprint. Resolves with its own receipt once its batch is signed. */
  seal(sha256: string): Promise<BatchReceipt>;
  /** Seal content (bytes, a Blob or text): fingerprinted here, never sent. */
  sealContent(data: ArrayBuffer | ArrayBufferView | Blob | string): Promise<BatchReceipt>;
  /** Send whatever is waiting now. */
  flush(): Promise<void>;
  /** Flush and stop taking new files. */
  close(): Promise<void>;
  /** How many files are waiting. */
  readonly pending: number;
}

/** A sealer that batches automatically: call seal() once per file and it sends one root per batch. */
export function createSealer(opts: SealerOptions): Sealer {
  const maxItems = Math.max(1, Math.min(opts.maxItems ?? 10_000, 2 ** 24)), maxWaitMs = Math.max(0, opts.maxWaitMs ?? 1000);
  let queue: { sha: string; ok: (r: BatchReceipt) => void; no: (e: unknown) => void }[] = [];
  let timer: ReturnType<typeof setTimeout> | null = null, closed = false;
  const inflight = new Set<Promise<void>>();
  const send = (): Promise<void> => {
    if (timer) { clearTimeout(timer); timer = null; }
    const batch = queue; queue = [];
    if (!batch.length) return Promise.resolve();
    const p = sealMany(batch.map((x) => x.sha), opts)
      .then((out) => out.forEach((r, i) => batch[i].ok(r)), (e) => batch.forEach((x) => x.no(e)))
      .finally(() => inflight.delete(p));
    inflight.add(p);
    return p;
  };
  const seal = (sha256: string): Promise<BatchReceipt> => {
    if (closed) return Promise.reject(new Error('This sealer is closed'));
    const sha = String(sha256).toLowerCase();
    if (!HEX64.test(sha)) return Promise.reject(new Error('seal() takes a 64-character hex SHA-256; use sealContent() for content'));
    return new Promise((ok, no) => {
      queue.push({ sha, ok, no });
      if (queue.length >= maxItems) void send();
      else if (!timer) timer = setTimeout(() => void send(), maxWaitMs);
    });
  };
  return {
    seal,
    sealContent: async (data) => seal(await fingerprint(data)),
    flush: async () => { await send(); await Promise.all([...inflight]); },
    close: async () => { closed = true; await send(); await Promise.all([...inflight]); },
    get pending() { return queue.length; },
  };
}
