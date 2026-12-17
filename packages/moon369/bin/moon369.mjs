#!/usr/bin/env node
// moon369: Moon time and signed Moonmarks from the command line. Only SHA-256 fingerprints leave your machine.
//   npx moon369 now                          the current Moonmark
//   npx moon369 sign <files...>               sign files; writes <file>.moonmark.json and prints each proof link
//   npx moon369 sign --text "any text"        sign text exactly as given
//   npx moon369 watch <folder> [--every 5]    seal every new or changed file in the folder, in batches, until stopped
//   npx moon369 upgrade <files...>             add Moon's hash-based signature to receipts (v6) once their tide is sealed
//   npx moon369 verify <file> [receipt]       check a file against its receipt (default <file>.moonmark.json)
//   npx moon369 audit [--mirror dir] [--from lune]  check the whole Tideline yourself; optionally keep a copy
// Options: --key <api key> (or MOON_KEY), --label <text>, --json. MOON_API changes the API base.
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { readFile, writeFile, stat, mkdir, readdir } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { moonmark, verify, fetchKeys, auditTideline, tideBytes, sealMany, createSealer, upgrade } from '../dist/index.js';

const API = (process.env.MOON_API || 'https://api.moon369.org').replace(/\/$/, '');
const argv = process.argv.slice(2);
const flag = (k) => { const i = argv.indexOf('--' + k); if (i < 0) return undefined; const v = argv[i + 1]; argv.splice(i, 2); return v; };
const bool = (k) => { const i = argv.indexOf('--' + k); if (i < 0) return false; argv.splice(i, 1); return true; };
const cmd = argv.shift();
const mirror = flag('mirror'), from = flag('from'), every = Number(flag('every') || 5);
const key = flag('key') || process.env.MOON_KEY, label = flag('label'), text = flag('text'), asJson = bool('json');
const die = (m, code = 1) => { console.error(m); process.exit(code); };

const shaFile = (f) => new Promise((ok, no) => { const h = createHash('sha256'); createReadStream(f).on('data', (d) => h.update(d)).on('end', () => ok(h.digest('hex'))).on('error', no); });

async function sign(sha256, lab) {
  const r = await fetch(API + '/v1/sign', { method: 'POST', headers: { 'Content-Type': 'application/json', ...(key ? { Authorization: 'Bearer ' + key } : {}) },
    body: JSON.stringify({ sha256, ...(lab ? { label: lab.slice(0, 120) } : {}) }) });
  const b = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(r.status === 429 ? 'Moon is rate-limiting this address. Wait a minute, or add a free key: https://moon369.org/api#key' : (b?.error?.message || 'Moon returned ' + r.status));
  return b;
}

