//! SLH-DSA-SHA2-256s signature verification (FIPS 205), using only SHA-256 and SHA-512. Verification only.
use sha2::{Digest, Sha256, Sha512};

const N: usize = 32;
const H: usize = 64;
const D: usize = 8;
const HP: usize = 8;
const A: usize = 14;
const K: usize = 22;
const LGW: usize = 4;
const M: usize = 47;
const W: u32 = 1 << LGW;
const LEN1: usize = (8 * N + LGW - 1) / LGW; // 64
const LEN2: usize = 3;
const LEN: usize = LEN1 + LEN2; // 67
const SIG_BYTES: usize = N + K * (1 + A) * N + (H + D * LEN) * N;
const WOTS_HASH: u32 = 0;
const WOTS_PK: u32 = 1;
const TREE: u32 = 2;
const FORS_TREE: u32 = 3;
const FORS_ROOTS: u32 = 4;

#[derive(Clone, Copy, Default)]
struct Adrs([u8; 32]);
impl Adrs {
    fn w(&mut self, off: usize, v: u32) { self.0[off..off + 4].copy_from_slice(&v.to_be_bytes()); }
    fn layer(&mut self, v: u32) { self.w(0, v) }
    fn tree(&mut self, v: u64) { self.w(4, 0); self.0[8..16].copy_from_slice(&v.to_be_bytes()); }
    fn type_clear(&mut self, t: u32) { self.w(16, t); for b in &mut self.0[20..] { *b = 0; } }
    fn keypair(&mut self, v: u32) { self.w(20, v) }
    fn get_keypair(&self) -> u32 { u32::from_be_bytes(self.0[20..24].try_into().unwrap()) }
    fn chain(&mut self, v: u32) { self.w(24, v) }
    fn height(&mut self, v: u32) { self.w(24, v) }
    fn hash_addr(&mut self, v: u32) { self.w(28, v) }
    fn index(&mut self, v: u32) { self.w(28, v) }
    fn get_index(&self) -> u32 { u32::from_be_bytes(self.0[28..32].try_into().unwrap()) }
    fn compressed(&self) -> Vec<u8> {
        let mut o = Vec::with_capacity(22);
        o.push(self.0[3]);
        o.extend_from_slice(&self.0[8..16]);
        o.push(self.0[19]);
        o.extend_from_slice(&self.0[20..32]);
        o
    }
}

fn f(seed: &[u8], a: &Adrs, m: &[u8]) -> Vec<u8> {
    let mut h = Sha256::new();
    h.update(seed); h.update([0u8; 64 - N]); h.update(a.compressed()); h.update(m);
    h.finalize()[..N].to_vec()
}

/// H and T_l: SHA-512 at this security level.
fn hh(seed: &[u8], a: &Adrs, m: &[u8]) -> Vec<u8> {
    let mut h = Sha512::new();
    h.update(seed); h.update([0u8; 128 - N]); h.update(a.compressed()); h.update(m);
    h.finalize()[..N].to_vec()
}

fn hmsg(r: &[u8], seed: &[u8], root: &[u8], msg: &[u8]) -> Vec<u8> {
    let mut inner = Sha512::new();
    inner.update(r); inner.update(seed); inner.update(root); inner.update(msg);
    let mut mseed = r.to_vec(); mseed.extend_from_slice(seed); mseed.extend_from_slice(&inner.finalize());
    let mut out = Vec::new();
    let mut c: u32 = 0;
    while out.len() < M {
        let mut h = Sha512::new();
        h.update(&mseed); h.update(c.to_be_bytes());
        out.extend_from_slice(&h.finalize());
        c += 1;
    }
    out.truncate(M);
    out
}

fn base2b(x: &[u8], b: usize, out_len: usize) -> Vec<u32> {
    let (mut i, mut bits, mut total) = (0usize, 0usize, 0u64);
    let mut out = Vec::with_capacity(out_len);
    for _ in 0..out_len {
        while bits < b { total = (total << 8) | x[i] as u64; i += 1; bits += 8; }
        bits -= b;
        out.push(((total >> bits) & ((1u64 << b) - 1)) as u32);
    }
    out
}

