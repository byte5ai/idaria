### Fixed — a refused `TRUSTED_PROXY_ADDRESSES` value names its reason at boot (2026-12-14)

The kernel refused a `/0` block, a hop count, more than 16 entries and a malformed entry in
`TRUSTED_PROXY_ADDRESSES`, but the boot error showed one fixed text for all four ("must be
empty/none, or up to 16 comma-separated IPs, IP/bits blocks …"). For `10.0.0.0/0` that text
describes the value as allowed, so an administrator could not tell what was wrong (#2969). The
parser already had a reason for each case; the config schema dropped it. The schema now reports
the parser's reason, as AUT-40 requires, for example
`TRUSTED_PROXY_ADDRESSES: TRUSTED_PROXY_ADDRESSES refuses a /0 block (got "0.0.0.0/0"). A zero-length prefix matches every address, …`.
Which values are accepted and refused is unchanged. `isTrustedProxyList` is replaced by
`trustedProxyListProblem` (`kernel/src/http/requestTrust.ts`), which returns the reason.
