package moon369

import (
	"bytes"
	"crypto/ed25519"
	"crypto/sha256"
	"encoding/base64"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"math/big"
	"net/http"
	"regexp"
	"strings"
	"time"

	"github.com/cloudflare/circl/sign/bls"
	"github.com/cloudflare/circl/sign/mldsa/mldsa65"
	"github.com/cloudflare/circl/sign/mldsa/mldsa87"
)

// Receipt is a signed Moonmark, exactly as Moon's API returns it.
type Receipt struct {
	Receipt   string  `json:"receipt"`
	SHA256    string  `json:"sha256"`
	Moonmark  string  `json:"moonmark"`
	UnixNs    string  `json:"unix_ns"`
	KeyID     string  `json:"key_id"`
	Beacon    *Beacon `json:"beacon,omitempty"`
	PQ        *PQ     `json:"pq,omitempty"`
	Signature string  `json:"signature,omitempty"`
	// V5 only: where this file sits in its batch, and the receipt Moon signed over the batch.
	Batch  *Batch   `json:"batch,omitempty"`
	Sealed *Receipt `json:"sealed,omitempty"`
	// V6 only: the earlier receipt, and its hash-only path to Moon's SLH-DSA signature on its tide.
	Base     *Receipt  `json:"base,omitempty"`
	Tideline *TidePath `json:"tideline,omitempty"`
	Tide     *V6Tide   `json:"tide,omitempty"`
}

// TidePath is a v6 receipt's place in its tide.
type TidePath struct {
	Index int64    `json:"index"`
	Size  int64    `json:"size"`
	Proof []string `json:"proof"`
}

// V6Tide is a sealed tide with Moon's hash-based signature.
type V6Tide struct {
	Tideline     string  `json:"tideline"`
	Lune         string  `json:"lune"`
	LuneIndex    int64   `json:"lune_index"`
	Size         int64   `json:"size"`
	Root         string  `json:"root"`
	Prev         *string `json:"prev"`
	EndsUnixNs   string  `json:"ends_unix_ns"`
	SealedUnixNs string  `json:"sealed_unix_ns"`
	Hash         string  `json:"hash"`
	SLH          *struct {
		Alg       string `json:"alg"`
		KeyID     string `json:"key_id"`
		Signature string `json:"signature"`
	} `json:"slh"`
}

// Batch is a v5 receipt's place in its batch: a Merkle root over every file's fingerprint, and this file's proof.
type Batch struct {
	Root  string   `json:"root"`
	Size  int64    `json:"size"`
	Index int64    `json:"index"`
	Proof []string `json:"proof"`
}

// Beacon is the drand quicknet round Moon had seen when it signed.
type Beacon struct {
	Network   string `json:"network"`
	Round     int64  `json:"round"`
	Signature string `json:"signature"`
}

// PQ is the post-quantum signature of a hybrid receipt: ML-DSA-65 in v3, ML-DSA-87 in v4.
type PQ struct {
	Alg       string  `json:"alg"`
	KeyID     string  `json:"key_id"`
	Signature *string `json:"signature,omitempty"`
}

// Keys maps key_id to a base64url public key (Ed25519, ML-DSA-65 or ML-DSA-87).
type Keys map[string]string

// Result of Verify. When Valid is false, Reason is one of the npm package's reasons.
type Result struct {
	Valid       bool
	Reason      string
	Moonmark    string
	UnixNs      *big.Int
	KeyID       string
	PostQuantum *bool
	// Batch is set for a v5 receipt: the batch's root, its size and this file's index.
	Batch *Batch
	// HashBased is set for a v6 receipt: it also reaches Moon's hash-based (SLH-DSA) signature through its tide.
	HashBased      bool
	TideLune       string
	NotBeforeNs    *big.Int
	NotBeforeRound int64
}

