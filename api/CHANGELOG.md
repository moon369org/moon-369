# Changelog

## 1.16.0 (1928.06.08)

- **Hash-based signatures, `moonmark-receipt/6`**: Moon now has a third key, **SLH-DSA-SHA2-256s** (FIPS 205), whose security rests on SHA-256 alone: no elliptic curves, no lattices. It signs each tide once when the tide seals (signing takes seconds and a signature is about 30 KB, so it is not used per receipt). Tides sealed before the key existed are signed by a background backfill; the tides themselves never change.
- **`POST /v1/upgrade`** turns any receipt (v1 to v5) into a v6 receipt once its tide is sealed and hash-signed: the original receipt, its Merkle path into the tide, the tide's bytes and the SLH-DSA signature. Verifying it needs only hashes, so a v6 receipt keeps proving the file existed by the end of that lune even if both Ed25519 and ML-DSA fall. Returns 202 while the tide is still open.
- `/v1/verify` and `/v1/evidence` accept v6 and report `hash_based: true`, the tide, and `SLH-DSA-SHA2-256s` among `signatures` (body limit raised to 128 KB for v6). `/v1/tideline/<lune>` carries the tide's `slh` signature; the list marks `hash_signed`. `/v1/keys` lists the key (`use: "tides"`) with an endorsement signed by the active Ed25519 and ML-DSA-87 keys. AWS KMS does not offer SLH-DSA, so this key lives in the API's environment (`MOON_SLH_KEY`).
- moon369 (npm) 1.11.0: `upgrade()`, v6 in `verify()`, `verifySlh()`, and `moon369 upgrade <files...>`. Python 1.3.0, Go and Rust 1.3.0 verify v6 with a small built-in SLH-DSA verifier (SHA-256 and SHA-512 only, tested against the API's signatures); the shared vectors include v6.
- The integrity page checks the hash-based key's endorsement and the newest tide's SLH-DSA signature in the browser.

## 1.15.0 (Moon 26, Lune 25, Year 1928)

- **Batch sealing, `moonmark-receipt/5`**: **`POST /v1/sign/root`** signs one receipt over a whole batch. Your machine builds an RFC 9162 Merkle tree of the files' fingerprints and sends only the root and size; Moon signs the batch commitment (SHA-256 of `moon-batch/1`, `root:<root>`, `size:<size>`), with the same Ed25519 + ML-DSA-87 keys, recorded in the Tideline like any receipt. Each file gets a v5 receipt carrying its proof and Moon's signed receipt, checkable offline. One request and two signatures cover any number of files, so throughput no longer depends on how many signatures Moon can make. Needs an API key.
- `/v1/verify`, `/v1/verify/batch` and `/v1/evidence` accept v5 receipts and report `batch: { root, size, index }`. `/v1/keys` lists v5 in `receipts_accepted`.
- moon369 (npm) 1.10.0: `createSealer()` batches automatically (call `seal()` once per file; it sends one root per 10,000 files or per second), `sealMany()`, `buildTree()`, v5 verification, `moon369 sign` with a key sends several files as one batch, and `moon369 watch <folder>` seals new and changed files until stopped. Python 1.2.0, Rust 1.2.0 and Go verify v5 receipts; the shared vectors include them.

## 1.14.0 (Moon 05, Lune 25, Year 1928)

- **Tideline observers**: anyone can keep watch. On moon369.org/integrity, "Keep watch" makes an Ed25519 key in the browser; on each visit the browser checks the whole proofchain and, if it holds, signs each new tide it checked (`moon-observer/1`). **`POST /v1/observe`** counts it, and every tide now carries `observers`. Observers show how many people are watching; they never count toward the witness quorum, since anyone can make observer keys. Each network counts at most 5 observers per tide.
- **`GET /v1/observers`**: the total, how many checked the latest tide, and the 50 most active keys, which is where new witnesses are invited from.

## 1.13.0 (Moon 05, Lune 24, Year 1928)

- **Tideline witnesses**: independent operators check that every new tide extends the last one they co-signed, then co-sign it with their own Ed25519 key (`moon-witness/1`). A tide is final once the quorum (2) has co-signed. A witness never sees receipts or files, only tide hashes, and refuses any tide that does not chain onto the last one it signed, so not even Moon can fork or rewrite the history behind a final tide.
- **`GET /v1/witnesses`** (the list and the quorum), **`POST /v1/witness/cosign`**, a `witnesses` block on every tide (`count`, `quorum`, `final`, `cosignatures`), and **`GET /v1/tideline?after=<lune_index>`** for witnesses catching up.
- **The witness program**: `witness/moon-witness.mjs`, one file, Node 18+, no dependencies. It pins Moon's keys, follows key endorsements, keeps its own record of every co-signature, and raises an alert (exit code 2) if the chain ever breaks.

## 1.12.0 (Moon 05, Lune 24, Year 1928)

- **Keys in hardware**: Moon's receipt keys now live in AWS KMS hardware security modules (FIPS 140-3 Level 3). They were created inside the hardware and can never be exported; every signature KMS returns is checked against the published public key before it is used. New keys: Ed25519 `4844505679003381` and ML-DSA-87 `a18fbf2885d579ac`.
- **Receipts move to `moonmark-receipt/4`**: Ed25519 plus ML-DSA-87 (FIPS 204), the post-quantum parameter set NSA's CNSA 2.0 requires. Signed bytes end with `ml-dsa-87:` + the post-quantum key_id. v1, v2 and v3 receipts stay valid.
- **Key endorsement**: the first keys (Ed25519 `8efd3211b23533ed`, ML-DSA-65 `ba9ac6c331f7528a`) signed a `moon-key-endorsement/1` statement naming the new keys, published in `/v1/keys` and in signed answers. Clients that pin the first keys follow it to trust the new ones. The first keys are retired and only verify older receipts.
- **SDKs**: the Go, Python and Rust SDKs verify v4 receipts (1.1.0). The shared vectors include a v4 receipt.

## 1.11.0 (Moon 05, Lune 10, Year 1928)

- **Stays**: guest passes for short-term rentals that a lock checks offline. `POST /v1/stays` adds a door (time zone, check-in and check-out hours) and returns its key and a PIN secret the lock keeps. `POST /v1/stays/{door}/book` makes a stay with a single-use invite and a 10-digit backup PIN. `POST /v1/stays/{door}/join` binds the stay to the guest's P-256 key and returns a pass: Moon's Ed25519 signature over `moon-stay-pass/1`, door, stay, phone key, and a window (renewed daily by default with `POST /v1/stays/{door}/pass`). The phone signs `moon-stay-code/1|{door}|{stay}|{w}` every 30 seconds; a lock checks the pass, the window, the code and the PIN with only Moon's public key and its own clock.
- **`POST /v1/stays/{door}/lock`** (what a lock saves to work offline, including cancelled stays), **`/log`** (openings the lock sends when online, each signed as `moon-stay-visit/1`), **`/host`**, **`/cancel`** and **`GET /v1/stays/{door}/{stay}`**. Reference pages: moon369.org/host, /stay and /lock.

## 1.10.0 (Moon 05, Lune 10, Year 1928)

- **Passes**: member passes for gyms, clubs and coworking spaces, built on tickets. `POST /v1/passes` opens a place and returns its key (Moon keeps only its SHA-256). `POST /v1/passes/{place}/invite` makes a single-use invite; `POST /v1/passes/{place}/join` binds it to a phone's P-256 key and Moon signs `moon-pass/1` (place, name, pass, key fingerprint, end date). A pass shows the same live code as a ticket and is used at every visit until it ends or is cancelled. `POST /v1/passes/{place}/checkin` refuses a pass that came in less than `passback_min` minutes ago (default 30) and signs each visit as `moon-visit/1`.
- **`POST /v1/passes/{place}/members`**, **`/renew`**, **`/cancel`**, **`/door`** (owner, with the key) and **`GET /v1/passes/{place}/{pass}`** (the member's phone).

## 1.9.0 (Moon 05, Lune 10, Year 1928)

- **Tickets**: tickets that only work on the phone they were issued to. `POST /v1/tickets` opens a ticketed event and returns a door key (Moon keeps only its SHA-256). A guest's phone makes its own P-256 key pair and sends the public half to `POST /v1/tickets/{event}/issue`; Moon signs a `moon-ticket/1` statement naming the event, the ticket and the key's fingerprint. At the door the phone shows a code that changes every 5 seconds: the ticket, the window number (`floor(unix_ms / 5000)`) and the phone's ECDSA P-256 signature over `moon-ticket-code/1|{event}|{ticket}|{window}`. `POST /v1/tickets/{event}/checkin` accepts a code within 3 windows of now, checks the guest in once, and signs a `moon-checkin/1` Moonmark. A screenshot is stale within seconds, and no other phone can make the next code.
- **`POST /v1/tickets/{event}/door`** (the guest list, so a door can check codes with no signal; check-ins made offline are sent later with `late: true`), **`GET /v1/tickets/{event}`** and **`GET /v1/tickets/{event}/{ticket}`**.

## 1.8.0 (Moon 05, Lune 06, Year 1928)

- **Evidence statements**: `POST /v1/evidence` checks a receipt now (signatures, beacon, optional file fingerprint, its place in the Tideline, XRP Ledger and Bitcoin anchors) and returns what it found as a statement signed with Ed25519 and ML-DSA-65. Signed bytes: `moon-evidence/1`, a newline, then the statement as JSON with keys sorted. moon369.org/evidence turns it into a printable report and a bundle anyone can check without Moon.
- **Checkpoints**: while a lune is open, its receipts are locked on the XRP Ledger about once a minute. `POST /v1/tideline/proof` answers `checkpointed` with an inclusion proof before the tide seals.

## 1.7.0 (Moon 05, Lune 05, Year 1928)

- **Tides in Bitcoin**: every tide is also stamped through OpenTimestamps (free, no keys) and confirmed in a Bitcoin block within hours. The daily run upgrades pending proofs. Each tide shows `bitcoin` (status and block height), and `GET /v1/tideline/{lune}.ots` with `GET /v1/tideline/{lune}.txt` let anyone check it with the standard tools: `ots verify -f tide-<lune>.txt tide-<lune>.txt.ots`.

## 1.6.0 (Moon 05, Lune 05, Year 1928)

- **The Tideline**: Moon's public, append-only log. Every signed Moonmark is recorded in its lune (`/v1/sign` returns `tideline`). When a lune ends, Moon seals it into a tide: the Merkle root (RFC 9162) of its receipts, chained to the previous tide, signed with Ed25519 and ML-DSA-65, and anchored on the XRP Ledger.
- **`GET /v1/tideline`**, **`GET /v1/tideline/{lune}`** and **`POST /v1/tideline/proof`** (an inclusion proof for a receipt).

## 1.5.0 (Moon 05, Lune 05, Year 1928)

- **Hybrid receipts (`moonmark-receipt/3`)**: every receipt is signed twice over the same bytes, with Ed25519 and ML-DSA-65 (NIST FIPS 204, post-quantum). A full receipt is valid only if both check out, so it stays unforgeable while either algorithm holds. `/v1/keys` lists both keys; `/v1/verify` returns `signatures` and `post_quantum`.
- **Built to upgrade**: every receipt names its version, and every version ever issued stays verifiable. `/v1/keys` lists `receipts_accepted`.

## 1.4.0 (Moon 05, Lune 05, Year 1928)

- **Receipts v2 (`moonmark-receipt/2`)**: every signed Moonmark now includes the latest drand quicknet round (public randomness from the League of Entropy, a new value every 3 seconds). It can't be known in advance, so the receipt provably wasn't signed before it. The beacon is part of the signed bytes and is checked against drand's public key, offline.
- **`/v1/verify`** returns `not_before` (UTC, Unix ns, round) for v2 receipts. v1 receipts still verify.
- **Signed links** carry the beacon (`r` and `b`), and the Moonmark page shows NOT BEFORE.

## 1.3.0 (Moon 05, Lune 05, Year 1928)

- **API keys**: customers send `Authorization: Bearer <key>` for their own per-minute limit. Keys are stored only as SHA-256 hashes. A switched-off key gets `403 key_disabled`.
- **`GET /v1/me`**: shows your plan and limit.

## 1.2.0 (Moon 05, Lune 05, Year 1928)

- **Illumination**: `phase.illumination` now uses the moon's true phase angle (latitude and distances, Meeus ch. 47-48) and matches PyEphem within 0.05 percentage points across 2000-2050, up from 0.25. `/v1/spec` documents the method under `illumination`.
- **Share images**: `GET /v1/card.png` renders a 1200×630 PNG for any Moonmark. Every moon369.org/m/ link now shows its own card when shared.
- **Card image**: `GET /v1/card.svg` returns the Today on Moon card as an SVG, live or for any moment, embeddable with one img tag.

- **Signed Moonmarks**: `POST /v1/sign` signs a SHA-256 fingerprint at the current moment and returns an Ed25519 receipt. `POST /v1/verify` checks one, and `GET /v1/keys` publishes the public keys so anyone can verify offline. Content never leaves the caller: only the fingerprint is sent.

## 1.1.0 (Moon 05, Lune 04, Year 1928)

Moon is now one thing: the worldwide timestamp, locked to the moon.

- **Removed**: `/v1/light`, `/v1/schedule`, `/v1/sun`, `/v1/seasons/{year}`, and the `tz`, `lat`, `lon` and `sun` parameters. Light, Dark and the sun layer were never announced; they can return through the proposals process.
- **Lune**: the Moon day is called a lune. Field names are unchanged.

## 1.0.0 (Moon 05, Day 04, Year 1928)

The first stable version. From here, v1 only gets additions, never breaking changes.

- **Moon**: the engine and the calendar. 369 lunes in a year, 13 moons of 28 or 29 lunes, locked to the real moon.
- **Moonmark**: one exact moment, `YEAR.MM.DD HH:MM:SS.NNNNNNNNN`, with `moonmark_url` (`https://moon369.org/m/...`) for links and QR codes. `/v1/moonmark`, `/v1/m/{moonmark}`.
- **Light and Dark**: counters from first light and sunset in Moon seconds, needing only `lat` and `lon`. `/v1/light`, `light` on `/v1/now`, `/v1/convert` and `/v1/m/{moonmark}`, and `/v1/schedule?light=06:45`.
- **Seasons**: `/v1/seasons/{year}`.
- **Open tier**: 120 requests a minute per IP, `429` with `Retry-After` past that.
- **Deprecated**: `/v1/sun` (old local clock) still works and returns a `Deprecation` header pointing to `/v1/light`. `/v1/stamp` still works as the old name of `/v1/moonmark`.
