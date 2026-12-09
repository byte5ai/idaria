### Fixed — a failed channel activation leaves nothing behind (2026-12-09)

When a channel plugin's `activate()` throws after it registered something, the channel
registry now rolls back as the tool runtime does: its channel-type claims, its
`/operator/channels` directory entry, providers, routes, services, tools and jobs are
released. Before, they stayed until a later deactivation, so the type stayed taken and a
retry met its own leftovers. A failure while claiming the declared public paths after
`activate()` releases the same set and closes the handle.
