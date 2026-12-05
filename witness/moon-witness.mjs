#!/usr/bin/env node
/**
 * Moon Tideline witness. Checks that every new tide extends the one before it, then co-signs it.
 *
 * A witness never sees receipts or files, only tide hashes. It keeps one thing: the last tide it
 * co-signed. It will never co-sign a tide that does not chain onto that one, so once a few independent
 * witnesses have co-signed a tide, nobody, Moon included, can rewrite or fork the history behind it.
 *
 * Needs Node 18 or later and nothing else.
 *
 *   node moon-witness.mjs init --name your-name      make this witness's key (once)
 *   node moon-witness.mjs run                          check and co-sign new tides every 10 minutes
 *   node moon-witness.mjs once                         check and co-sign once, then exit (for cron)
 *   node moon-witness.mjs status                       show what this witness has co-signed
 *
 * In GitHub Actions or any other scheduler, skip init: set MOON_WITNESS_NAME and MOON_WITNESS_KEY (the
 * private key as base64 PKCS#8 DER, made at moon369.org/witness or by init) and run "once". Moon's keys are
 * pinned on the first run.
 *
 * Options: --dir <folder> (default ./moon-witness-data), --api <url> (default https://api.moon369.org),
 *          --every <seconds> (default 600).
 * Exit codes: 0 ok, 1 error (network, setup), 2 ALERT: Moon published a tide that breaks the chain.
 */
import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, sign, verify } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync, appendFileSync, chmodSync, renameSync } from 'node:fs';
import { join } from 'node:path';

const VERSION = 'moon-witness/1';
const args = process.argv.slice(2);
const cmd = args[0] && !args[0].startsWith('--') ? args[0] : 'help';
const opt = (k, d) => { const i = args.indexOf('--' + k); return i >= 0 && args[i + 1] ? args[i + 1] : d; };
const DIR = opt('dir', process.env.MOON_WITNESS_DIR || './moon-witness-data');
const API = opt('api', process.env.MOON_API || 'https://api.moon369.org').replace(/\/+$/, '');
const EVERY = Math.max(60, Number(opt('every', '600')) || 600);
const F = { key: join(DIR, 'witness-key.pem'), me: join(DIR, 'witness.json'), state: join(DIR, 'state.json'), keys: join(DIR, 'moon-keys.json'), log: join(DIR, 'cosignatures.jsonl'), alert: join(DIR, 'ALERT.json') };

const log = (...a) => console.log(new Date().toISOString(), ...a);
const readJ = (f, d = null) => { try { return JSON.parse(readFileSync(f, 'utf8')); } catch { return d; } };
const writeJ = (f, v) => { writeFileSync(f + '.tmp', JSON.stringify(v, null, 2) + '\n'); renameSync(f + '.tmp', f); };
const sha = (b) => createHash('sha256').update(b).digest('hex');
const keyId = (rawB64u) => sha(Buffer.from(rawB64u, 'base64url')).slice(0, 16);
const edKey = (rawB64u) => createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: rawB64u }, format: 'jwk' });
const edOk = (rawB64u, bytes, sigB64u) => { try { return verify(null, bytes, edKey(rawB64u), Buffer.from(sigB64u, 'base64url')); } catch { return false; } };

async function get(path) {
  const r = await fetch(API + path, { headers: { Accept: 'application/json', 'User-Agent': VERSION } });
  if (!r.ok) throw new Error(`GET ${path}: ${r.status}`);
  return r.json();
}

/** The exact bytes Moon signs for a tide (tideline/1). */
const tideBytes = (t) => Buffer.from(['tideline/1', `lune:${t.lune}`, `index:${t.lune_index}`, `size:${t.size}`, `root:${t.root}`, `prev:${t.prev ?? 'none'}`, `ends:${t.ends_unix_ns}`, `sealed:${t.sealed_unix_ns}`].join('\n'), 'utf8');
/** The bytes a witness signs. */
const cosigBytes = (c) => Buffer.from([VERSION, `witness:${c.witness}`, `key:${c.key_id}`, `lune:${c.lune}`, `index:${c.lune_index}`, `tide:${c.tide}`, `time:${c.time}`].join('\n'), 'utf8');
/** A key endorsement: Moon's earlier keys vouching for new ones. */
const endorsementBytes = (e) => Buffer.from(['moon-key-endorsement/1', 'unix_ns:' + e.unix_ns, ...e.keys.map((k) => `key:${k.alg}:${k.key_id}:${k.public_key}`), 'by:' + e.by.key_id, `${e.by.pq.alg.toLowerCase()}:${e.by.pq.key_id}`].join('\n'), 'utf8');

