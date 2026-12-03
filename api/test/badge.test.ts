import { describe, it, expect } from 'vitest';
import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { Signer, PqSigner } from '../src/receipt';
import { handle } from '../src/index';
import { receiptFromLink } from '../src/badge';

describe('/v1/badge.svg', () => {
  const S = new Signer(generateKeyPairSync('ed25519').privateKey, new PqSigner(new Uint8Array(randomBytes(32))));
  const env = { SIGNER: S };
  const signed = async () => (await (await handle(new Request('https://api.example.org/v1/sign', { method: 'POST', body: JSON.stringify({ sha256: 'e'.repeat(64) }) }), env)).json()) as any;
  const badge = async (link: string, theme = '') => (await handle(new Request('https://api.example.org/v1/badge.svg?link=' + encodeURIComponent(link) + theme), env));

  it('rebuilds the receipt a signed link carries', async () => {
    const s = await signed();
    const r: any = receiptFromLink(s.signed_url);
    expect(r).toMatchObject({ receipt: s.receipt.receipt, sha256: s.receipt.sha256, moonmark: s.receipt.moonmark, unix_ns: s.receipt.unix_ns, key_id: s.receipt.key_id, signature: s.receipt.signature });
    expect(r.pq.key_id).toBe(s.receipt.pq.key_id);
    expect(receiptFromLink('https://evil.example/m/1928.05.22-21.14.41.422071001?s=' + 'e'.repeat(64))).toBeNull();
  });

  it('says VERIFIED BY MOON only for a receipt that checks out', async () => {
    const s = await signed();
    const ok = await badge(s.signed_url);
    expect(ok.headers.get('content-type')).toContain('image/svg+xml');
    const svg = await ok.text();
    expect(svg).toContain('VERIFIED BY MOON');
    expect(svg).toContain(s.receipt.moonmark.slice(0, 19));
    expect(await (await badge(s.signed_url, '&theme=light')).text()).toContain('#F4F1EA');
    // a changed fingerprint, a broken signature, or no link at all
    expect(await (await badge(s.signed_url.replace(/s=e/, 's=f'))).text()).toContain('NOT VERIFIED');
    expect(await (await badge(s.signed_url.replace(/&g=(.)/, (_: string, c: string) => '&g=' + (c === 'A' ? 'B' : 'A')))).text()).toContain('NOT VERIFIED');
    expect(await (await badge('')).text()).toContain('NOT VERIFIED');
  });
});
