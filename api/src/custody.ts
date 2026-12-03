/**
 * Chain of custody: who held an item, from the moment it was collected to the last handoff.
 *
 * Every step is a small statement (moon-custody/1). Moon signs the SHA-256 of
 * "moon-custody/1\n" + the statement as canonical JSON, like any other fingerprint, and logs it on the Tideline.
 * Each step after the first names the chain (the first step's fingerprint) and the step before it, so the steps
 * form one line that can't be reordered, cut or added to without breaking a link.
 *
 * A handoff takes two steps: the holder signs a "transfer" to someone, and that person signs "receive".
 * Until they do, the chain shows the item in transit. Moon keeps none of it: the chain lives in the file people
 * keep (a .custody.json), and only fingerprints go on the Tideline.
 */
import { createHash } from 'node:crypto';
import { canonical } from './field.js';

export const CUSTODY_FORMAT = 'moon-custody/1';
export const CUSTODY_KINDS = ['start', 'transfer', 'receive', 'check', 'end'] as const;
export type CustodyKind = (typeof CUSTODY_KINDS)[number];

export interface CustodyStatement {
  format: typeof CUSTODY_FORMAT;
  chain: string | null;        // the first step's fingerprint; null on the first step itself
  step: number;                // 1, 2, 3...
  prev: string | null;         // the previous step's fingerprint
  kind: CustodyKind;
  item: { label: string | null; seal: string | null; sha256: string | null } | null;   // only on the first step
  by: string;                  // who is making this step (as stated)
  from: string | null;         // receive: who handed it over
  to: string | null;           // transfer: who it's going to
  place: string | null;
  note: string | null;
  photos: string[];            // SHA-256 fingerprints, never the photos
  written_utc: string | null;  // when the step was written, if it was signed later
}

export class CustodyError extends Error {}

export const stepSha256 = (st: unknown) => createHash('sha256').update(CUSTODY_FORMAT + '\n' + canonical(st), 'utf8').digest('hex');

const HEX = /^[0-9a-f]{64}$/;
const txt = (v: unknown, max: number) => {
  if (typeof v !== 'string') return null;
  const s = v.replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '').trim();
  return s ? s.slice(0, max) : null;
};
const same = (a: string | null | undefined, b: string | null | undefined) => !!a && !!b && a.trim().toLowerCase() === b.trim().toLowerCase();
function writtenUtc(v: unknown): string | null {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/.test(v)) return null;
  const ms = Date.parse(v); if (!Number.isFinite(ms) || ms > Date.now() + 5 * 60000) return null;
  return new Date(ms).toISOString().replace(/\.\d+Z$/, 'Z');
}

/**
 * Builds the next step from a request: { kind, by, to?, from?, place?, note?, photos?, item? (first step), after? (the previous statement) }.
 * Checks what can be checked from the previous step alone; the full chain is checked by checkChain.
 */
export function custodyStep(body: Record<string, unknown>): CustodyStatement {
  const kind = txt(body.kind, 12) as CustodyKind | null;
  if (!kind || !(CUSTODY_KINDS as readonly string[]).includes(kind)) throw new CustodyError('kind must be one of ' + CUSTODY_KINDS.join(', '));
  const by = txt(body.by, 80);
  if (!by) throw new CustodyError('by: who is making this step');
  const photos = Array.isArray(body.photos) ? body.photos.map((p) => (typeof p === 'string' ? p.toLowerCase() : '')) : [];
  if (photos.length > 8 || !photos.every((p) => HEX.test(p))) throw new CustodyError('photos: up to 8 SHA-256 fingerprints. Send fingerprints, never the photos.');
  const base = { format: CUSTODY_FORMAT as typeof CUSTODY_FORMAT, kind, by, from: null as string | null, to: null as string | null, place: txt(body.place, 120), note: txt(body.note, 1000), photos, written_utc: writtenUtc(body.written_utc) };
  const after = body.after && typeof body.after === 'object' ? body.after as CustodyStatement : null;

  if (kind === 'start') {
    if (after) throw new CustodyError('A chain starts once. To add to a chain, send another kind with after: the previous step');
    const it = (body.item && typeof body.item === 'object' ? body.item : {}) as Record<string, unknown>;
    const sha = typeof it.sha256 === 'string' ? it.sha256.toLowerCase() : null;
    if (sha !== null && !HEX.test(sha)) throw new CustodyError('item.sha256 must be a 64-character hex SHA-256');
    const item = { label: txt(it.label, 120), seal: txt(it.seal, 80), sha256: sha };
    if (!item.label && !item.seal && !item.sha256) throw new CustodyError('item: give a label, a seal number or a file fingerprint');
    return { ...base, chain: null, step: 1, prev: null, item };
  }

  if (!after || after.format !== CUSTODY_FORMAT || !Number.isInteger(after.step) || after.step < 1) throw new CustodyError('after: the previous step of the chain (its statement)');
  if (after.kind === 'end') throw new CustodyError('This chain has ended');
  const prevSha = stepSha256(after);
  const chain = after.step === 1 ? prevSha : after.chain;
  if (!chain || !HEX.test(chain)) throw new CustodyError('after: not a step of a chain');
  const st: CustodyStatement = { ...base, chain, step: after.step + 1, prev: prevSha, item: null };
  // Only the holder can hand it on, check it or end the chain. After any step but a transfer, the holder is whoever made it.
  if (kind !== 'receive' && after.kind !== 'transfer' && !same(by, after.by)) throw new CustodyError(`${after.by} holds the item, so only they can ${kind === 'transfer' ? 'hand it on' : kind === 'end' ? 'end the chain' : 'add a check'}`);
  if (kind === 'transfer') {
    st.to = txt(body.to, 80);
    if (!st.to) throw new CustodyError('to: who the item is going to');
    if (after.kind === 'transfer') throw new CustodyError('The last handoff has not been received yet');
    if (same(st.to, by)) throw new CustodyError('to must be someone else');
  } else if (kind === 'receive') {
    if (after.kind !== 'transfer') throw new CustodyError('receive must follow a transfer');
    if (!same(after.to, by)) throw new CustodyError(`This handoff is to ${after.to}, so only they can receive it`);
    st.from = after.by;
  } else if (after.kind === 'transfer') {
    throw new CustodyError(`The item is on its way to ${after.to}. They need to receive it first`);
  }
  return st;
}