const (
	V1 = "moonmark-receipt/1"
	V2 = "moonmark-receipt/2"
	V3 = "moonmark-receipt/3"
	// V4 receipts are signed with Ed25519 and ML-DSA-87 (the parameter set NSA's CNSA 2.0 requires).
	V4 = "moonmark-receipt/4"
	// V5 is one file's receipt from a batch: Moon signed one V4 receipt over the batch commitment.
	V5 = "moonmark-receipt/5"
	// V6 is a receipt plus its hash-only path to Moon's SLH-DSA signature on its sealed tide.
	V6 = "moonmark-receipt/6"
	// SLHAlg is Moon's hash-based signature algorithm.
	SLHAlg = "SLH-DSA-SHA2-256s"
	// BatchV1 starts the bytes of a batch commitment.
	BatchV1 = "moon-batch/1"
	// KeysURL lists Moon's public keys.
	KeysURL = "https://api.moon369.org/v1/keys"
)

// Quicknet is the drand network Moon's receipts use.
var Quicknet = struct {
	PublicKey   string
	Period      int64
	GenesisTime int64
}{"83cf0f2896adee7eb8b5f01fcad3912212c437e0073e911fb90022d3e760183c8c4b450b6a0a6c3ac6a5776a2d1064510d1fec758c921cc22b0e17e63aaf4bcb5ed66304de9cf809bd274ca73bab4af5a6e9c76a4bc09e76eae8991ef5ece45a", 3, 1692803367}

var (
	hex64  = regexp.MustCompile(`^[0-9a-f]{64}$`)
	intRe  = regexp.MustCompile(`^-?\d+$`)
	sig96  = regexp.MustCompile(`^[0-9a-f]{96}$`)
	skewNs = big.NewInt(10_000_000_000)
)

func b64(s string) ([]byte, error) {
	return base64.RawURLEncoding.DecodeString(strings.TrimRight(s, "="))
}

// FetchKeys gets Moon's public keys. Fetch once and cache: verification is then fully offline.
func FetchKeys() (Keys, error) {
	c := &http.Client{Timeout: 15 * time.Second}
	r, err := c.Get(KeysURL)
	if err != nil {
		return nil, err
	}
	defer r.Body.Close()
	var b struct {
		Keys []struct {
			KeyID     string `json:"key_id"`
			PublicKey string `json:"public_key"`
		} `json:"keys"`
	}
	if err := json.NewDecoder(r.Body).Decode(&b); err != nil {
		return nil, err
	}
	k := Keys{}
	for _, x := range b.Keys {
		k[x.KeyID] = x.PublicKey
	}
	return k, nil
}

// SignedBytes are the exact bytes Moon signs: one field per line, fixed order.
func SignedBytes(r *Receipt) []byte {
	lines := []string{r.Receipt, "sha256:" + r.SHA256, r.Moonmark, r.UnixNs, r.KeyID}
	if (r.Receipt == V2 || r.Receipt == V3 || r.Receipt == V4) && r.Beacon != nil {
		lines = append(lines, fmt.Sprintf("%s:%d:%s", r.Beacon.Network, r.Beacon.Round, r.Beacon.Signature))
	}
	if r.Receipt == V3 && r.PQ != nil {
		lines = append(lines, "ml-dsa-65:"+r.PQ.KeyID)
	}
	if r.Receipt == V4 && r.PQ != nil {
		lines = append(lines, "ml-dsa-87:"+r.PQ.KeyID)
	}
	return []byte(strings.Join(lines, "\n"))
}

// BeaconRoundTime is when a drand round is first published, in Unix nanoseconds.
func BeaconRoundTime(round int64) *big.Int {
	return new(big.Int).Mul(big.NewInt(Quicknet.GenesisTime+(round-1)*Quicknet.Period), big.NewInt(1_000_000_000))
}

// VerifyBeacon checks a drand quicknet round against the network's public key (BLS12-381, signature on G1). Offline.
func VerifyBeacon(b *Beacon) bool {
	if b == nil || b.Round < 1 || !sig96.MatchString(b.Signature) {
		return false
	}
	pkb, _ := hex.DecodeString(Quicknet.PublicKey)
	var pk bls.PublicKey[bls.KeyG2SigG1]
	if pk.UnmarshalBinary(pkb) != nil {
		return false
	}
	sig, _ := hex.DecodeString(b.Signature)
	var rb [8]byte
	binary.BigEndian.PutUint64(rb[:], uint64(b.Round))
	msg := sha256.Sum256(rb[:])
	return bls.Verify(&pk, msg[:], sig)
}

