package moon369

// SLH-DSA-SHA2-256s signature verification (FIPS 205), pure Go, standard library only. Verification only.

import (
	"bytes"
	"crypto/sha256"
	"crypto/sha512"
	"encoding/binary"
)

const (
	slhN, slhH, slhD, slhHP, slhA, slhK, slhLgW, slhM               = 32, 64, 8, 8, 14, 22, 4, 47
	slhW                                                            = 1 << slhLgW
	slhLen1                                                         = (8*slhN + slhLgW - 1) / slhLgW // 64
	slhLen2                                                         = 3
	slhLen                                                          = slhLen1 + slhLen2 // 67
	slhSigBytes                                                     = slhN + slhK*(1+slhA)*slhN + (slhH+slhD*slhLen)*slhN
	adrsWotsHash, adrsWotsPK, adrsTree, adrsForsTree, adrsForsRoots = 0, 1, 2, 3, 4
)

type adrs [32]byte

func (a *adrs) w(off int, v uint32) { binary.BigEndian.PutUint32(a[off:], v) }
func (a *adrs) layer(v uint32)      { a.w(0, v) }
func (a *adrs) tree(v uint64)       { a.w(4, 0); binary.BigEndian.PutUint64(a[8:], v) }
func (a *adrs) typeClear(t uint32)  { a.w(16, t); clear(a[20:]) }
func (a *adrs) keypair(v uint32)    { a.w(20, v) }
func (a *adrs) getKeypair() uint32  { return binary.BigEndian.Uint32(a[20:]) }
func (a *adrs) chainAddr(v uint32)  { a.w(24, v) }
func (a *adrs) height(v uint32)     { a.w(24, v) }
func (a *adrs) hashAddr(v uint32)   { a.w(28, v) }
func (a *adrs) index(v uint32)      { a.w(28, v) }
func (a *adrs) getIndex() uint32    { return binary.BigEndian.Uint32(a[28:]) }
func (a *adrs) compressed() []byte {
	out := make([]byte, 0, 22)
	out = append(out, a[3])
	out = append(out, a[8:16]...)
	out = append(out, a[19])
	return append(out, a[20:32]...)
}

func slhF(seed []byte, a *adrs, m []byte) []byte {
	h := sha256.New()
	h.Write(seed)
	h.Write(make([]byte, 64-slhN))
	h.Write(a.compressed())
	h.Write(m)
	return h.Sum(nil)[:slhN]
}

// slhHh is H and T_l: SHA-512 at this security level.
func slhHh(seed []byte, a *adrs, m []byte) []byte {
	h := sha512.New()
	h.Write(seed)
	h.Write(make([]byte, 128-slhN))
	h.Write(a.compressed())
	h.Write(m)
	return h.Sum(nil)[:slhN]
}

func slhHmsg(r, seed, root, msg []byte) []byte {
	inner := sha512.New()
	inner.Write(r)
	inner.Write(seed)
	inner.Write(root)
	inner.Write(msg)
	mseed := append(append(append([]byte{}, r...), seed...), inner.Sum(nil)...)
	var out []byte
	for c := uint32(0); len(out) < slhM; c++ {
		var ctr [4]byte
		binary.BigEndian.PutUint32(ctr[:], c)
		h := sha512.Sum512(append(append([]byte{}, mseed...), ctr[:]...))
		out = append(out, h[:]...)
	}
	return out[:slhM]
}

func base2b(x []byte, b, outLen int) []uint32 {
	in, bits := 0, 0
	var total uint64
	out := make([]uint32, outLen)
	for i := range out {
		for bits < b {
			total = total<<8 | uint64(x[in])
			in++
			bits += 8
		}
		bits -= b
		out[i] = uint32((total >> uint(bits)) & (1<<uint(b) - 1))
	}
	return out
}

