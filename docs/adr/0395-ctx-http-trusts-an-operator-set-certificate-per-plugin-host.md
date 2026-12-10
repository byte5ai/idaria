# 0395 — `ctx.http` trusts an operator-set certificate per plugin host; the request budget is declared

## Status

Accepted

- **Date:** 2026-12-07
- **Deciders:** owner (Marcel Wege), task delegate; issue #2381
- **Supersedes:** —

## Context and Problem Statement

`ctx.http` is the kernel's HTTP path for plugins: it holds a plugin to the hosts it names,
to the room's host prohibitions, away from model endpoints and to a request budget
([ADR-0108](0108-outbound-url-rules-follow-the-trust-class-of-the-source.md),
[ADR-0017](0017-model-gateway-and-execution-contexts.md)). It verifies TLS against Node's
default trust store and nothing else. A system inside the operator's network (an Odoo, a
wiki, an internal API) often presents a certificate from a private CA or a self-signed one.
integration-odoo used to reach such a host with its own `undici` agent and verification
switched off, past the egress guard; since 0.7.0 it sends everything through `ctx.http`, and
the only way left is process-wide: `NODE_EXTRA_CA_CERTS` trusts the certificate for every
connection the kernel makes.

The same move exposed the second fixed value: 60 requests per plugin and minute. The accessor
has a parameter for it that nothing sets, and plugin-api announces a
`permissions.network.rate_limit` that does not exist. An entity sync passes 60 calls a minute
in normal operation.

Who may make `ctx.http` trust a certificate, for what, and where does a plugin's request
budget come from?

## Decision Drivers

- TLS verification is never switched off by a setting.
- Trust is the operator's decision, never the plugin's, and as narrow as the need: one
  plugin, one host.
- A trust entry must not widen where a plugin may go.
- The requests stay the kernel's, so every existing rule of `ctx.http` keeps applying.
- It has to work at activation on every installation, without a database and without a
  restart.
- A plugin's request budget is a property of the package the operator can read before
  installing it.

## Considered Options

TLS trust:

- **A — An operator-set certificate per installed plugin and exact host, added to the default
  trust store for connections to that host only.**
- **B — The same, plus a per-host `skip_verify` switch for development.**
- **C — A setup field of the plugin (`ca_pem`), read by the kernel.**
- **D — Instance-wide trust only (`NODE_EXTRA_CA_CERTS`), as today.**

Where the entries live:

- **S1 — On the plugin's installed-registry entry, outside its `config`.**
- **S2 — A key inside the registry `config`, like `audit_mode`.**
- **S3 — A table next to `plugin_public_path_grants`.**

Request budget:

- **R1 — Declared in the manifest, capped by the kernel, shown to the operator.**
- **R2 — Set by the operator per installed plugin.**
- **R3 — One fixed value for every plugin, as today.**

## Decision Outcome

Chosen: **A**, stored as **S1**, and **R1**.

**TLS trust**

- The operator may add certificates for one host of one installed plugin. For an `https`
  request of that plugin to that host, `ctx.http` verifies against Node's default trust
  store plus those certificates. Verification, including the name check, stays on. There
  is no setting that turns it off: the owner rejected `skip_verify` (option B) on
  2026-12-07, and the dispatcher of a trusted host states `rejectUnauthorized` itself, so
  `NODE_TLS_REJECT_UNAUTHORIZED` does not reach it either. The trust covers the host on
  every port.
- **Only a host the plugin names.** An entry is accepted, and applied, only for a host
  matched by the plugin's named hosts: `permissions.network.outbound` including resolved
  `$config.*` hosts, plus the operator's `host_list` hosts in `allowlist` mode. "Any public
  host" of `public-web` mode names nothing. The entry itself is one exact host name or IP
  address: no wildcard, port, scheme or path. An entry whose host the plugin no longer names
  (a new manifest, a changed configured host) stays stored, is not applied, and shows as
  such.
- **Bound to the host, not to the connection pool.** The dispatcher of a trusted host
  (`platform/tlsTrustDispatcher.ts`) uses the extra certificates only for connections to
  that host and checks the certificate against that host's name, whatever name a request
  header carries. A connection to any other origin through it, a redirect for example, is
  verified against the default store.
