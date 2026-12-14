### Changed — orb setup keeps node_modules when the lockfile is unchanged (2026-12-11)

`.agents/setup` reruns on every stale Amp orb snapshot, and `npm ci` deleted and
reinstalled `kernel` and `desktop` dependencies each time, about 20 s even with
nothing to change. Once the SQLite and Sharp probes pass, setup records the
lockfile hash, the hash of npm's installed-tree record
(`node_modules/.package-lock.json`) and the Node versions in
`node_modules/.idaria-orb-install`, and skips `npm ci` while they match. A changed
lockfile, a manual `npm install`, a new Node release (setup takes the newest of the `.nvmrc` major), a desktop pin change, a
failed probe or a missing `node_modules` still runs `npm ci`. Measured on an a1.medium orb: cold
setup 102 s (unchanged), warm rerun 65 s → 47 s; the kernel build is the remaining
46 s.
