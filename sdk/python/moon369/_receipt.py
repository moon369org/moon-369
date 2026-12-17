"""Offline verification of signed Moonmark receipts: Ed25519, ML-DSA-65 (v3), ML-DSA-87 (v4) and the drand beacon. Mirrors receipt.ts."""
import base64, hashlib, json, re, urllib.request
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PublicKey
from cryptography.hazmat.primitives.asymmetric import mldsa
from cryptography.exceptions import InvalidSignature
from ._moon import to_moon, format_moonmark, unix_ns_to_moon_ns, MOON_DAY_NS
from . import _slh

V1, V2, V3, V4, V5, V6 = "moonmark-receipt/1", "moonmark-receipt/2", "moonmark-receipt/3", "moonmark-receipt/4", "moonmark-receipt/5", "moonmark-receipt/6"
SLH_ALG = "SLH-DSA-SHA2-256s"
BATCH_V1 = "moon-batch/1"
PQ_ALG = "ML-DSA-65"
PQ_ALG_87 = "ML-DSA-87"
_PQ_OF = {V3: PQ_ALG, V4: PQ_ALG_87}
_PQ_KEY = {PQ_ALG: mldsa.MLDSA65PublicKey, PQ_ALG_87: mldsa.MLDSA87PublicKey}
KEYS_URL = "https://api.moon369.org/v1/keys"
QUICKNET = {
    "public_key": "83cf0f2896adee7eb8b5f01fcad3912212c437e0073e911fb90022d3e760183c8c4b450b6a0a6c3ac6a5776a2d1064510d1fec758c921cc22b0e17e63aaf4bcb5ed66304de9cf809bd274ca73bab4af5a6e9c76a4bc09e76eae8991ef5ece45a",
    "period": 3, "genesis_time": 1692803367, "dst": b"BLS_SIG_BLS12381G1_XMD:SHA-256_SSWU_RO_NUL_",
}
SKEW_NS = 10_000_000_000
_HEX64 = re.compile(r"^[0-9a-f]{64}$")


def b64url(s):
    return base64.urlsafe_b64decode(s + "=" * (-len(s) % 4))


def fingerprint(data):
    """SHA-256 hex of bytes, text, or a file path (pathlib.Path / open file): the only thing you ever send Moon."""
    if isinstance(data, str):
        data = data.encode("utf-8")
    if hasattr(data, "read"):
        h = hashlib.sha256()
        for block in iter(lambda: data.read(1 << 20), b""):
            h.update(block)
        return h.hexdigest()
    if hasattr(data, "open"):
        with data.open("rb") as f:
            return fingerprint(f)
    return hashlib.sha256(data).hexdigest()


def fetch_keys(url=KEYS_URL):
    """Moon's public keys as {key_id: public_key}. Fetch once and cache: verification is then fully offline."""
    with urllib.request.urlopen(url, timeout=15) as r:
        return {k["key_id"]: k["public_key"] for k in json.load(r)["keys"]}


def signed_bytes(r):
    lines = [r["receipt"], "sha256:" + r["sha256"], r["moonmark"], r["unix_ns"], r["key_id"]]
    if r["receipt"] in (V2, V3, V4) and r.get("beacon"):
        b = r["beacon"]
        lines.append("%s:%d:%s" % (b["network"], b["round"], b["signature"]))
    if r["receipt"] == V3 and r.get("pq"):
        lines.append("ml-dsa-65:" + r["pq"]["key_id"])
    if r["receipt"] == V4 and r.get("pq"):
        lines.append("ml-dsa-87:" + r["pq"]["key_id"])
    return "\n".join(lines).encode("utf-8")


def beacon_round_time(rnd, chain=QUICKNET):
    """Unix nanoseconds when a drand round is first published."""
    return (chain["genesis_time"] + (rnd - 1) * chain["period"]) * 1_000_000_000