fn wots_pk(sig: &[u8], msg: &[u8], seed: &[u8], a: &mut Adrs) -> Vec<u8> {
    let mut m = base2b(msg, LGW, LEN1);
    let mut csum: u32 = m.iter().map(|v| W - 1 - v).sum();
    csum <<= ((8 - (LEN2 * LGW) % 8) % 8) as u32;
    m.extend(base2b(&[(csum >> 8) as u8, csum as u8], LGW, LEN2));
    let mut tmp = Vec::with_capacity(LEN * N);
    for i in 0..LEN {
        a.chain(i as u32);
        let mut x = sig[i * N..(i + 1) * N].to_vec();
        for j in m[i]..(W - 1) { a.hash_addr(j); x = f(seed, a, &x); }
        tmp.extend_from_slice(&x);
    }
    let mut pk = *a; pk.type_clear(WOTS_PK); pk.keypair(a.get_keypair());
    hh(seed, &pk, &tmp)
}

fn climb(mut node: Vec<u8>, idx: u32, auth: &[u8], seed: &[u8], a: &mut Adrs, count: usize) -> Vec<u8> {
    for k in 0..count {
        a.height((k + 1) as u32);
        let sib = &auth[k * N..(k + 1) * N];
        let mut buf = Vec::with_capacity(2 * N);
        if (idx >> k) & 1 == 0 { a.index(a.get_index() / 2); buf.extend_from_slice(&node); buf.extend_from_slice(sib); }
        else { a.index((a.get_index() - 1) / 2); buf.extend_from_slice(sib); buf.extend_from_slice(&node); }
        node = hh(seed, a, &buf);
    }
    node
}

fn xmss_pk(idx: u32, sig: &[u8], msg: &[u8], seed: &[u8], a: &mut Adrs) -> Vec<u8> {
    a.type_clear(WOTS_HASH); a.keypair(idx);
    let node = wots_pk(&sig[..LEN * N], msg, seed, a);
    a.type_clear(TREE); a.index(idx);
    climb(node, idx, &sig[LEN * N..(LEN + HP) * N], seed, a, HP)
}

fn fors_pk(sig: &[u8], md: &[u8], seed: &[u8], a: &mut Adrs) -> Vec<u8> {
    let idx = base2b(md, A, K);
    let mut roots = Vec::with_capacity(K * N);
    for i in 0..K {
        let off = i * (A + 1) * N;
        a.height(0); a.index(((i as u32) << A) + idx[i]);
        let node = f(seed, a, &sig[off..off + N]);
        roots.extend(climb(node, idx[i], &sig[off + N..off + (A + 1) * N], seed, a, A));
    }
    let mut pk = *a; pk.type_clear(FORS_ROOTS); pk.keypair(a.get_keypair());
    hh(seed, &pk, &roots)
}

/// Check a pure SLH-DSA-SHA2-256s signature (FIPS 205, Algorithm 24) with an empty context.
pub fn verify_slh(pk: &[u8], sig: &[u8], msg: &[u8]) -> bool {
    if pk.len() != 2 * N || sig.len() != SIG_BYTES { return false; }
    let mut mp = vec![0u8, 0u8]; mp.extend_from_slice(msg);
    let (seed, root) = (&pk[..N], &pk[N..]);
    let r = &sig[..N];
    let sfors = &sig[N..N + K * (1 + A) * N];
    let sht = &sig[N + K * (1 + A) * N..];
    let dig = hmsg(r, seed, root, &mp);
    let md_len = (K * A + 7) / 8;
    let tb = (H - H / D + 7) / 8;
    let mut tree: u64 = 0;
    for c in &dig[md_len..md_len + tb] { tree = (tree << 8) | *c as u64; }
    tree &= (1u64 << (H - H / D)) - 1;
    let mut leaf = (dig[md_len + tb] as u32) & ((1u32 << (H / D)) - 1);
    let mut a = Adrs::default(); a.tree(tree); a.type_clear(FORS_TREE); a.keypair(leaf);
    let mut node = fors_pk(sfors, &dig[..md_len], seed, &mut a);
    let mut b = Adrs::default(); b.tree(tree);
    let size = (HP + LEN) * N;
    node = xmss_pk(leaf, &sht[..size], &node, seed, &mut b);
    for j in 1..D {
        leaf = (tree & ((1u64 << HP) - 1)) as u32;
        tree >>= HP;
        b.layer(j as u32); b.tree(tree);
        node = xmss_pk(leaf, &sht[j * size..(j + 1) * size], &node, seed, &mut b);
    }
    node == root
}

