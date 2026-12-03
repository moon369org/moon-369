/**
 * "Verified by Moon" as an image: GET /v1/badge.svg?link=<a Moon signed link>
 * Moon rebuilds the receipt from the link, checks it with its published keys, and draws
 * VERIFIED BY MOON (with the Moonmark) only when it checks out, NOT VERIFIED otherwise.
 * For places that can't run scripts: READMEs, release notes, package pages, email.
 */
import type { Receipt } from './receipt.js';

const MARK_PATH = /\/m\/(-?\d+\.\d{2}\.\d{2})-(\d{2})\.(\d{2})\.(\d{2})\.(\d{9})$/;

/** The receipt a Moon signed link carries (the same fields the moonmark page reads). */
export function receiptFromLink(href: string): Receipt | null {
  let u: URL;
  try { u = new URL(href); } catch { return null; }
  if (!/(^|\.)moon369\.org$/.test(u.hostname)) return null;
  const q = u.searchParams;
  let m = MARK_PATH.exec(decodeURIComponent(u.pathname));
  const v = q.get('v');
  if (v) m = /^(-?\d+\.\d{2}\.\d{2})-(\d{2})\.(\d{2})\.(\d{2})\.(\d{9})$/.exec(v) ?? m;
  const s = (q.get('s') ?? '').toLowerCase(), un = q.get('u') ?? '', k = q.get('k') ?? '', g = q.get('g') ?? '', rd = q.get('r') ?? '', bs = (q.get('b') ?? '').toLowerCase(), pqk = (q.get('q') ?? '').toLowerCase();
  if (!m || !/^[0-9a-f]{64}$/.test(s) || !/^-?\d+$/.test(un) || !/^[0-9a-f]{16}$/.test(k) || !/^[A-Za-z0-9_-]{40,120}$/.test(g)) return null;
  const rc: Record<string, unknown> = { receipt: 'moonmark-receipt/1', sha256: s, moonmark: `${m[1]} ${m[2]}:${m[3]}:${m[4]}.${m[5]}`, unix_ns: un, key_id: k };
  if (/^\d{1,12}$/.test(rd) && /^[0-9a-f]{96}$/.test(bs)) { rc.receipt = 'moonmark-receipt/2'; rc.beacon = { network: 'drand-quicknet', round: Number(rd), signature: bs }; }
  if (/^[0-9a-f]{16}$/.test(pqk)) { const p87 = q.get('qa') === '87'; rc.receipt = p87 ? 'moonmark-receipt/4' : 'moonmark-receipt/3'; rc.pq = { alg: p87 ? 'ML-DSA-87' : 'ML-DSA-65', key_id: pqk }; }
  rc.signature = g;
  return rc as unknown as Receipt;
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));

/** The badge. Widths are fixed per state so it renders the same without the fonts installed. */
export function badgeSvg(ok: boolean, moonmark: string, light: boolean): string {
  const bg = light ? '#F4F1EA' : '#0B0B0D', fg = light ? '#0B0B0D' : '#E9E4D8', line = light ? '#D8D3C7' : '#2E3035', dim = light ? '#6E6F74' : '#8A8B8F';
  const label = ok ? 'VERIFIED BY MOON' : 'NOT VERIFIED', mark = ok ? moonmark.slice(0, 19) : '';
  const W = ok ? 344 : 172, H = 28;
  const ring = (cx: number) => `<circle cx="${cx}" cy="14" r="6.2" fill="none" stroke="${fg}" stroke-width="1.6"/>`;
  const icon = ok
    ? `<circle cx="42" cy="14" r="6" fill="#7FBF8E"/><path d="M39.2 14.2l1.9 1.9 3.6-3.8" fill="none" stroke="#0B0B0D" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>`
    : `<path d="M39.5 11.5l5 5m0-5l-5 5" stroke="#D9A35F" stroke-width="1.8" stroke-linecap="round"/>`;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(ok ? `Verified by Moon: existed by ${mark} (Moon time)` : 'Not verified by Moon')}">` +
    `<title>${esc(ok ? `Verified by Moon · existed by ${mark} (Moon time)` : 'This receipt does not verify')}</title>` +
    `<rect x=".5" y=".5" width="${W - 1}" height="${H - 1}" rx="13.5" fill="${bg}" stroke="${line}"/>` +
    `${ring(15)}${ring(23)}${icon}` +
    `<text x="56" y="18" fill="${fg}" font-family="Syncopate, Verdana, sans-serif" font-weight="700" font-size="8.6" textLength="${ok ? 148 : 100}" lengthAdjust="spacingAndGlyphs">${label}</text>` +
    (ok ? `<text x="216" y="18" fill="${dim}" font-family="'JetBrains Mono', Menlo, Consolas, monospace" font-size="10" textLength="114" lengthAdjust="spacingAndGlyphs">${esc(mark)}</text>` : '') +
    `</svg>`;
}