def verify_beacon(b, chain=QUICKNET):
    """Check a drand quicknet round against the network's public key (BLS12-381, signature on G1). Offline."""
    try:
        from py_ecc.bls.hash_to_curve import hash_to_G1
        from py_ecc.bls.point_compression import decompress_G1, decompress_G2
        from py_ecc.optimized_bls12_381 import pairing, G2, neg, is_inf, multiply, curve_order, normalize, eq
        if not isinstance(b.get("round"), int) or b["round"] < 1 or not re.match(r"^[0-9a-f]{96}$", b.get("signature", "")):
            return False
        sig = decompress_G1(int.from_bytes(bytes.fromhex(b["signature"]), "big"))
        pk_b = bytes.fromhex(chain["public_key"])
        pk = decompress_G2((int.from_bytes(pk_b[:48], "big"), int.from_bytes(pk_b[48:], "big")))
        if is_inf(sig) or not is_inf(multiply(sig, curve_order)):
            return False
        msg = hashlib.sha256(b["round"].to_bytes(8, "big")).digest()
        hm = hash_to_G1(msg, chain["dst"], hashlib.sha256)
        return pairing(G2, sig) == pairing(pk, hm)
    except Exception:
        return False


def verify(receipt, keys=None, content=None, sha256=None, check_beacon=True):
    """Check a signed Moonmark receipt. Returns {"valid": True, "moonmark", "unix_ns", "key_id", ...} or
    {"valid": False, "reason": ...} with the same reasons as the npm package. Offline when you pass keys."""
    r = receipt
    if not isinstance(r, dict):
        return {"valid": False, "reason": "not_a_receipt"}
    if r.get("receipt") == V5:
        return _verify_batch(r, keys, content, sha256, check_beacon)
    if r.get("receipt") == V6:
        return _verify_v6(r, keys, content, sha256, check_beacon)
    if r.get("receipt") not in (V1, V2, V3, V4):
        return {"valid": False, "reason": "unknown_version"}
    b = r.get("beacon")
    beacon_ok = isinstance(b, dict) and b.get("network") == "drand-quicknet" and isinstance(b.get("round"), int) and isinstance(b.get("signature"), str)
    if r["receipt"] == V2 and not beacon_ok:
        return {"valid": False, "reason": "malformed"}
    pq = r.get("pq")
    hybrid = r["receipt"] in (V3, V4)
    if hybrid and ((b is not None and not beacon_ok) or not isinstance(pq, dict) or pq.get("alg") != _PQ_OF[r["receipt"]]
                               or not isinstance(pq.get("key_id"), str) or ("signature" in pq and not isinstance(pq["signature"], str))):
        return {"valid": False, "reason": "malformed"}
    for f in ("sha256", "moonmark", "unix_ns", "key_id", "signature"):
        if not isinstance(r.get(f), str):
            return {"valid": False, "reason": "malformed"}
    if not _HEX64.match(r["sha256"]) or not re.match(r"^-?\d+$", r["unix_ns"]):
        return {"valid": False, "reason": "malformed"}
    keys = keys if keys is not None else fetch_keys()
    pk = keys.get(r["key_id"])
    if not pk:
        return {"valid": False, "reason": "unknown_key"}
    body = {k: r[k] for k in ("receipt", "sha256", "moonmark", "unix_ns", "key_id")}
    if r["receipt"] != V1 and b:
        body["beacon"] = b
    if hybrid:
        body["pq"] = {"alg": _PQ_OF[r["receipt"]], "key_id": pq["key_id"]}
    msg = signed_bytes(body)
    try:
        Ed25519PublicKey.from_public_bytes(b64url(pk)).verify(b64url(r["signature"]), msg)
    except (InvalidSignature, ValueError):
        return {"valid": False, "reason": "bad_signature"}
    out = {"valid": True, "moonmark": r["moonmark"], "unix_ns": int(r["unix_ns"]), "key_id": r["key_id"]}
    if hybrid:
        out["post_quantum"] = False
        if "signature" in pq:
            ppk = keys.get(pq["key_id"])
            if not ppk:
                return {"valid": False, "reason": "unknown_key"}
            try:
                _PQ_KEY[_PQ_OF[r["receipt"]]].from_public_bytes(b64url(ppk)).verify(b64url(pq["signature"]), msg)
            except (InvalidSignature, ValueError):
                return {"valid": False, "reason": "bad_pq_signature"}
            out["post_quantum"] = True
    ns = int(r["unix_ns"])
    if "beacon" in body:
        if check_beacon and not verify_beacon(b):
            return {"valid": False, "reason": "bad_beacon"}
        nb = beacon_round_time(b["round"])
        if ns + SKEW_NS < nb:
            return {"valid": False, "reason": "beacon_after_moment"}
        out["not_before"] = {"unix_ns": nb, "round": b["round"]}
    if format_moonmark(to_moon(ns)) != r["moonmark"]:
        return {"valid": False, "reason": "moonmark_mismatch"}
    want = sha256.lower() if sha256 is not None else (fingerprint(content) if content is not None else None)
    if want is not None and want != r["sha256"]:
        return {"valid": False, "reason": "content_mismatch"}
    return out