- **Everything else is unchanged.** The request is still checked against the allow-list,
  the room's host prohibition (#575), the model endpoint block and the budget before it is
  sent, and in `public-web` mode the trusted host's dispatcher applies the same connect-time
  address check as the guarded agent.
- **Set through the grants route.** `PUT /api/v1/admin/runtime/installed/:id/grants` takes
  `tls_trust: [{ host, ca_pem }]` as the complete set (an absent key leaves it alone), behind
  the operator session, one change per plugin at a time. The view returns each host with its
  certificates (subject, issuer, SHA-256 fingerprint, validity), who set it and when, and
  whether it applies, plus the hosts the plugin names. A change re-activates the plugin and
  writes one `plugin.grants_change` audit row with hosts and fingerprints; the uninstall row
  lists the trust that leaves with the plugin. Every activation that applies or ignores an
  entry logs a `[security-audit]` line.
- **Certificates only.** A value is reduced to its `CERTIFICATE` blocks; any other PEM block
  (a private key pasted by mistake) or an unclosed block refuses it, and error texts never
  quote the value. At
  most 8 hosts per plugin, 4 certificates and 32 768 characters per host; an expired
  certificate is refused on save.
- **Stored on the installed-registry entry (S1)** as `http_tls_trust`, next to `config` and
  not inside it. `ctx.config` reads and writes only `config`, so a plugin can neither read
  nor change the entry, and no setup field can carry the name. The registry is read when a
  plugin's context is built, so the trust is there at every activation; it leaves with the
  entry on uninstall.

**Request budget**

- A plugin declares `permissions.network.rate_limit_per_minute` (a positive integer). The
  kernel caps it at **600**; without a usable declaration the budget stays **60**. The
  effective value is exposed as `permissions_summary.network_rate_limit_per_minute`, the
  summary the Store and the install dialog are built from; showing it there is a change in
  `idaria-admin`. A plugin cannot change it at runtime, and an operator setting does not
  raise it.

### Consequences

- 🟢 **Good:** an internal host with a private CA is reachable through `ctx.http` with
  verification on, and the trust reaches one plugin and one host instead of the process.
- 🟢 **Good:** the residual "a plugin opens its own TLS connection to get past verification"
  loses its legitimate reason; the egress guard and the room rules see those requests.
- 🟢 **Good:** a plugin's budget is visible before install, and a client-side wait on
  `HttpRateLimitError` becomes the exception.
- 🔴 **Bad (accepted risk):** whoever holds the key of an added CA can impersonate that one
  host towards that one plugin. The trust is additive: the public CAs keep counting for the
  host too.
- 🔴 **Bad:** requests to a trusted host go through `undici`'s own `fetch`, as `public-web`
  requests already do. The returned `Response` is undici's class; a global `FormData` body
  is serialised by the kernel before sending.
- 🔴 **Bad:** the default store is read with `tls.getCACertificates('default')`; before Node
  22.15 only the bundled store can be read, so `NODE_EXTRA_CA_CERTS` does not count for a
  host that has its own entry.
- 🔴 **Bad:** the registry is a file on the instance volume. Whoever can edit it can add an
  entry without an audit row, which is the access that can already change every plugin's
  configuration.
- 🔴 **Bad:** a higher budget lets a plugin put more load on its hosts; 600 a minute is the
  bound.
- ⚪ **Neutral:** `ctx.net` (raw TCP with `tls: true`) is not covered; a plugin passes its own
  TLS options there. The certificate does not travel with a redirect to another host.
