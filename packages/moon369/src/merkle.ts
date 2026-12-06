/**
 * Merkle trees in the Certificate Transparency style (RFC 9162, section 2.1):
 * leaf = SHA-256(0x00 || data), node = SHA-256(0x01 || left || right). Pure, works everywhere.
 */
import { sha256 } from '@noble/hashes/sha2.js';

const HEX = Array.from({ length: 256 }, (_, i) => i.toString(16).padStart(2, '0'));
export const hexOf = (b: Uint8Array) => { let s = ''; for (let i = 0; i < b.length; i++) s += HEX[b[i]]; return s; };
const nib = (c: number) => (c < 58 ? c - 48 : (c | 32) - 87);
/** Hex into out at offset (fast path for 64-char fingerprints). */
const hexInto = (h: string, out: Uint8Array, at: number) => { for (let i = 0; i < h.length / 2; i++) out[at + i] = (nib(h.charCodeAt(2 * i)) << 4) | nib(h.charCodeAt(2 * i + 1)); };
export const bytesOf = (h: string) => { const o = new Uint8Array(h.length >> 1); hexInto(h, o, 0); return o; };
export const cat = (...a: Uint8Array[]) => { const o = new Uint8Array(a.reduce((n, x) => n + x.length, 0)); let i = 0; for (const x of a) { o.set(x, i); i += x.length; } return o; };
const L = new Uint8Array([0]), N = new Uint8Array([1]);
const node = (l: Uint8Array, r: Uint8Array) => sha256(cat(N, l, r));

/** Leaf hash of raw bytes. */
export const leafOf = (data: Uint8Array): Uint8Array => sha256(cat(L, data));
/** A file's leaf in a v5 batch: the leaf hash of its raw 32-byte SHA-256. */
export const fileLeaf = (sha256Hex: string): string => hexOf(leafOf(bytesOf(sha256Hex)));

/** Check a Merkle inclusion proof (RFC 9162, 2.1.3.2). */
export function verifyInclusion(leaf: string, index: number, size: number, path: string[], root: string): boolean {
  if (!Number.isSafeInteger(index) || !Number.isSafeInteger(size) || index < 0 || index >= size) return false;
  let fn = index, sn = size - 1, r = bytesOf(leaf);
  for (const p of path) {
    if (sn === 0) return false;
    const pb = bytesOf(p);
    if (fn % 2 === 1 || fn === sn) { r = node(pb, r); if (fn % 2 === 0) while (fn % 2 === 0 && fn !== 0) { fn = Math.floor(fn / 2); sn = Math.floor(sn / 2); } }
    else r = node(r, pb);
    fn = Math.floor(fn / 2); sn = Math.floor(sn / 2);
  }
  return sn === 0 && hexOf(r) === root;
}

/**
 * Build a tree over leaf hashes once, then read the root and every proof in O(log n) each.
 * Bottom-up with an odd last node carried up unchanged, which gives exactly the RFC 9162 tree.
 * Levels are kept in flat buffers so a million files fit in about 64 MB.
 */
export function buildTree(leaves: Uint8Array[] | Uint8Array): { root: string; size: number; proof: (i: number) => string[] } {
  const flat = leaves instanceof Uint8Array ? leaves : (() => { const f = new Uint8Array(leaves.length * 32); leaves.forEach((l, i) => f.set(l, i * 32)); return f; })();
  const n = flat.length / 32;
  if (!n || !Number.isInteger(n)) throw new Error('A batch needs at least one fingerprint');
  const levels: Uint8Array[] = [flat], scratch = new Uint8Array(65); scratch[0] = 1;
  while (levels[levels.length - 1].length > 32) {
    const cur = levels[levels.length - 1], m = cur.length / 32, next = new Uint8Array(Math.ceil(m / 2) * 32);
    for (let i = 0; i < m; i += 2) {
      if (i + 1 < m) { scratch.set(cur.subarray(i * 32, i * 32 + 64), 1); next.set(sha256(scratch), (i / 2) * 32); }
      else next.set(cur.subarray(i * 32, i * 32 + 32), (i / 2) * 32);
    }
    levels.push(next);
  }
  return {
    root: hexOf(levels[levels.length - 1]), size: n,
    proof(i: number) {
      const out: string[] = [];
      for (let d = 0; d < levels.length - 1; d++) { const s = i ^ 1; if (s * 32 < levels[d].length) out.push(hexOf(levels[d].subarray(s * 32, s * 32 + 32))); i = Math.floor(i / 2); }
      return out;
    },
  };
}

/** Leaf hashes for many 64-char hex fingerprints, packed into one flat buffer (32 bytes each). */
export function fileLeaves(sha256Hexes: string[]): Uint8Array {
  const out = new Uint8Array(sha256Hexes.length * 32), buf = new Uint8Array(33);
  for (let i = 0; i < sha256Hexes.length; i++) { hexInto(sha256Hexes[i], buf, 1); out.set(sha256(buf), i * 32); }
  return out;
}