def batch_commitment(root, size):
    """The fingerprint Moon signs for a batch: SHA-256 of "moon-batch/1", "root:<hex>", "size:<n>" joined by newlines."""
    return hashlib.sha256(f"{BATCH_V1}\nroot:{root}\nsize:{size}".encode()).hexdigest()


def _node(l, r):
    return hashlib.sha256(b"\x01" + l + r).digest()


def verify_inclusion(leaf, index, size, path, root):
    """Check a Merkle inclusion proof (RFC 9162, 2.1.3.2). leaf, path and root are hex."""
    if not (isinstance(index, int) and isinstance(size, int)) or index < 0 or index >= size:
        return False
    fn, sn, r = index, size - 1, bytes.fromhex(leaf)
    for p in path:
        if sn == 0:
            return False
        pb = bytes.fromhex(p)
        if fn % 2 == 1 or fn == sn:
            r = _node(pb, r)
            if fn % 2 == 0:
                while fn % 2 == 0 and fn != 0:
                    fn >>= 1
                    sn >>= 1
        else:
            r = _node(r, pb)
        fn >>= 1
        sn >>= 1
    return sn == 0 and r.hex() == root


def _verify_batch(r, keys, content, sha256, check_beacon):
    """v5: the file is in the batch, the batch is what Moon signed, and Moon's signatures on it hold."""
    b, s = r.get("batch"), r.get("sealed")
    if not isinstance(r.get("sha256"), str) or not _HEX64.match(r["sha256"]) or not isinstance(r.get("moonmark"), str) \
            or not isinstance(r.get("unix_ns"), str) or not isinstance(b, dict) or not isinstance(s, dict):
        return {"valid": False, "reason": "malformed"}
    root, size, index, proof = b.get("root"), b.get("size"), b.get("index"), b.get("proof")
    if not isinstance(root, str) or not _HEX64.match(root) or type(size) is not int or type(index) is not int or not 1 <= size <= 2 ** 32 \
            or not 0 <= index < size or not isinstance(proof, list) or len(proof) > 64 or not all(isinstance(p, str) and _HEX64.match(p) for p in proof):
        return {"valid": False, "reason": "malformed"}
    if s.get("receipt") == V5:
        return {"valid": False, "reason": "malformed"}
    if s.get("moonmark") != r["moonmark"] or s.get("unix_ns") != r["unix_ns"]:
        return {"valid": False, "reason": "moonmark_mismatch"}
    leaf = hashlib.sha256(b"\x00" + bytes.fromhex(r["sha256"])).hexdigest()
    if not verify_inclusion(leaf, index, size, proof, root) or s.get("sha256") != batch_commitment(root, size):
        return {"valid": False, "reason": "not_in_batch"}
    out = verify(s, keys=keys, check_beacon=check_beacon)
    if not out["valid"]:
        return out
    want = sha256.lower() if sha256 is not None else (fingerprint(content) if content is not None else None)
    if want is not None and want != r["sha256"]:
        return {"valid": False, "reason": "content_mismatch"}
    out["batch"] = {"root": root, "size": size, "index": index}
    return out


def receipt_leaf(r):
    """A receipt's leaf in the Tideline: SHA-256 of 0x00 and its signed bytes."""
    body = {k: v for k, v in r.items() if k != "signature"}
    return hashlib.sha256(b"\x00" + signed_bytes(body)).hexdigest()