// Option adds a content check to Verify.
type Option func(*opts)
type opts struct{ sha string }

// WithContent checks that the receipt is for these exact bytes.
func WithContent(b []byte) Option {
	return func(o *opts) { h := sha256.Sum256(b); o.sha = hex.EncodeToString(h[:]) }
}

// WithSHA256 checks that the receipt is for this fingerprint.
func WithSHA256(h string) Option { return func(o *opts) { o.sha = strings.ToLower(h) } }

// Fingerprint is the SHA-256 hex of some bytes: the only thing you send Moon.
func Fingerprint(b []byte) string { h := sha256.Sum256(b); return hex.EncodeToString(h[:]) }

// Verify checks a signed Moonmark receipt against Moon's keys, offline. Pass WithContent or WithSHA256 to also
// check what it covers.
func Verify(r *Receipt, keys Keys, options ...Option) Result {
	bad := func(reason string) Result { return Result{Reason: reason} }
	if r == nil {
		return bad("not_a_receipt")
	}
	if r.Receipt == V5 {
		return verifyBatch(r, keys, options...)
	}
	if r.Receipt == V6 {
		return verifyV6(r, keys, options...)
	}
	if r.Receipt != V1 && r.Receipt != V2 && r.Receipt != V3 && r.Receipt != V4 {
		return bad("unknown_version")
	}
	b := r.Beacon
	beaconOK := b != nil && b.Network == "drand-quicknet"
	if r.Receipt == V2 && !beaconOK {
		return bad("malformed")
	}
	hybrid := r.Receipt == V3 || r.Receipt == V4
	pqAlg := "ML-DSA-65"
	if r.Receipt == V4 {
		pqAlg = "ML-DSA-87"
	}
	if hybrid && ((b != nil && !beaconOK) || r.PQ == nil || r.PQ.Alg != pqAlg || r.PQ.KeyID == "") {
		return bad("malformed")
	}
	if !hex64.MatchString(r.SHA256) || !intRe.MatchString(r.UnixNs) || r.Moonmark == "" || r.KeyID == "" || r.Signature == "" {
		return bad("malformed")
	}
	pkS, ok := keys[r.KeyID]
	if !ok {
		return bad("unknown_key")
	}
	body := Receipt{Receipt: r.Receipt, SHA256: r.SHA256, Moonmark: r.Moonmark, UnixNs: r.UnixNs, KeyID: r.KeyID}
	if r.Receipt != V1 && b != nil {
		body.Beacon = b
	}
	if hybrid {
		body.PQ = &PQ{Alg: pqAlg, KeyID: r.PQ.KeyID}
	}
	msg := SignedBytes(&body)
	pk, err1 := b64(pkS)
	sig, err2 := b64(r.Signature)
	if err1 != nil || err2 != nil || len(pk) != ed25519.PublicKeySize || !ed25519.Verify(pk, msg, sig) {
		return bad("bad_signature")
	}
	res := Result{Valid: true, Moonmark: r.Moonmark, KeyID: r.KeyID}
	if hybrid {
		pq := false
		if r.PQ.Signature != nil {
			ppkS, ok := keys[r.PQ.KeyID]
			if !ok {
				return bad("unknown_key")
			}
			ppk, e1 := b64(ppkS)
			psig, e2 := b64(*r.PQ.Signature)
			if e1 != nil || e2 != nil || !verifyPQ(pqAlg, ppk, msg, psig) {
				return bad("bad_pq_signature")
			}
			pq = true
		}
		res.PostQuantum = &pq
	}
	ns, _ := new(big.Int).SetString(r.UnixNs, 10)
	res.UnixNs = ns
	if body.Beacon != nil {
		if !VerifyBeacon(b) {
			return bad("bad_beacon")
		}
		nb := BeaconRoundTime(b.Round)
		if new(big.Int).Add(ns, skewNs).Cmp(nb) < 0 {
			return bad("beacon_after_moment")
		}
		res.NotBeforeNs, res.NotBeforeRound = nb, b.Round
	}
	if MoonmarkNs(ns) != r.Moonmark {
		return bad("moonmark_mismatch")
	}
	var o opts
	for _, f := range options {
		f(&o)
	}
	if o.sha != "" && o.sha != r.SHA256 {
		return bad("content_mismatch")
	}
	return res
}

