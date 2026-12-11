import type { LookupFunction } from 'node:net';
import { isIP } from 'node:net';
import tls from 'node:tls';

import { Agent, buildConnector } from 'undici';

/**
 * ADR-0395 — the dispatcher `ctx.http` uses for a host with administrator-set TLS
 * trust.
 *
 * The extra certificate is bound to the host, not to the dispatcher: a
 * connection to any other origin through this agent (a redirect) uses the
 * default trust store. Verification is never switched off, also not by
 * `NODE_TLS_REJECT_UNAUTHORIZED`. For the named host the certificate's
 * identity is checked against that host, whatever name a request header
 * carries. The trust covers the host on every port.
 */

type CaSource = (type?: 'default') => string[];

/**
 * The certificates Node trusts by default: the bundled store plus
 * `NODE_EXTRA_CA_CERTS` and the system store where enabled. Before Node
 * 22.15 only the bundled store can be read.
 */
export function defaultCaCertificates(): readonly string[] {
  const read = (tls as unknown as { getCACertificates?: CaSource }).getCACertificates;
  return typeof read === 'function' ? read('default') : tls.rootCertificates;
}

function bareHost(host: string): string {
  const lower = host.toLowerCase();
  return lower.startsWith('[') && lower.endsWith(']') ? lower.slice(1, -1) : lower;
}

export function createHostTrustAgent(opts: {
  /** The exact host the certificate is trusted for. */
  readonly host: string;
  /** PEM certificates added to the default trust store for that host. */
  readonly caPem: string;
  /** Address check applied to every connection (`public-web` mode). */
  readonly lookup?: LookupFunction;
}): Agent {
  const host = bareHost(opts.host);
  const shared = opts.lookup ? { lookup: opts.lookup } : {};
  // One context for the life of the agent: handing `ca` to the connector
  // would parse the whole default store again for every new connection.
  const secureContext = tls.createSecureContext({ ca: [...defaultCaCertificates(), opts.caPem] });
  // `rejectUnauthorized` is stated, not inherited: Node reads its default
  // from `NODE_TLS_REJECT_UNAUTHORIZED`, and no setting may switch
  // verification off on this dispatcher.
  const trusted = buildConnector({ ...shared, secureContext, rejectUnauthorized: true });
  const plain = buildConnector({ ...shared, rejectUnauthorized: true });
  return new Agent({
    connect(options, callback) {
      if (bareHost(options.hostname) !== host) {
        plain(options, callback);
        return;
      }
      // The identity check runs against the named host. Without this a
      // request's Host header would choose the name the certificate must match.
      const { servername: _requested, ...rest } = options;
      trusted(isIP(host) === 0 ? { ...rest, servername: host } : rest, callback);
    },
  });
}
