### Added — `ctx.http`: operator-set TLS trust per plugin host, declared request budget (2026-12-07)

A plugin could not reach an internal host with a private-CA or self-signed certificate through
`ctx.http`; the only way was `NODE_EXTRA_CA_CERTS` for the whole process (#2381). The operator can
now add the CA certificate for one installed plugin and one exact host:
`PUT /api/v1/admin/runtime/installed/:id/grants` with `tls_trust: [{ host, ca_pem }]` (the complete
set), read back with `GET` as `granted.tls_trust` next to `declared.network_hosts`. TLS verification
stays on and no setting turns it off. A host is accepted only when the plugin names it
(`permissions.network.outbound`, `$config.*` hosts, `host_list` hosts in `allowlist` mode); the
certificate is used only for connections to that host. Values are reduced to certificates, a private
key is refused (`runtime.invalid_tls_trust`), a host the plugin does not name answers
`runtime.tls_trust_host_not_allowed`. Entries are kept on the plugin's installed-registry entry
(`http_tls_trust`, outside `config`), recorded as `plugin.grants_change` with fingerprints, logged
as `[security-audit]` on activation, and removed with the plugin. No migration, no new ENV variable.
`ctx.http` now also sends each request to the URL it parsed and checked.

The request budget of `ctx.http` was fixed at 60 per plugin and minute. A manifest now declares
`permissions.network.rate_limit_per_minute`; the kernel caps it at 600 and keeps 60 without a
declaration. The effective value is `permissions_summary.network_rate_limit_per_minute`.
plugin-api 1.119.0 (documentation of `HttpAccessor` only). ADR-0395.

Operator step for an Odoo (or any host) with a private CA: set the TLS trust for the plugin and the
host; `NODE_EXTRA_CA_CERTS` is no longer needed for it. The operator UI for this follows in
`idaria-admin`. `ODOO_INSECURE_TLS` leaves the kernel's config schema: nothing has read it since
integration-odoo 0.7.0, and a value still set in the environment is ignored.