func wotsPK(sig, msg, seed []byte, a *adrs) []byte {
	m := base2b(msg, slhLgW, slhLen1)
	var csum uint32
	for _, v := range m {
		csum += slhW - 1 - v
	}
	csum <<= uint((8 - (slhLen2*slhLgW)%8) % 8)
	m = append(m, base2b([]byte{byte(csum >> 8), byte(csum)}, slhLgW, slhLen2)...)
	tmp := make([]byte, 0, slhLen*slhN)
	for i := 0; i < slhLen; i++ {
		a.chainAddr(uint32(i))
		x := sig[i*slhN : (i+1)*slhN]
		for j := m[i]; j < slhW-1; j++ {
			a.hashAddr(j)
			x = slhF(seed, a, x)
		}
		tmp = append(tmp, x...)
	}
	pk := *a
	pk.typeClear(adrsWotsPK)
	pk.keypair(a.getKeypair())
	return slhHh(seed, &pk, tmp)
}

func climb(node []byte, idx uint32, auth, seed []byte, a *adrs, count int) []byte {
	for k := 0; k < count; k++ {
		a.height(uint32(k + 1))
		sib := auth[k*slhN : (k+1)*slhN]
		if (idx>>uint(k))&1 == 0 {
			a.index(a.getIndex() / 2)
			node = slhHh(seed, a, append(append([]byte{}, node...), sib...))
		} else {
			a.index((a.getIndex() - 1) / 2)
			node = slhHh(seed, a, append(append([]byte{}, sib...), node...))
		}
	}
	return node
}

func xmssPK(idx uint32, sig, msg, seed []byte, a *adrs) []byte {
	a.typeClear(adrsWotsHash)
	a.keypair(idx)
	node := wotsPK(sig[:slhLen*slhN], msg, seed, a)
	a.typeClear(adrsTree)
	a.index(idx)
	return climb(node, idx, sig[slhLen*slhN:(slhLen+slhHP)*slhN], seed, a, slhHP)
}

func forsPK(sig, md, seed []byte, a *adrs) []byte {
	idx := base2b(md, slhA, slhK)
	roots := make([]byte, 0, slhK*slhN)
	for i := 0; i < slhK; i++ {
		off := i * (slhA + 1) * slhN
		a.height(0)
		a.index(uint32(i)<<slhA + idx[i])
		node := slhF(seed, a, sig[off:off+slhN])
		roots = append(roots, climb(node, idx[i], sig[off+slhN:off+(slhA+1)*slhN], seed, a, slhA)...)
	}
	pk := *a
	pk.typeClear(adrsForsRoots)
	pk.keypair(a.getKeypair())
	return slhHh(seed, &pk, roots)
}

// VerifySLH checks a pure SLH-DSA-SHA2-256s signature (FIPS 205, Algorithm 24) with an empty context.
func VerifySLH(pk, sig, msg []byte) bool {
	if len(pk) != 2*slhN || len(sig) != slhSigBytes {
		return false
	}
	mp := append([]byte{0, 0}, msg...)
	seed, root := pk[:slhN], pk[slhN:]
	r, sfors, sht := sig[:slhN], sig[slhN:slhN+slhK*(1+slhA)*slhN], sig[slhN+slhK*(1+slhA)*slhN:]
	dig := slhHmsg(r, seed, root, mp)
	mdLen := (slhK*slhA + 7) / 8
	md := dig[:mdLen]
	tb := (slhH - slhH/slhD + 7) / 8
	var tree uint64
	for _, c := range dig[mdLen : mdLen+tb] {
		tree = tree<<8 | uint64(c)
	}
	tree &= 1<<(slhH-slhH/slhD) - 1
	leaf := uint32(dig[mdLen+tb]) & (1<<(slhH/slhD) - 1)
	var a adrs
	a.tree(tree)
	a.typeClear(adrsForsTree)
	a.keypair(leaf)
	node := forsPK(sfors, md, seed, &a)
	var b adrs
	b.tree(tree)
	size := (slhHP + slhLen) * slhN
	node = xmssPK(leaf, sht[:size], node, seed, &b)
	for j := 1; j < slhD; j++ {
		leaf = uint32(tree & (1<<slhHP - 1))
		tree >>= slhHP
		b.layer(uint32(j))
		b.tree(tree)
		node = xmssPK(leaf, sht[j*size:(j+1)*size], node, seed, &b)
	}
	return bytes.Equal(node, root)
}