// ParseReceipt reads a receipt from JSON: the receipt itself, or Moon's sign response ({"receipt": {...}}).
func ParseReceipt(data []byte) (*Receipt, error) {
	var wrap struct {
		Receipt json.RawMessage `json:"receipt"`
	}
	if json.Unmarshal(data, &wrap) == nil && len(wrap.Receipt) > 0 && wrap.Receipt[0] == '{' {
		data = wrap.Receipt
	}
	var r Receipt
	d := json.NewDecoder(bytes.NewReader(data))
	if err := d.Decode(&r); err != nil {
		return nil, err
	}
	return &r, nil
}

// verifyPQ checks an ML-DSA-65 or ML-DSA-87 signature (FIPS 204, empty context).
func verifyPQ(alg string, pub, msg, sig []byte) bool {
	switch alg {
	case "ML-DSA-65":
		var k mldsa65.PublicKey
		return k.UnmarshalBinary(pub) == nil && mldsa65.Verify(&k, msg, nil, sig)
	case "ML-DSA-87":
		var k mldsa87.PublicKey
		return k.UnmarshalBinary(pub) == nil && mldsa87.Verify(&k, msg, nil, sig)
	}
	return false
}

// BatchCommitment is the fingerprint Moon signs for a batch: SHA-256 of "moon-batch/1", "root:<hex>", "size:<n>" joined by newlines.
func BatchCommitment(root string, size int64) string {
	h := sha256.Sum256([]byte(fmt.Sprintf("%s\nroot:%s\nsize:%d", BatchV1, root, size)))
	return hex.EncodeToString(h[:])
}

func merkleNode(l, r []byte) []byte {
	h := sha256.New()
	h.Write([]byte{1})
	h.Write(l)
	h.Write(r)
	return h.Sum(nil)
}

// VerifyInclusion checks a Merkle inclusion proof (RFC 9162, 2.1.3.2). leaf, path and root are hex.
func VerifyInclusion(leaf string, index, size int64, path []string, root string) bool {
	if index < 0 || index >= size {
		return false
	}
	fn, sn := index, size-1
	r, err := hex.DecodeString(leaf)
	if err != nil {
		return false
	}
	for _, p := range path {
		if sn == 0 {
			return false
		}
		pb, err := hex.DecodeString(p)
		if err != nil {
			return false
		}
		if fn%2 == 1 || fn == sn {
			r = merkleNode(pb, r)
			if fn%2 == 0 {
				for fn%2 == 0 && fn != 0 {
					fn >>= 1
					sn >>= 1
				}
			}
		} else {
			r = merkleNode(r, pb)
		}
		fn >>= 1
		sn >>= 1
	}
	return sn == 0 && hex.EncodeToString(r) == root
}

// verifyBatch checks a v5 receipt: the file is in the batch, the batch is what Moon signed, and Moon's signatures hold.
func verifyBatch(r *Receipt, keys Keys, options ...Option) Result {
	bad := func(reason string) Result { return Result{Reason: reason} }
	b, s := r.Batch, r.Sealed
	if !hex64.MatchString(r.SHA256) || r.Moonmark == "" || !intRe.MatchString(r.UnixNs) || b == nil || s == nil {
		return bad("malformed")
	}
	if !hex64.MatchString(b.Root) || b.Size < 1 || b.Size > 1<<32 || b.Index < 0 || b.Index >= b.Size || len(b.Proof) > 64 {
		return bad("malformed")
	}
	for _, p := range b.Proof {
		if !hex64.MatchString(p) {
			return bad("malformed")
		}
	}
	if s.Receipt == V5 {
		return bad("malformed")
	}
	if s.Moonmark != r.Moonmark || s.UnixNs != r.UnixNs {
		return bad("moonmark_mismatch")
	}
	raw, _ := hex.DecodeString(r.SHA256)
	lh := sha256.Sum256(append([]byte{0}, raw...))
	if !VerifyInclusion(hex.EncodeToString(lh[:]), b.Index, b.Size, b.Proof, b.Root) || s.SHA256 != BatchCommitment(b.Root, b.Size) {
		return bad("not_in_batch")
	}
	res := Verify(s, keys)
	if !res.Valid {
		return res
	}
	var o opts
	for _, f := range options {
		f(&o)
	}
	if o.sha != "" && o.sha != r.SHA256 {
		return bad("content_mismatch")
	}
	res.Batch = &Batch{Root: b.Root, Size: b.Size, Index: b.Index}
	return res
}

