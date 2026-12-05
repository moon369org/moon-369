# Moon Tideline witness

The Tideline is Moon's public proofchain: every lune, Moon seals the receipts it signed into a tide,
and every tide carries the hash of the tide before it. Witnesses make sure that chain is never
rewritten. A witness checks each new tide, confirms it extends the last one the witness co-signed,
and co-signs it. A tide is **final** once two witnesses have co-signed it.

A witness keeps only one thing: the last tide it co-signed. It never co-signs a tide that doesn't
chain onto that one. So once independent witnesses have co-signed a tide, nobody, Moon included,
can fork, backdate or quietly rewrite the history behind it.

A witness never sees receipts, files or anyone's data. It sees tide hashes, and nothing else.

## Run one on GitHub, free

GitHub can run your witness every 10 minutes, even when your computer is off. Your key is made on your
own computer; it is never made or shown by any Moon website.

1. Make your key: `node moon-witness.mjs init --name your-name` (see below). Email the public details it
   prints to moon369org@proton.me.
2. Create a new **public** GitHub repository.
3. Add [`github/moon-witness.yml`](github/moon-witness.yml) to it as `.github/workflows/moon-witness.yml`,
   and change `your-name` to the name you gave `init`. It downloads this program at a pinned commit and
   checks its SHA-256 before running it.
4. In the repository's **Settings → Secrets and variables → Actions**, add a secret named
   `MOON_WITNESS_KEY` whose value is the whole content of `moon-witness-data/witness-key.pem`.
   GitHub keeps it encrypted. Never commit that file.

Each run commits the witness's record (`cosignatures.jsonl`, `state.json`) to `moon-witness-data/`.

## Run one on your own machine

You need Node 18 or later and nothing else: `moon-witness.mjs` is one file with no dependencies.

```sh
node moon-witness.mjs init --name your-name   # once: makes this witness's key
node moon-witness.mjs run                       # checks and co-signs new tides every 10 minutes
```

`init` prints your witness's public key. Email it to moon369org@proton.me with your
organization's name. Once it is added to the list (a public commit to `api/src/witnesses.ts`), your
co-signatures count toward finality.

Prefer cron? `node moon-witness.mjs once` checks, co-signs and exits. Run it every 10 minutes or so.
`node moon-witness.mjs status` shows the last tide this witness co-signed.

Options: `--dir <folder>` (default `./moon-witness-data`), `--api <url>`, `--every <seconds>`.

## What it keeps

In `moon-witness-data/`:

| File | What it is |
|---|---|
| `witness-key.pem` | This witness's Ed25519 private key. Keep it safe and private. |
| `witness.json` | Its name and public key. |
| `moon-keys.json` | Moon's public keys, pinned when you ran `init`. New Moon keys are trusted only when a pinned key has endorsed them. |
| `state.json` | The last tide this witness co-signed. |
| `cosignatures.jsonl` | Every co-signature it made. This is your own record: publish it if you like. |
| `ALERT.json` | Only if something went wrong (see below). |

## If it raises an alert

If Moon publishes a tide that does not chain onto the last one your witness co-signed, or whose
signature or hash does not check out, the witness refuses to co-sign, writes `ALERT.json` and exits
with code 2. It will not co-sign again until a person has looked into it and removed that file.

An alert is the whole point of a witness. Please email moon369org@proton.me and publish the file.
Don't delete `state.json`: it is your evidence of what the chain looked like.

## What a co-signature is

The witness signs these bytes (UTF-8, one field per line) with its Ed25519 key:

```
moon-witness/1
witness:<name>
key:<witness key_id>
lune:<YEAR.MM.DD>
index:<lune_index>
tide:<tide hash>
time:<unix seconds when the witness signed>
```

`key_id` is the first 16 hex characters of the SHA-256 of the raw public key. Anyone can check a
co-signature offline with the witness's public key, listed at
[api.moon369.org/v1/witnesses](https://api.moon369.org/v1/witnesses). Each tide at
`/v1/tideline/{lune}` lists its co-signatures and whether it is final.
