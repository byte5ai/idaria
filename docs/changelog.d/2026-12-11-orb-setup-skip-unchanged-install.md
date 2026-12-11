### Changed — orb setup keeps node_modules when the lockfile is unchanged (2026-12-11)

`.agents/setup` reruns on every stale Amp orb snapshot, and `npm ci` deleted and
reinstalled `middleware` and `desktop` dependencies each time, about 20 s even with
nothing to change. Setup now records the lockfile hash and the Node versions in
`node_modules/.idaria-orb-install` after a successful install and skips `npm ci`
while they match. A changed lockfile, a Node bump in `.nvmrc` or the desktop pin,
or a missing `node_modules` still runs `npm ci`. Measured on an a1.medium orb: cold
setup 102 s (unchanged), warm rerun 65 s → 47 s; the kernel build is the remaining
46 s.