// ReceiptLeaf is a receipt's leaf in the Tideline: SHA-256 of 0x00 and its signed bytes.
func ReceiptLeaf(r *Receipt) string {
	h := sha256.Sum256(append([]byte{0}, SignedBytes(r)...))
	return hex.EncodeToString(h[:])
}

// TideBytes are the bytes Moon signs for a tide.
func TideBytes(t *V6Tide) []byte {
	prev := "none"
	if t.Prev != nil {
		prev = *t.Prev
	}
	return []byte(fmt.Sprintf("tideline/1\nlune:%s\nindex:%d\nsize:%d\nroot:%s\nprev:%s\nends:%s\nsealed:%s", t.Lune, t.LuneIndex, t.Size, t.Root, prev, t.EndsUnixNs, t.SealedUnixNs))
}

// luneIndex is the Moon day a moment falls in.
func luneIndex(unixNs *big.Int) int64 {
	moonNs := floorDiv(new(big.Int).Mul(new(big.Int).Sub(unixNs, epochUnixNs), num), den)
	return floorDiv(moonNs, moonDayNs).Int64()
}

// verifyV6 checks a v6 receipt: its base receipt holds, and a hash-only path reaches Moon's SLH-DSA signature on its tide.
func verifyV6(r *Receipt, keys Keys, options ...Option) Result {
	bad := func(reason string) Result { return Result{Reason: reason} }
	b, p, t := r.Base, r.Tideline, r.Tide
	if !hex64.MatchString(r.SHA256) || r.Moonmark == "" || !intRe.MatchString(r.UnixNs) || b == nil || p == nil || t == nil {
		return bad("malformed")
	}
	if b.Receipt == V6 {
		return bad("malformed")
	}
	if b.SHA256 != r.SHA256 || b.Moonmark != r.Moonmark || b.UnixNs != r.UnixNs {
		return bad("moonmark_mismatch")
	}
	if p.Index < 0 || p.Index >= p.Size || len(p.Proof) > 64 {
		return bad("malformed")
	}
	for _, x := range p.Proof {
		if !hex64.MatchString(x) {
			return bad("malformed")
		}
	}
	if t.Tideline != "tideline/1" || t.Size != p.Size || !hex64.MatchString(t.Root) || (t.Prev != nil && !hex64.MatchString(*t.Prev)) ||
		!intRe.MatchString(t.EndsUnixNs) || !intRe.MatchString(t.SealedUnixNs) || !hex64.MatchString(t.Hash) || t.SLH == nil || t.SLH.Alg != SLHAlg {
		return bad("malformed")
	}
	res := Verify(b, keys, options...)
	if !res.Valid {
		return res
	}
	rec := b
	if b.Receipt == V5 {
		rec = b.Sealed
	}
	ns, _ := new(big.Int).SetString(rec.UnixNs, 10)
	ends, _ := new(big.Int).SetString(t.EndsUnixNs, 10)
	if t.LuneIndex != luneIndex(ns) || ends.Cmp(ns) <= 0 {
		return bad("not_in_tide")
	}
	if !VerifyInclusion(ReceiptLeaf(rec), p.Index, p.Size, p.Proof, t.Root) {
		return bad("not_in_tide")
	}
	tb := TideBytes(t)
	if h := sha256.Sum256(tb); hex.EncodeToString(h[:]) != t.Hash {
		return bad("not_in_tide")
	}
	pubB64, ok := keys[t.SLH.KeyID]
	if !ok {
		return bad("unknown_key")
	}
	pub, err1 := b64(pubB64)
	sig, err2 := b64(t.SLH.Signature)
	if err1 != nil || err2 != nil || !VerifySLH(pub, sig, tb) {
		return bad("bad_slh_signature")
	}
	res.HashBased = true
	res.TideLune = t.Lune
	return res
}
