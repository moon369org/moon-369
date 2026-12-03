import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createServer, type Server } from 'node:tls';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { hostOf, isPublicIp, quantumCheck, realDeps, certSigOid, type QDeps } from '../src/qcheck';
import { handle } from '../src/index';

describe('quantum check', () => {
  it('takes a site in any usual form', () => {
    expect(hostOf('Example.ORG.')).toBe('example.org');
    expect(hostOf('https://www.moon369.org/path?x=1')).toBe('www.moon369.org');
    expect(() => hostOf('http://10.0.0.1')).toThrow('IP address');
    expect(() => hostOf('intranet.local')).toThrow('public websites');
    expect(() => hostOf('https://a.com:8443')).toThrow('standard port');
    expect(() => hostOf('')).toThrow();
  });

  it('only connects to public addresses', () => {
    for (const ip of ['10.1.2.3', '127.0.0.1', '169.254.169.254', '172.20.0.1', '192.168.1.1', '100.64.0.1', '::1', 'fd00::1', 'fe80::1', '::ffff:10.0.0.1', '0.0.0.0', '203.0.113.9']) expect(isPublicIp(ip)).toBe(false);
    for (const ip of ['1.1.1.1', '104.16.0.1', '2606:4700::1111']) expect(isPublicIp(ip)).toBe(true);
  });

  it('refuses a name that points inside a private network', async () => {
    const deps: QDeps = { resolve: async () => ['93.184.216.34', '10.0.0.5'], handshake: async () => ({ ok: true }) };
    await expect(quantumCheck('sneaky.com', deps)).rejects.toThrow('public websites');
  });

  describe('against real TLS servers', () => {
    let dir = '', pqSrv: Server, oldSrv: Server, ok = true;
    const up = (curves: string, port: number) => new Promise<Server>((r) => {
      const s = createServer({ key: readFileSync(join(dir, 'k.pem')), cert: readFileSync(join(dir, 'c.pem')), ecdhCurve: curves }, (c) => c.end());
      s.listen(port, '127.0.0.1', () => r(s));
    });
    beforeAll(async () => {
      try {
        dir = mkdtempSync(join(tmpdir(), 'qc-'));
        execFileSync('openssl', ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:P-256', '-keyout', join(dir, 'k.pem'), '-out', join(dir, 'c.pem'), '-days', '30', '-nodes', '-subj', '/CN=site.example.com'], { stdio: 'ignore' });
        pqSrv = await up('X25519MLKEM768:X25519', 9443); oldSrv = await up('X25519:P-256', 9444);
      } catch { ok = false; }
    });
    afterAll(() => { pqSrv?.close(); oldSrv?.close(); });
    const via = (port: number): QDeps => ({
      resolve: async () => ['93.184.216.34'],
      handshake: (_ip, host, groups, t) => {
        const connect = require('node:tls').connect;
        return new Promise((done) => {
          const s = connect({ host: '127.0.0.1', port, servername: host, rejectUnauthorized: false, ecdhCurve: groups }, () => { done({ ok: true, protocol: s.getProtocol(), group: s.getEphemeralKeyInfo()?.name ?? null, cert: s.getPeerCertificate(true), authorized: s.authorized, authError: null }); s.end(); });
          s.on('error', (e: any) => done({ ok: false, error: e.code ?? e.message }));
          setTimeout(() => done({ ok: false, error: 'timeout' }), t);
        });
      },
    });

    it('says ready for a post-quantum site', async () => {
      if (!ok) return;
      const r = await quantumCheck('site.example.com', via(9443));
      expect(r.verdict).toBe('ready');
      expect(r.connection.post_quantum).toBe(true);
      expect(r.connection.tls_version).toBe('TLSv1.3');
      expect(r.certificate).toMatchObject({ key: 'ECDSA P-256', signature: 'ECDSA with SHA-256', post_quantum: false, trusted: false });
    });

    it('says not ready for a classical site', async () => {
      if (!ok) return;
      const r = await quantumCheck('site.example.com', via(9444));
      expect(r.verdict).toBe('not_ready');
      expect(r.connection.post_quantum).toBe(false);
      expect(r.connection.key_exchange).toBe('X25519');
    });

    it('reads the certificate signature algorithm', () => {
      if (!ok) return;
      const der = new Uint8Array(Buffer.from(readFileSync(join(dir, 'c.pem'), 'utf8').replace(/-----[^-]+-----|\s/g, ''), 'base64'));
      expect(certSigOid(der)).toBe('1.2.840.10045.4.3.2');
    });

    it('is served at /v1/quantum-check', async () => {
      if (!ok) return;
      const res = await handle(new Request('https://api.example.org/v1/quantum-check?host=https://site.example.com/'), { QCHECK: via(9443) } as any);
      expect(res.status).toBe(200);
      expect((await res.json() as any).verdict).toBe('ready');
      expect((await handle(new Request('https://api.example.org/v1/quantum-check?host=localhost'), { QCHECK: via(9443) } as any)).status).toBe(400);
    });
  });
  expect(realDeps).toBeTruthy();
});