// ---------- Moon's keys: pinned at init, new ones accepted only when a pinned key endorsed them ----------
function trusted() { return readJ(F.keys, { keys: {} }).keys; }
async function learnKeys() {
  const have = trusted();
  const b = await get('/v1/keys');
  let added = 0;
  for (let pass = 0; pass < 5; pass++) {
    let more = false;
    for (const e of b.endorsements || []) {
      const by = have[e.by?.key_id];
      if (!by || by.alg !== 'Ed25519' || !edOk(by.public_key, endorsementBytes(e), e.by.signature)) continue;
      for (const k of e.keys) if (!have[k.key_id] && keyId(k.public_key) === k.key_id) { have[k.key_id] = { alg: k.alg, public_key: k.public_key, endorsed_by: e.by.key_id }; added++; more = true; }
    }
    if (!more) break;
  }
  if (added) { writeJ(F.keys, { keys: have }); log(`learned ${added} new Moon key(s) from endorsements`); }
  return have;
}

// ---------- commands ----------
async function init() {
  const name = opt('name', '');
  if (!/^[a-z0-9-]{2,40}$/.test(name)) throw new Error('Pick a short --name: lowercase letters, digits and dashes, like "acme-lab"');
  mkdirSync(DIR, { recursive: true });
  if (existsSync(F.key)) throw new Error(`${F.key} already exists. This witness already has a key.`);
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  writeFileSync(F.key, privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 });
  try { chmodSync(F.key, 0o600); } catch { /* Windows */ }
  const raw = publicKey.export({ format: 'jwk' }).x;
  const me = { name, key_id: keyId(raw), public_key: raw, api: API };
  writeJ(F.me, me);
  // Pin Moon's current keys now. Later keys are trusted only when these endorse them.
  const b = await get('/v1/keys');
  const keys = {};
  for (const k of b.keys) if (keyId(k.public_key) === k.key_id) keys[k.key_id] = { alg: k.alg, public_key: k.public_key, status: k.status };
  writeJ(F.keys, { pinned_utc: new Date().toISOString(), keys });
  console.log(`\nWitness "${name}" is ready. Its private key is in ${F.key}. Keep it safe, and never share it.\n`);
  console.log('Send this to moon369org@proton.me to be added as a witness:\n');
  console.log(JSON.stringify({ name, key_id: me.key_id, public_key: raw, operator: 'Your organization or name', url: 'Where you publish about this witness (optional)' }, null, 2));
  console.log(`\nThen run: node moon-witness.mjs run${DIR !== './moon-witness-data' ? ' --dir ' + DIR : ''}\n`);
}

function alert(reason, tide, state) {
  const a = { alert: 'The Tideline broke its chain. This witness refused to co-sign.', reason, tide, last_cosigned: state, at_utc: new Date().toISOString() };
  writeJ(F.alert, a);
  console.error('\n*** ALERT ***', reason, '\nSaved to', F.alert, '\nPlease email moon369org@proton.me and publish this file. Do not delete state.json.\n');
  process.exitCode = 2;
}

/** Check one tide against the last co-signed one. Returns a reason it is wrong, or null. */
function check(t, state, keys) {
  if (!t || t.tideline !== 'tideline/1') return 'not a tide';
  if (sha(tideBytes(t)) !== t.hash) return 'the tide hash does not match its contents';
  const k = keys[t.key_id];
  if (!k || k.alg !== 'Ed25519') return `signed with a key this witness does not trust (${t.key_id})`;
  if (!edOk(k.public_key, tideBytes(t), t.signature)) return "Moon's signature on the tide does not check out";
  if (state) {
    if (t.lune_index !== state.lune_index + 1) return `expected the tide after index ${state.lune_index}, got ${t.lune_index}`;
    if ((t.prev ?? null) !== state.hash) return `prev is ${t.prev}, but the last tide this witness co-signed is ${state.hash}`;
  }
  return null;
}

async function cosign(t, me, priv) {
  const c = { witness: me.name, key_id: me.key_id, lune: t.lune, lune_index: t.lune_index, tide: t.hash, time: Math.floor(Date.now() / 1000) };
  const signature = sign(null, cosigBytes(c), priv).toString('base64url');
  appendFileSync(F.log, JSON.stringify({ ...c, signature }) + '\n');   // this witness's own public record
  const r = await fetch(API + '/v1/witness/cosign', { method: 'POST', headers: { 'Content-Type': 'application/json', 'User-Agent': VERSION },
    body: JSON.stringify({ witness: me.name, lune: t.lune, tide: t.hash, time: c.time, signature }) });
  const b = await r.json().catch(() => ({}));
  if (!r.ok) log(`co-signed ${t.lune} but Moon did not accept it (${r.status}: ${b.error?.message || 'no reason'}). It is kept in ${F.log}.`);
  else log(`co-signed tide ${t.lune} (${t.size} receipts) · ${b.count}/${b.quorum} witnesses${b.final ? ' · final' : ''}`);
}

