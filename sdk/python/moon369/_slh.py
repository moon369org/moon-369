"""SLH-DSA-SHA2-256s signature verification (FIPS 205), pure Python. Verification only."""
import hashlib

N, H, D, HP, A, K, LGW, M = 32, 64, 8, 8, 14, 22, 4, 47
W = 1 << LGW
LEN1 = (8 * N + LGW - 1) // LGW          # 64
LEN2 = 3                                  # floor(log2(LEN1*(W-1))/LGW)+1
LEN = LEN1 + LEN2                         # 67
SIG_BYTES = N + K * (1 + A) * N + (H + D * LEN) * N
WOTS_HASH, WOTS_PK, TREE, FORS_TREE, FORS_ROOTS = 0, 1, 2, 3, 4


class Adrs:
    def __init__(self):
        self.b = bytearray(32)
    def copy(self):
        a = Adrs(); a.b = bytearray(self.b); return a
    def _w(self, off, v, n=4):
        self.b[off:off + n] = v.to_bytes(n, 'big')
    def layer(self, v): self._w(0, v)
    def tree(self, v): self._w(4, v, 12)
    def type_clear(self, t): self._w(16, t); self.b[20:32] = bytes(12)
    def keypair(self, v): self._w(20, v)
    def get_keypair(self): return int.from_bytes(self.b[20:24], 'big')
    def chain(self, v): self._w(24, v)
    def height(self, v): self._w(24, v)
    def hashaddr(self, v): self._w(28, v)
    def index(self, v): self._w(28, v)
    def get_index(self): return int.from_bytes(self.b[28:32], 'big')
    def compressed(self):  # 22 bytes: layer, low 8 bytes of tree, type, last 12 bytes
        b = self.b
        return bytes(b[3:4]) + bytes(b[8:16]) + bytes(b[19:20]) + bytes(b[20:32])


def _F(seed, adrs, m):
    return hashlib.sha256(seed + bytes(64 - N) + adrs.compressed() + m).digest()[:N]


def _Hh(seed, adrs, m):  # H and T_l use SHA-512 at this security level
    return hashlib.sha512(seed + bytes(128 - N) + adrs.compressed() + m).digest()[:N]


def _mgf1_512(seed, length):
    out, c = b'', 0
    while len(out) < length:
        out += hashlib.sha512(seed + c.to_bytes(4, 'big')).digest(); c += 1
    return out[:length]


def _hmsg(r, seed, root, msg):
    return _mgf1_512(r + seed + hashlib.sha512(r + seed + root + msg).digest(), M)


def _base2b(x, b, out_len):
    i = bits = total = 0; out = []
    for _ in range(out_len):
        while bits < b:
            total = (total << 8) | x[i]; i += 1; bits += 8
        bits -= b
        out.append((total >> bits) & ((1 << b) - 1))
    return out


def _chain(x, start, steps, seed, adrs):
    for j in range(start, start + steps):
        adrs.hashaddr(j); x = _F(seed, adrs, x)
    return x


def _wots_pk(sig, msg, seed, adrs):
    m = _base2b(msg, LGW, LEN1)
    csum = sum(W - 1 - v for v in m) << ((8 - (LEN2 * LGW) % 8) % 8)
    m += _base2b(csum.to_bytes((LEN2 * LGW + 7) // 8, 'big'), LGW, LEN2)
    tmp = b''
    for i in range(LEN):
        adrs.chain(i)
        tmp += _chain(sig[i * N:(i + 1) * N], m[i], W - 1 - m[i], seed, adrs)
    pk_adrs = adrs.copy(); pk_adrs.type_clear(WOTS_PK); pk_adrs.keypair(adrs.get_keypair())
    return _Hh(seed, pk_adrs, tmp)


def _climb(node, idx, auth, seed, adrs, height_count):
    for k in range(height_count):
        adrs.height(k + 1)
        sib = auth[k * N:(k + 1) * N]
        if (idx >> k) & 1 == 0:
            adrs.index(adrs.get_index() // 2); node = _Hh(seed, adrs, node + sib)
        else:
            adrs.index((adrs.get_index() - 1) // 2); node = _Hh(seed, adrs, sib + node)
    return node


def _xmss_pk(idx, sig, msg, seed, adrs):
    adrs.type_clear(WOTS_HASH); adrs.keypair(idx)
    node = _wots_pk(sig[:LEN * N], msg, seed, adrs)
    adrs.type_clear(TREE); adrs.index(idx)
    return _climb(node, idx, sig[LEN * N:(LEN + HP) * N], seed, adrs, HP)


def _fors_pk(sig, md, seed, adrs):
    idx = _base2b(md, A, K); roots = b''
    for i in range(K):
        off = i * (A + 1) * N
        adrs.height(0); adrs.index((i << A) + idx[i])
        node = _F(seed, adrs, sig[off:off + N])
        roots += _climb(node, idx[i], sig[off + N:off + (A + 1) * N], seed, adrs, A)
    pk_adrs = adrs.copy(); pk_adrs.type_clear(FORS_ROOTS); pk_adrs.keypair(adrs.get_keypair())
    return _Hh(seed, pk_adrs, roots)


def verify(pk, sig, msg, ctx=b''):
    """Pure SLH-DSA-SHA2-256s verification (FIPS 205, Algorithm 24), empty context by default."""
    if len(pk) != 2 * N or len(sig) != SIG_BYTES or len(ctx) > 255:
        return False
    mp = bytes([0, len(ctx)]) + ctx + msg
    seed, root = pk[:N], pk[N:]
    r, sfors, sht = sig[:N], sig[N:N + K * (1 + A) * N], sig[N + K * (1 + A) * N:]
    dig = _hmsg(r, seed, root, mp)
    md = dig[:(K * A + 7) // 8]
    t_bytes = (H - H // D + 7) // 8
    tree = int.from_bytes(dig[len(md):len(md) + t_bytes], 'big') & ((1 << (H - H // D)) - 1)
    leaf = int.from_bytes(dig[len(md) + t_bytes:len(md) + t_bytes + (H // D + 7) // 8], 'big') & ((1 << (H // D)) - 1)
    adrs = Adrs(); adrs.tree(tree); adrs.type_clear(FORS_TREE); adrs.keypair(leaf)
    node = _fors_pk(sfors, md, seed, adrs)
    adrs = Adrs(); adrs.tree(tree)
    size = (HP + LEN) * N
    node = _xmss_pk(leaf, sht[:size], node, seed, adrs)
    for j in range(1, D):
        leaf = tree & ((1 << HP) - 1); tree >>= HP
        adrs.layer(j); adrs.tree(tree)
        node = _xmss_pk(leaf, sht[j * size:(j + 1) * size], node, seed, adrs)
    return node == root