- ⚪ **Neutral:** a change takes effect by re-activation, like the audit mode and the grants.
  Where a plugin cannot be restarted in place (another plugin wraps one of its services,
  #1860), the running instance keeps the trust it was activated with until the next restart;
  the grants view then carries `restart_pending`.
- ⚪ **Neutral:** which hosts a plugin names can depend on its own configuration (`$config.*`
  hosts, `host_list`), and a plugin with `permissions.secrets.runtime_write` can change
  that. It changes where an entry applies, never which certificate is trusted or for which
  host: the entry names one exact host the operator chose.
- ⚪ **Neutral:** a plugin generated by the Builder cannot declare a budget (the spec has no
  field for it) and keeps 60; self-extension therefore cannot raise it
  ([ADR-0065](0065-plugin-self-extension-is-operator-gated-and-non-escalating.md)).
- ⚪ **Neutral:** the dispatchers of a deactivated plugin context are not closed explicitly;
  their idle connections time out, as the guarded agent's already do.

## Pros and Cons of the Options

### A — Operator-set certificate per plugin and host

- 🟢 Verification stays on; the smallest scope that solves the case.
- 🔴 The operator has to obtain the CA certificate.

### B — Plus `skip_verify`

- 🟢 Works without a certificate file.
- 🔴 A switch that removes server authentication and ends up set on a production instance;
  credentials of the target system then go to whoever answers. Rejected by the owner.

### C — A setup field of the plugin

- 🟢 No new operator surface.
- 🔴 Setup values are the plugin's to read and, with `permissions.secrets.runtime_write`, to
  write ([ADR-0054](0054-setup-fields-typed-secrets-in-per-plugin-vault-validated-server-side.md));
  the plugin would choose its own trust.

### D — Instance-wide trust only

- 🟢 Nothing to build.
- 🔴 The certificate counts for every connection of the kernel and every plugin.

### S1 — On the registry entry, outside `config`

- 🟢 Present at activation without a database; unreachable for `ctx.config`; removed with
  the entry.
- 🔴 No separate consent table to query; who and when live on the entry and in the audit
  row.

### S2 — A key inside `config`

- 🟢 No new field.
- 🔴 `config` is the plugin's read surface, and a setup field of that name would make it a
  write surface.

### S3 — A grants table

- 🟢 Same shape as the other grants.
- 🔴 The pool is published by a plugin during activation: a plugin that activates earlier
  would come up without its trust and fail every request until the next activation. Needs a
  migration for a list that is small and read once.

### R1 — Declared, capped

- 🟢 Visible before install; no operator step for the normal case.
- 🔴 An operator cannot lower or raise one plugin's budget.

### R2 — Operator-set

- 🟢 Tunable per installation.
- 🔴 Every installation has to find the value the author already knows.

### R3 — Fixed

- 🟢 Nothing to explain.
- 🔴 Wrong for every integration that syncs.

## More Information

- Issue #2381; refs byte5ai/idaria-integration-odoo#10, #2152 (S3b), #2042 (S3c).
- Code: `middleware/src/platform/{httpAccessor,tlsTrustDispatcher,pluginTlsTrust,httpRateLimit,pluginContext,ssrfGuard}.ts`,
  `middleware/src/routes/runtimeGrants.ts`, `middleware/src/plugins/{installedRegistry,manifestLoader}.ts`.
- Tests: `middleware/test/{httpAccessorTlsTrust,pluginTlsTrust,runtimeGrantsTlsTrust}.test.ts`
  (real TLS handshakes against a test CA).
- Docs: `docs/security-architecture.md` (plugin network sandbox), `docs/creating-plugins.md`,
  `docs/middleware-agent-handoff.md` §3.
- Related: [ADR-0108](0108-outbound-url-rules-follow-the-trust-class-of-the-source.md)
  (plugins are confined first), [ADR-0139](0139-mcp-operator-targets-outbound-host-rule-and-stdio-switch.md)
  (operator-configured targets may be private),
  [ADR-0200](0200-model-adapters-send-only-to-declared-hosts.md),
  [ADR-0052](0052-plugin-routes-auth-modes-and-public-path-grants.md) and
  [ADR-0050](0050-plugin-database-access-declared-granted-and-kernel-run-migrations.md) (the
  grants route), [ADR-0054](0054-setup-fields-typed-secrets-in-per-plugin-vault-validated-server-side.md),
  [ADR-0100](0100-admin-audit-trail-one-actor-rule.md),
  [ADR-0049](0049-plugin-api-semver-snapshot-and-compat-core.md) (plugin-api 1.119.0).
- Border: plugin platform, security.