/** The witness's key and name: from init's files, or from MOON_WITNESS_KEY and MOON_WITNESS_NAME. */
async function identity() {
  const envKey = (process.env.MOON_WITNESS_KEY || '').trim(), envName = (process.env.MOON_WITNESS_NAME || '').trim();
  if (envKey) {
    if (!/^[a-z0-9-]{2,40}$/.test(envName)) throw new Error('Set MOON_WITNESS_NAME to this witness\'s name: lowercase letters, digits and dashes');
    let priv;
    try { priv = envKey.includes('BEGIN') ? createPrivateKey(envKey) : createPrivateKey({ key: Buffer.from(envKey, 'base64'), format: 'der', type: 'pkcs8' }); }
    catch { throw new Error('MOON_WITNESS_KEY is not an Ed25519 private key (base64 PKCS#8)'); }
    if (priv.asymmetricKeyType !== 'ed25519') throw new Error('MOON_WITNESS_KEY must be an Ed25519 key');
    const raw = createPublicKey(priv).export({ format: 'jwk' }).x;
    const me = { name: envName, key_id: keyId(raw), public_key: raw, api: API };
    mkdirSync(DIR, { recursive: true });
    writeJ(F.me, me);   // public data only: a record of who this witness is
    if (!existsSync(F.keys)) {
      const b = await get('/v1/keys'), keys = {};
      for (const k of b.keys) if (keyId(k.public_key) === k.key_id) keys[k.key_id] = { alg: k.alg, public_key: k.public_key, status: k.status };
      writeJ(F.keys, { pinned_utc: new Date().toISOString(), keys });
      log(`pinned ${Object.keys(keys).length} Moon keys`);
    }
    return { me, priv };
  }
  const me = readJ(F.me), keyPem = existsSync(F.key) ? readFileSync(F.key) : null;
  if (!me || !keyPem) throw new Error(`No witness here. Run: node moon-witness.mjs init --name your-name${DIR !== './moon-witness-data' ? ' --dir ' + DIR : ''}, or set MOON_WITNESS_NAME and MOON_WITNESS_KEY`);
  return { me, priv: createPrivateKey(keyPem) };
}

async function once() {
  if (existsSync(F.alert)) { console.error(`This witness raised an alert (${F.alert}). It will not co-sign until a person has looked into it and removed that file.`); process.exitCode = 2; return; }
  const { me, priv } = await identity();
  let state = readJ(F.state);
  let keys = trusted();
  let tides;
  if (!state) {
    // First run: start from the newest tide (trust on first use). Everything after it must chain on.
    const b = await get('/v1/tideline');
    tides = b.head ? [b.head] : [];
    if (!tides.length) { log('No sealed tides yet.'); return; }
  } else {
    tides = (await get(`/v1/tideline?after=${state.lune_index}&limit=100`)).tides || [];
  }
  for (const t of tides) {
    if (!keys[t.key_id]) keys = await learnKeys();
    const why = check(t, state, keys);
    if (why) return alert(why, t, state);
    await cosign(t, me, priv);
    state = { lune: t.lune, lune_index: t.lune_index, hash: t.hash, cosigned_utc: new Date().toISOString() };
    writeJ(F.state, state);
  }
  if (!tides.length) log(`up to date at ${state.lune} (${state.hash.slice(0, 16)}…)`);
}

async function run() {
  log(`witness running against ${API}, checking every ${EVERY}s`);
  for (;;) {
    try { await once(); } catch (e) { log('error:', e.message); }
    if (process.exitCode === 2) return;
    await new Promise((r) => setTimeout(r, EVERY * 1000));
  }
}

function status() {
  const me = readJ(F.me), st = readJ(F.state);
  if (!me) return console.log('No witness here yet.');
  console.log(JSON.stringify({ witness: me.name, key_id: me.key_id, api: me.api, last_cosigned: st, alert: existsSync(F.alert) ? readJ(F.alert) : null }, null, 2));
}

const C = { init, run, once, status };
if (!C[cmd]) {
  console.log('Moon Tideline witness\n\n  node moon-witness.mjs init --name your-name\n  node moon-witness.mjs run\n  node moon-witness.mjs once\n  node moon-witness.mjs status\n\nOptions: --dir <folder>  --api <url>  --every <seconds>');
} else {
  Promise.resolve(C[cmd]()).catch((e) => { console.error(e.message); process.exitCode = process.exitCode || 1; });
}