if (cmd === 'now') {
  console.log(moonmark());
} else if (cmd === 'sign') {
  if (text === undefined && !argv.length) die('Usage: moon369 sign <files...>  or  moon369 sign --text "..."', 2);
  const out = [];
  if (text !== undefined) {
    const sha = createHash('sha256').update(text, 'utf8').digest('hex'), b = await sign(sha, label);
    out.push({ text: true, sha256: sha, moonmark: b.receipt.moonmark, signed_url: b.signed_url, receipt: b.receipt });
  }
  for (const f of argv) { const st = await stat(f).catch(() => null); if (!st || !st.isFile()) die(`Not a file: ${f}`, 2); }
  if (key && argv.length > 1) {
    // With a key, many files go to Moon as one batch: one request, one signature, a v5 receipt for each file.
    const shas = [];
    for (const f of argv) shas.push(await shaFile(f));
    const rs = await sealMany(shas, { key, api: API, label: label || `${argv.length} files` }).catch((e) => die(e.message));
    for (const [i, f] of argv.entries()) {
      await writeFile(f + '.moonmark.json', JSON.stringify(rs[i], null, 2) + '\n');
      out.push({ file: f, sha256: shas[i], moonmark: rs[i].moonmark, signed_url: 'https://moon369.org/verify', receipt: rs[i] });
    }
    if (!asJson) console.log(`Sealed ${argv.length} files in one batch.`);
  } else for (const f of argv) {
    const sha = await shaFile(f), b = await sign(sha, label ? `${label} ${basename(f)}` : basename(f));
    await writeFile(f + '.moonmark.json', JSON.stringify(b.receipt, null, 2) + '\n');
    out.push({ file: f, sha256: sha, moonmark: b.receipt.moonmark, signed_url: b.signed_url, receipt: b.receipt });
  }
  if (asJson) console.log(JSON.stringify(out, null, 2));
  else for (const o of out) console.log(`${o.file ?? 'text'}  ${o.moonmark.slice(0, 19)}  ${o.signed_url}${o.file ? `\n  receipt: ${o.file}.moonmark.json` : `\n  receipt: ${JSON.stringify(o.receipt)}`}`);
} else if (cmd === 'watch') {
  // Seal every new or changed file under a folder, in batches, until stopped. Receipts go next to each file.
  const dir = argv[0];
  if (!dir) die('Usage: moon369 watch <folder> [--every 5]   (needs --key or MOON_KEY)', 2);
  if (!key) die('watch seals in batches, which needs an API key: --key <key> or MOON_KEY. Get one: https://moon369.org/api#key', 2);
  const st0 = await stat(dir).catch(() => null);
  if (!st0 || !st0.isDirectory()) die(`Not a folder: ${dir}`, 2);
  const sealer = createSealer({ key, api: API, label: label || `watch ${basename(dir)}`, maxItems: 10000, maxWaitMs: 1000 });
  const seen = new Map();   // path -> "size:mtime" already sealed or in flight
  const files = async (d) => {
    const out = [];
    for (const e of await readdir(d, { withFileTypes: true }).catch(() => [])) {
      if (e.name.startsWith('.')) continue;
      if (e.isDirectory()) out.push(...await files(join(d, e.name)));
      else if (e.isFile() && !e.name.endsWith('.moonmark.json')) out.push(join(d, e.name));
    }
    return out;
  };
  const sealed = async (f, sha) => { try { const r = JSON.parse(await readFile(f + '.moonmark.json', 'utf8')); return r && r.sha256 === sha; } catch { return false; } };
  let total = 0;
  const scan = async () => {
    for (const f of await files(dir)) {
      const st = await stat(f).catch(() => null); if (!st) continue;
      const tag = st.size + ':' + st.mtimeMs; if (seen.get(f) === tag) continue;
      seen.set(f, tag);
      const sha = await shaFile(f).catch(() => null); if (!sha || await sealed(f, sha)) continue;
      sealer.seal(sha).then(async (r) => {
        await writeFile(f + '.moonmark.json', JSON.stringify(r, null, 2) + '\n'); total++;
        if (!asJson) console.log(`sealed  ${r.moonmark.slice(0, 19)}  ${f}`); else console.log(JSON.stringify({ file: f, sha256: sha, moonmark: r.moonmark }));
      }, (e) => { seen.delete(f); console.error(`could not seal ${f}: ${e.message}`); });
    }
  };
  if (!asJson) console.log(`Watching ${dir}. New and changed files are sealed in batches. Ctrl+C to stop.`);
  const stop = async () => { await sealer.close(); if (!asJson) console.log(`\nStopped. ${total} files sealed.`); process.exit(0); };
  process.on('SIGINT', stop); process.on('SIGTERM', stop);
  for (;;) { await scan().catch((e) => console.error(e.message)); await new Promise((r) => setTimeout(r, Math.max(1, every) * 1000)); }
} else if (cmd === 'upgrade') {
  // Upgrade receipts to v6: each gets a hash-only proof up to Moon's SLH-DSA signature on its tide.
  if (!argv.length) die('Usage: moon369 upgrade <file or receipt.json>...', 2);
  const out = [];
  for (const a of argv) {
    const path = a.endsWith('.json') ? a : a + '.moonmark.json';
    let r; try { r = JSON.parse(await readFile(path, 'utf8')); } catch { console.error(`No receipt at ${path}`); out.push({ file: a, status: 'missing' }); continue; }
    if (r && r.receipt && typeof r.receipt === 'object') r = r.receipt;
    if (r.receipt === 'moonmark-receipt/6') { out.push({ file: a, status: 'already' }); if (!asJson) console.log(`already v6  ${a}`); continue; }
    const res = await upgrade(r, { api: API }).catch((e) => ({ status: 'error', error: e.message }));
    if (res.status === 'upgraded') {
      await writeFile(path, JSON.stringify(res.receipt, null, 2) + '\n');
      if (!asJson) console.log(`upgraded    ${a}  (tide ${res.receipt.tide.lune})`);
    } else if (res.status === 'pending') { if (!asJson) console.log(`pending     ${a}  ${res.seals_after_utc ? 'its tide seals ' + res.seals_after_utc : (res.note ?? '')}`); }
    else console.error(`could not upgrade ${a}: ${res.error}`);
    out.push({ file: a, status: res.status });
  }
  if (asJson) console.log(JSON.stringify(out, null, 2));
  process.exit(out.some((x) => x.status === 'error' || x.status === 'missing') ? 1 : 0);
} else if (cmd === 'verify') {
  const [f, rf] = argv;
  if (!f) die('Usage: moon369 verify <file> [receipt.json]', 2);
  let rc = JSON.parse(await readFile(rf || f + '.moonmark.json', 'utf8'));
  if (rc && typeof rc.receipt === 'object') rc = rc.receipt;                                    // {receipt: {...}} wrappers
  if (rc && Array.isArray(rc.files)) rc = (rc.files.find((x) => basename(x.path) === basename(f)) || {}).receipt;   // the Action's moon-receipts.json
  const keys = await fetchKeys(API + '/v1/keys');
  const res = await verify(rc, { keys, sha256: await shaFile(f) });
  if (asJson) console.log(JSON.stringify(res, (k, v) => typeof v === 'bigint' ? v.toString() : v, 2));
  else if (res.valid) console.log(`VALID: ${basename(f)} existed at Moonmark ${res.moonmark}. The file matches and Moon's signatures check out.${res.hash_based ? ` It is also in tide ${res.tide.lune}, signed with Moon's hash-based key.` : ''}`);
  else console.log(`INVALID: ${res.reason.replace(/_/g, ' ')}`);
  process.exit(res.valid ? 0 : 1);
} else if (cmd === 'audit') {
  // Trust nothing but the public keys: re-hash every tide's entries, check its signatures and the chain.
  const keys = await fetchKeys(API + '/v1/keys');
  if (mirror) await mkdir(mirror, { recursive: true });
  if (!asJson) console.log(`Auditing the Tideline at ${API}${from ? ' from ' + from : ''}…`);
  const rep = await auditTideline({ api: API, keys, from, onTide: async (t) => {
    if (!asJson) console.log(`${t.ok ? 'OK ' : 'BAD'}  ${t.lune}  ${t.status.padEnd(7)}  ${String(t.size).padStart(6)} receipts${t.bitcoin ? '  bitcoin ' + t.bitcoin : ''}${t.ok ? '' : '\n     ' + t.problems.join('\n     ')}`);
  } });
  if (mirror) for (const t of rep.tides) if (t.tide) {
    await writeFile(join(mirror, `tide-${t.lune}.json`), JSON.stringify(t.tide, null, 2) + '\n');
    await writeFile(join(mirror, `tide-${t.lune}.txt`), tideBytes(t.tide));
    if (t.bitcoin) { const r = await fetch(`${API}/v1/tideline/${t.lune}.ots`); if (r.ok) await writeFile(join(mirror, `tide-${t.lune}.txt.ots`), new Uint8Array(await r.arrayBuffer())); }
  }
  if (asJson) console.log(JSON.stringify({ ...rep, tides: rep.tides.map(({ tide, ...x }) => x) }, null, 2));
  else {
    console.log(rep.ok ? `\nALL GOOD: ${rep.checked} lunes, ${rep.sealed} sealed tides, ${rep.receipts} receipts. Every root, signature and link checks out.` : `\nPROBLEMS FOUND (${rep.problems.length}):\n  ${rep.problems.join('\n  ')}`);
    if (mirror) console.log(`Mirror written to ${mirror}. Check a Bitcoin proof with: ots verify ${join(mirror, 'tide-<lune>.txt.ots')}`);
  }
  process.exit(rep.ok ? 0 : 1);
} else {
  console.log('moon369: Moon time and signed Moonmarks\n  moon369 now\n  moon369 sign <files...>  |  moon369 sign --text "..."\n  moon369 watch <folder> [--every 5]\n  moon369 upgrade <files...>\n  moon369 verify <file> [receipt.json]\n  moon369 audit [--mirror <dir>] [--from <lune>]\nOptions: --key <api key> (or MOON_KEY), --label <text>, --json   Docs: https://moon369.org/api');
  process.exit(cmd ? 2 : 0);
}