type Check = (receipt: unknown, sha: string) => { valid: boolean; reason?: string; utc?: string; moonmark?: string };
export interface ChainStep { statement: CustodyStatement; receipt: Record<string, unknown> }

/**
 * Checks a whole chain: every receipt, every link, the order, and who held the item at each step.
 * Names are as stated by the people who signed; a step signed with a verified Moon key shows that in its registration.
 */
export function checkChain(steps: ChainStep[], check: Check) {
  const issues: { step: number; problem: string }[] = [];
  const out: Record<string, unknown>[] = [];
  let holder: string | null = null, pending: string | null = null, ended = false, chainId: string | null = null, prevSha: string | null = null, lastNs = -1n;
  const item = steps[0]?.statement?.item ?? null;

  steps.forEach((s, i) => {
    const n = i + 1, st = s && s.statement;
    if (!st || st.format !== CUSTODY_FORMAT) { issues.push({ step: n, problem: 'not a moon-custody/1 step' }); out.push({ step: n, valid: false }); return; }
    const sha = stepSha256(st);
    const r = check(s.receipt, sha);
    if (!r.valid) issues.push({ step: n, problem: r.reason === 'content_mismatch' ? 'the receipt is for a different statement: this step was changed after signing' : 'the receipt does not check out' + (r.reason ? ` (${r.reason})` : '') });
    if (st.step !== n) issues.push({ step: n, problem: `numbered ${st.step}, expected ${n}` });
    if (n === 1) {
      if (st.kind !== 'start' || st.prev !== null || st.chain !== null) issues.push({ step: n, problem: 'a chain must begin with a start step' });
      chainId = sha; holder = st.by;
    } else {
      if (st.chain !== chainId) issues.push({ step: n, problem: 'belongs to a different chain' });
      if (st.prev !== prevSha) issues.push({ step: n, problem: 'does not follow the step before it: a step is missing, out of order, or was changed' });
      if (ended) issues.push({ step: n, problem: 'comes after the chain ended' });
      if (st.kind === 'start') issues.push({ step: n, problem: 'a second start' });
      else if (st.kind === 'transfer') {
        if (pending) issues.push({ step: n, problem: `handed on before ${pending} received it` });
        else if (!same(st.by, holder)) issues.push({ step: n, problem: `${st.by} handed it over, but ${holder} held it` });
        pending = st.to;
      } else if (st.kind === 'receive') {
        if (!pending) issues.push({ step: n, problem: 'received, but no handoff was waiting' });
        else if (!same(st.by, pending)) issues.push({ step: n, problem: `received by ${st.by}, but it was handed to ${pending}` });
        else holder = st.by;
        pending = null;
      } else {
        if (pending) issues.push({ step: n, problem: `${st.by} acted while it was on its way to ${pending}` });
        else if (!same(st.by, holder)) issues.push({ step: n, problem: `${st.by} is not the holder (${holder})` });
        if (st.kind === 'end') ended = true;
      }
    }
    const ns = s.receipt && typeof s.receipt.unix_ns === 'string' ? BigInt(s.receipt.unix_ns) : -1n;
    if (r.valid && ns <= lastNs) issues.push({ step: n, problem: 'signed before the step it follows' });
    if (r.valid) lastNs = ns;
    prevSha = sha;
    out.push({ step: n, kind: st.kind, by: st.by, from: st.from, to: st.to, place: st.place, note: st.note, photos: st.photos.length, step_sha256: sha, valid: r.valid, moonmark: r.moonmark ?? null, utc: r.utc ?? null });
  });

  const status = !steps.length ? 'empty' : ended ? 'ended' : pending ? 'in_transit' : 'held';
  return {
    valid: steps.length > 0 && issues.length === 0,
    chain: chainId,
    item,
    status,
    holder: status === 'held' || status === 'ended' ? holder : null,
    in_transit_to: pending,
    count: steps.length,
    steps: out,
    issues,
    names: 'As stated by the people who signed each step.',
  };
}
