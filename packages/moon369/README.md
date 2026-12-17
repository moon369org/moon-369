# moon369

Moon time, offline. The worldwide timestamp, locked to the moon.

Convert any moment to a Moonmark and back, read the moon's phase, and verify signed Moonmarks. Exact to the nanosecond, the same answer as [api.moon369.org](https://moon369.org/api), with no rate limits and no network calls.

```bash
npm install moon369
```

## Moonmarks

```js
import { moonmark, moon, fromMoonmark, moonmarkUrl, moonPhase } from 'moon369';

moonmark();                       // '1928.05.05 06:28:51.840778139' (now)
moonmark(new Date('2026-11-14'));  // any Date, Unix ms, ISO string or Unix ns (bigint)
moon();                           // { cycle: 1928, moon: 5, day: 5, hour: 6, ... }
fromMoonmark('1928.05.05 06:28:51.840778139'); // Unix nanoseconds (bigint)
moonmarkUrl(moonmark());          // 'https://moon369.org/m/1928.05.05-06.28.51.840778139'
moonPhase();                      // { phase: 0.21, illumination: 0.257, name: 'Waxing crescent' }
```

## Command line

```bash
npx moon369 now                         # the current Moonmark
npx moon369 sign dist/app.zip model.bin   # sign files: writes <file>.moonmark.json, prints each proof link
npx moon369 sign --text "We agree to the terms."
npx moon369 watch ./contracts --key $MOON_KEY   # seal every new or changed file, in batches, until stopped
npx moon369 upgrade dist/app.zip          # add Moon's hash-based signature (v6) once the receipt's tide seals
npx moon369 verify dist/app.zip           # VALID: app.zip existed at Moonmark ...
npx moon369 audit                         # re-check every tide in the Tideline from scratch
npx moon369 audit --mirror ./tideline     # ...and keep your own copy, with Bitcoin proofs
```

Only SHA-256 fingerprints are sent. With a key, `sign` sends several files as one batch. `--key` (or `MOON_KEY`) registers under your verified name and lifts the rate limit; `--label` adds a label; `--json` prints machine-readable output. `verify` also reads the GitHub Action's `moon-receipts.json`. `audit` trusts nothing but Moon's public keys: it rebuilds each tide's Merkle root, checks both signatures and the chain, and exits 1 on any problem. In code: `auditTideline({ keys: await fetchKeys() })`. More: https://moon369.org/audit

## The live moon

Moon's own moon, the one on moon369.org: the real phase and tilt, glowing and animated. One script, no build step, drawn in the browser:

```html
<script src="https://cdn.jsdelivr.net/npm/moon369/moon-live.js"></script>
<moon-live size="160"></moon-live>
<moon-live size="160" at="1794700000000"></moon-live>  <!-- another moment, Unix ms -->
<moon-clock size="56"></moon-clock>                    <!-- the live moon beside ticking Moon time -->
```

With a bundler: `import 'moon369/moon-live.js'`. Use it instead of drawing a moon of your own. For a still image, `https://api.moon369.org/v1/moon.svg` returns the same moon.

## Signed Moonmarks

A signed Moonmark proves a file existed at one exact moment. Get one from `POST https://api.moon369.org/v1/sign`, then anyone can check it:

```js
import { verify, fingerprint, fetchKeys } from 'moon369';

const keys = await fetchKeys();                      // once; cache them
const result = await verify(receipt, { keys, content: file });
// { valid: true, moonmark: '1928.05.05 ...', unix_ns: 1794682325123456789n, key_id: '8efd3211b23533ed' }
// or { valid: false, reason: 'bad_signature' | 'content_mismatch' | ... }

await fingerprint(file);  // SHA-256 hex of a Blob, bytes or text: the only thing you send Moon
```

With `keys` passed in, verification is fully offline. Without them, `verify` fetches Moon's public keys once, as a signed answer checked against the keys pinned in this package.

Every receipt also carries the latest round of [drand](https://drand.love) quicknet, public randomness from the League of Entropy that no one can know in advance. `verify` checks it against drand's public key and returns `not_before`: the earliest moment the receipt could have been signed.

Receipts are hybrid: signed with Ed25519 and with ML-DSA, NIST's post-quantum standard (ML-DSA-65 in v3 receipts, ML-DSA-87 in v4, the parameter set NSA's CNSA 2.0 requires). `verify` checks both and returns `post_quantum: true`. Every receipt version Moon has issued stays verifiable.

## Hash-based receipts (v6)

Moon signs each tide, once a lune, with a third key: SLH-DSA-SHA2-256s (FIPS 205), which relies on SHA-256 alone. Once a receipt's tide has sealed, `upgrade()` returns a v6 receipt: the original, its Merkle path into the tide and the tide's hash-based signature. `verify()` checks the whole path and returns `hash_based: true`, so the receipt keeps proving the file existed by the end of that lune even if elliptic curves and lattices both fall.

```js
import { upgrade, verify } from 'moon369';

const up = await upgrade(receipt);          // { status: 'pending', seals_after_utc } until the tide seals
if (up.status === 'upgraded') save(up.receipt);
await verify(up.receipt, { content: file }); // { valid: true, hash_based: true, tide: { lune, hash }, ... }
```

A v6 receipt is about 45 KB, most of it the hash-based signature.

## Sealing in batches

Seal files one at a time in your code; the sealer gathers them, builds one Merkle tree on your machine and asks Moon to sign only its root. Every file still gets its own receipt (`moonmark-receipt/5`), checked offline by `verify` like any other. One request covers any number of files.

```js
import { createSealer, sealMany } from 'moon369';

const moon = createSealer({ key: process.env.MOON_KEY });   // sends a batch every 10,000 files or every second
const receipt = await moon.sealContent(fileBytes);          // or moon.seal(sha256Hex)
await moon.close();                                          // send whatever is waiting

const receipts = await sealMany(listOfSha256s, { key });     // or seal a list in one go
```

A v5 receipt holds the file's fingerprint, its place in the batch (`batch: { root, size, index, proof }`) and the receipt Moon signed over the batch (`sealed`). `verify` checks the proof, that the batch is exactly what Moon signed, and both of Moon's signatures.

## Signed responses

Every JSON answer from Moon's API can come back signed with Moon's own keys (Ed25519 + ML-DSA), bound to your exact request and the time. `signedFetch` asks for one and accepts it only if it checks out against the keys pinned in this package, so a forged HTTPS certificate or a tampered proxy can't fake an answer:

```js
import { signedFetch } from 'moon369';

const result = await signedFetch('/v1/verify', { body: { receipt } });   // throws unless Moon signed it
```

When Moon changes keys, the old keys sign an endorsement of the new ones, and pinned clients follow it. `checkSignedResponse` checks a saved signed answer offline.

## The standard

One cycle, Moon's year, is 13 moons and 369 lunes. (The field is `cycle`; `year` is kept as the same value.) A Moon second is 1.0403730 SI seconds, so 13 lunar months fit one cycle exactly. The date is global: it turns over at the same instant everywhere. Full spec: [moon369.org](https://moon369.org).

Runs in browsers, Node 18+, Deno, Bun and edge runtimes. MIT licensed.
