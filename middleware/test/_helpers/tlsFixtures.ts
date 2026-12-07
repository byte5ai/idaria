import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:https';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';

/**
 * Certificates for the TLS trust tests (ADR-0395), made with the `openssl`
 * command at test time: a private CA, and server certificates it issued.
 * Nothing here is checked in, so no key material lives in the repository.
 */

export interface TestCa {
  /** The CA certificate, PEM. */
  readonly caPem: string;
  /** A server key and certificate for the given subject alternative names. */
  issue(altNames: readonly string[]): { key: string; cert: string };
  /** A private key, PEM — to prove a key is refused where a certificate is expected. */
  readonly someKeyPem: string;
  dispose(): void;
}

export function opensslAvailable(): boolean {
  try {
    execFileSync('openssl', ['version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

/**
 * The `skip` value of a suite that needs `openssl`: skipped on a developer
 * machine without it, never in CI, where a missing `openssl` must fail the
 * run instead of letting the handshake tests pass unseen.
 */
export function skipWithoutOpenssl(): string | false {
  if (process.env['CI'] || opensslAvailable()) return false;
  return 'openssl is not installed';
}

function openssl(cwd: string, args: readonly string[]): void {
  execFileSync('openssl', args, { cwd, stdio: 'ignore' });
}

const EC = ['-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes'];

export function createTestCa(commonName = 'idaria test private CA'): TestCa {
  const dir = mkdtempSync(path.join(tmpdir(), 'idaria-tls-'));
  openssl(dir, [
    'req', '-x509', ...EC,
    '-keyout', 'ca.key', '-out', 'ca.pem', '-days', '2',
    '-subj', `/CN=${commonName}`,
    '-addext', 'basicConstraints=critical,CA:TRUE',
    '-addext', 'keyUsage=critical,keyCertSign,cRLSign',
  ]);
  let serial = 0;
  return {
    caPem: readFileSync(path.join(dir, 'ca.pem'), 'utf8'),
    someKeyPem: readFileSync(path.join(dir, 'ca.key'), 'utf8'),
    issue(altNames) {
      serial += 1;
      const base = `leaf${String(serial)}`;
      const san = altNames
        .map((name) => (/^[0-9.]+$|:/.test(name) ? `IP:${name}` : `DNS:${name}`))
        .join(',');
      writeFileSync(path.join(dir, `${base}.ext`), `subjectAltName=${san}\n`);
      openssl(dir, [
        'req', ...EC,
        '-keyout', `${base}.key`, '-out', `${base}.csr`,
        '-subj', `/CN=${altNames[0] ?? 'leaf'}`,
      ]);
      openssl(dir, [
        'x509', '-req', '-in', `${base}.csr`,
        '-CA', 'ca.pem', '-CAkey', 'ca.key', '-CAcreateserial',
        '-out', `${base}.pem`, '-days', '2', '-extfile', `${base}.ext`,
      ]);
      return {
        key: readFileSync(path.join(dir, `${base}.key`), 'utf8'),
        cert: readFileSync(path.join(dir, `${base}.pem`), 'utf8'),
      };
    },
    dispose() {
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

export interface TestHttpsServer {
  readonly port: number;
  /** `Host` headers of the requests that reached the handler. */
  readonly hosts: string[];
  close(): Promise<void>;
}

/** An HTTPS server on 127.0.0.1. `redirectTo` answers every request with a 302. */
export async function startHttpsServer(
  tls: { key: string; cert: string },
  opts: { redirectTo?: () => string } = {},
): Promise<TestHttpsServer> {
  const hosts: string[] = [];
  const server: Server = createServer({ key: tls.key, cert: tls.cert }, (req, res) => {
    hosts.push(req.headers.host ?? '');
    if (opts.redirectTo) {
      res.writeHead(302, { location: opts.redirectTo() }).end();
      return;
    }
    res.writeHead(200, { 'content-type': 'text/plain' }).end('ok');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    port: (server.address() as AddressInfo).port,
    hosts,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}
