/**
 * Quantum check: is a website's connection post-quantum?
 *
 * Moon opens two TLS handshakes to the site on port 443 and sends nothing else:
 *   1. a normal one, to read the TLS version and the certificate;
 *   2. one that offers only the hybrid post-quantum key exchange X25519MLKEM768. If the site completes it,
 *      its connections are protected against "harvest now, decrypt later".
 * The certificate's own signature is reported too. Public certificate authorities don't issue post-quantum
 * certificates yet, so a classical one is expected today.
 *
 * Only public hostnames are checked: every address the name resolves to must be public, and Moon connects to
 * the address it checked, so the check can't be pointed at private networks.
 */
import { connect, checkServerIdentity, type TLSSocket, type PeerCertificate } from 'node:tls';
import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { X509Certificate } from 'node:crypto';

export const PQ_GROUP = 'X25519MLKEM768';
const CLASSIC = 'X25519:P-256:P-384';
export class QCheckError extends Error {}

/** Accepts "example.com", "https://example.com/path", "Example.COM." and returns the bare hostname. */
export function hostOf(input: string): string {
  let s = String(input || '').trim().toLowerCase();
  if (!s) throw new QCheckError('Enter a website, like example.com');
  if (!/^[a-z][a-z0-9+.-]*:\/\//.test(s)) s = 'https://' + s;
  let u: URL;
  try { u = new URL(s); } catch { throw new QCheckError('That is not a website address'); }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') throw new QCheckError('Enter a website, like example.com');
  if (u.port && u.port !== '443') throw new QCheckError('Moon checks websites on the standard port only');
  const h = u.hostname.replace(/\.$/, '');
  if (isIP(h) || h.startsWith('[')) throw new QCheckError('Enter a website name, not an IP address');
  if (!/^(?=.{4,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]$/.test(h)) throw new QCheckError('That is not a website address');
  if (/(^|\.)(localhost|local|internal|intranet|home|lan|corp|test|invalid|example)$/.test(h)) throw new QCheckError('Moon checks public websites only');
  return h;
}

/** True for addresses on the public internet; false for private, loopback, link-local, multicast and reserved ranges. */
export function isPublicIp(ip: string): boolean {
  if (isIP(ip) === 4) {
    const [a, b] = ip.split('.').map(Number);
    if (a === 0 || a === 10 || a === 127 || a >= 224) return false;
    if (a === 100 && b >= 64 && b <= 127) return false;     // carrier-grade NAT
    if (a === 169 && b === 254) return false;               // link-local and cloud metadata
    if (a === 172 && b >= 16 && b <= 31) return false;
    if (a === 192 && b === 168) return false;
    if (a === 198 && (b === 18 || b === 19)) return false;
    if (/^(192\.0\.0|192\.0\.2|198\.51\.100|203\.0\.113)\./.test(ip)) return false;   // reserved and documentation ranges
    return true;
  }
  if (isIP(ip) === 6) {
    const x = ip.toLowerCase();
    if (x === '::' || x === '::1') return false;
    if (x.startsWith('::ffff:')) return isPublicIp(x.slice(7));
    if (/^f[c-d]/.test(x) || /^fe[89ab]/.test(x) || x.startsWith('ff') || x.startsWith('2001:db8') || x.startsWith('64:ff9b') || x.startsWith('100:')) return false;
    return true;
  }
  return false;
}

// Certificate signature algorithms, by OID. The DER is read directly: Node does not report it.
const SIG_OID: Record<string, { name: string; pq: boolean }> = {
  '1.2.840.113549.1.1.5': { name: 'RSA with SHA-1', pq: false },
  '1.2.840.113549.1.1.11': { name: 'RSA with SHA-256', pq: false },
  '1.2.840.113549.1.1.12': { name: 'RSA with SHA-384', pq: false },
  '1.2.840.113549.1.1.13': { name: 'RSA with SHA-512', pq: false },
  '1.2.840.113549.1.1.10': { name: 'RSA-PSS', pq: false },
  '1.2.840.10045.4.3.2': { name: 'ECDSA with SHA-256', pq: false },
  '1.2.840.10045.4.3.3': { name: 'ECDSA with SHA-384', pq: false },
  '1.2.840.10045.4.3.4': { name: 'ECDSA with SHA-512', pq: false },
  '1.3.101.112': { name: 'Ed25519', pq: false },
  '1.3.101.113': { name: 'Ed448', pq: false },
  '2.16.840.1.101.3.4.3.17': { name: 'ML-DSA-44', pq: true },
  '2.16.840.1.101.3.4.3.18': { name: 'ML-DSA-65', pq: true },
  '2.16.840.1.101.3.4.3.19': { name: 'ML-DSA-87', pq: true },
};
/** The signatureAlgorithm OID of an X.509 certificate (the second element of the outer SEQUENCE). */
export function certSigOid(der: Uint8Array): string | null {
  try {
    let i = 0;
    const len = () => { let l = der[i++]; if (l & 0x80) { let n = l & 0x7f; l = 0; while (n--) l = (l << 8) | der[i++]; } return l; };
    if (der[i++] !== 0x30) return null; len();          // Certificate
    if (der[i++] !== 0x30) return null; { const l = len(); i += l; }   // tbsCertificate, skipped
    if (der[i++] !== 0x30) return null; len();          // signatureAlgorithm
    if (der[i++] !== 0x06) return null; const n = len();
    const b = der.subarray(i, i + n), out = [Math.floor(b[0] / 40), b[0] % 40];
    let v = 0;
    for (let k = 1; k < b.length; k++) { v = v * 128 + (b[k] & 0x7f); if (!(b[k] & 0x80)) { out.push(v); v = 0; } }
    return out.join('.');
  } catch { return null; }
}

function keyText(x: X509Certificate): string {
  const k = x.publicKey, d = k.asymmetricKeyDetails ?? {};
  const t = k.asymmetricKeyType;
  if (t === 'rsa' || t === 'rsa-pss') return `RSA ${d.modulusLength ?? ''}`.trim();
  if (t === 'ec') return `ECDSA ${({ prime256v1: 'P-256', secp384r1: 'P-384', secp521r1: 'P-521' } as Record<string, string>)[d.namedCurve ?? ''] ?? d.namedCurve ?? ''}`.trim();
  if (t === 'ed25519') return 'Ed25519';
  return String(t ?? 'unknown').toUpperCase();
}

export interface Handshake { ok: boolean; error?: string; protocol?: string | null; group?: string | null; cert?: PeerCertificate; authorized?: boolean; authError?: string | null }
export interface QDeps {
  resolve(host: string): Promise<string[]>;
  handshake(ip: string, host: string, groups: string, timeoutMs: number): Promise<Handshake>;
}

export const realDeps: QDeps = {
  async resolve(host) { return (await lookup(host, { all: true, verbatim: true })).map((a) => a.address); },
  handshake(ip, host, groups, timeoutMs) {
    return new Promise((done) => {
      let s: TLSSocket | null = null, over = false;
      const finish = (h: Handshake) => { if (over) return; over = true; try { s?.destroy(); } catch { /* closed */ } done(h); };
      const timer = setTimeout(() => finish({ ok: false, error: 'timeout' }), timeoutMs);
      try {
        s = connect({ host: ip, port: 443, servername: host, rejectUnauthorized: false, ecdhCurve: groups, minVersion: 'TLSv1.2', ALPNProtocols: ['http/1.1'] }, () => {
          clearTimeout(timer);
          const info = s!.getEphemeralKeyInfo() as { name?: string };
          finish({ ok: true, protocol: s!.getProtocol(), group: info && info.name ? info.name : null, cert: s!.getPeerCertificate(true), authorized: s!.authorized, authError: s!.authorizationError ? String(s!.authorizationError) : null });
        });
        s.on('error', (e: NodeJS.ErrnoException) => { clearTimeout(timer); finish({ ok: false, error: e.code ?? e.message }); });
      } catch (e) { clearTimeout(timer); finish({ ok: false, error: /curve|group/i.test((e as Error).message) ? 'unsupported_here' : (e as Error).message }); }
    });
  },
};

export async function quantumCheck(input: string, deps: QDeps = realDeps, now = Date.now()) {
  const host = hostOf(input);
  let ips: string[];
  try { ips = await deps.resolve(host); } catch { throw new QCheckError(`${host} could not be found`); }
  if (!ips.length) throw new QCheckError(`${host} could not be found`);
  if (!ips.every(isPublicIp)) throw new QCheckError('Moon checks public websites only');
  const ip = ips[0];

  const [main, pq] = await Promise.all([
    deps.handshake(ip, host, `${PQ_GROUP}:${CLASSIC}`, 8000),
    deps.handshake(ip, host, PQ_GROUP, 8000),
  ]);
  if (pq.error === 'unsupported_here') throw new QCheckError('The quantum check is not available on this server right now');
  if (!main.ok && !pq.ok) throw new QCheckError(main.error === 'timeout' ? `${host} did not answer on HTTPS` : `Moon could not open a secure connection to ${host}`);

  const pqKex = pq.ok;
  const tls13 = (main.ok ? main.protocol : pq.protocol) === 'TLSv1.3';
  const c = (main.ok ? main : pq).cert;
  let certificate: Record<string, unknown> | null = null;
  if (c && c.raw) {
    const x = new X509Certificate(c.raw);
    const oid = certSigOid(new Uint8Array(c.raw));
    const sig = (oid && SIG_OID[oid]) || { name: oid ?? 'unknown', pq: false };
    const expires = Date.parse(x.validTo);
    let nameOk = true;
    try { nameOk = checkServerIdentity(host, c) === undefined; } catch { nameOk = false; }
    certificate = {
      subject: c.subject?.CN ?? null,
      issuer: c.issuer?.O ?? c.issuer?.CN ?? null,
      key: keyText(x),
      signature: sig.name,
      post_quantum: sig.pq,
      expires: Number.isFinite(expires) ? new Date(expires).toISOString() : null,
      days_left: Number.isFinite(expires) ? Math.floor((expires - now) / 86_400_000) : null,
      trusted: (main.ok ? main.authorized : pq.authorized) === true && nameOk,
    };
  }

  const verdict = pqKex && tls13 ? 'ready' : 'not_ready';
  return {
    host,
    checked_at: new Date(now).toISOString(),
    verdict,
    connection: {
      tls_version: (main.ok ? main.protocol : pq.protocol) ?? null,
      key_exchange: pqKex ? 'X25519 + ML-KEM-768 (hybrid, post-quantum)' : main.group ?? 'classical',
      post_quantum: pqKex,
    },
    certificate,
    summary: pqKex
      ? `${host} uses post-quantum key exchange, so traffic recorded today can't be decrypted later by a quantum computer.`
      : `${host} uses classical key exchange only. Traffic recorded today could be decrypted later by a large quantum computer.`,
    certificate_note: 'Public certificate authorities do not issue post-quantum certificates yet, so a classical certificate is expected today.',
  };
}