def tide_bytes(t):
    """The bytes Moon signs for a tide."""
    return "\n".join(["tideline/1", f"lune:{t['lune']}", f"index:{t['lune_index']}", f"size:{t['size']}", f"root:{t['root']}",
                      f"prev:{t['prev'] if t['prev'] is not None else 'none'}", f"ends:{t['ends_unix_ns']}", f"sealed:{t['sealed_unix_ns']}"]).encode()


def _lune_index(unix_ns):
    return unix_ns_to_moon_ns(unix_ns) // MOON_DAY_NS


_INT = re.compile(r"^-?\d+$")


def _verify_v6(r, keys, content, sha256, check_beacon):
    """v6: the base receipt holds, and a hash-only path reaches Moon's SLH-DSA signature on its sealed tide."""
    t, p, base = r.get("tide"), r.get("tideline"), r.get("base")
    if not isinstance(r.get("sha256"), str) or not _HEX64.match(r["sha256"]) or not isinstance(r.get("moonmark"), str) \
            or not isinstance(r.get("unix_ns"), str) or not _INT.match(r["unix_ns"]) or not isinstance(base, dict) or not isinstance(t, dict) or not isinstance(p, dict):
        return {"valid": False, "reason": "malformed"}
    if base.get("receipt") == V6:
        return {"valid": False, "reason": "malformed"}
    if base.get("sha256") != r["sha256"] or base.get("moonmark") != r["moonmark"] or base.get("unix_ns") != r["unix_ns"]:
        return {"valid": False, "reason": "moonmark_mismatch"}
    idx, size, proof, slh = p.get("index"), p.get("size"), p.get("proof"), t.get("slh")
    if type(idx) is not int or type(size) is not int or not 0 <= idx < size or not isinstance(proof, list) or len(proof) > 64 \
            or not all(isinstance(x, str) and _HEX64.match(x) for x in proof):
        return {"valid": False, "reason": "malformed"}
    if t.get("tideline") != "tideline/1" or not isinstance(t.get("lune"), str) or type(t.get("lune_index")) is not int or t.get("size") != size \
            or not isinstance(t.get("root"), str) or not _HEX64.match(t["root"]) or not (t.get("prev") is None or (isinstance(t["prev"], str) and _HEX64.match(t["prev"]))) \
            or not isinstance(t.get("ends_unix_ns"), str) or not _INT.match(t["ends_unix_ns"]) or not isinstance(t.get("sealed_unix_ns"), str) or not _INT.match(t["sealed_unix_ns"]) \
            or not isinstance(t.get("hash"), str) or not _HEX64.match(t["hash"]) or not isinstance(slh, dict) or slh.get("alg") != SLH_ALG \
            or not isinstance(slh.get("key_id"), str) or not isinstance(slh.get("signature"), str):
        return {"valid": False, "reason": "malformed"}
    keys = keys if keys is not None else fetch_keys()
    out = verify(base, keys=keys, content=content, sha256=sha256, check_beacon=check_beacon)
    if not out["valid"]:
        return out
    rec = base["sealed"] if base.get("receipt") == V5 else base
    if t["lune_index"] != _lune_index(int(rec["unix_ns"])) or int(t["ends_unix_ns"]) <= int(rec["unix_ns"]):
        return {"valid": False, "reason": "not_in_tide"}
    if not verify_inclusion(receipt_leaf(rec), idx, size, proof, t["root"]):
        return {"valid": False, "reason": "not_in_tide"}
    tb = tide_bytes(t)
    if hashlib.sha256(tb).hexdigest() != t["hash"]:
        return {"valid": False, "reason": "not_in_tide"}
    pub = (keys or {}).get(slh["key_id"])
    if not pub:
        return {"valid": False, "reason": "unknown_key"}
    try:
        ok = _slh.verify(b64url(pub), b64url(slh["signature"]), tb)
    except Exception:
        ok = False
    if not ok:
        return {"valid": False, "reason": "bad_slh_signature"}
    out["hash_based"] = True
    out["tide"] = {"lune": t["lune"], "hash": t["hash"]}
    return out
