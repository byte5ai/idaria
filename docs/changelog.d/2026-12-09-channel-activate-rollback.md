### Fixed — a failed channel activation releases what it registered (2026-12-09)

When a channel plugin's `activate()` throws after it registered something, the channel
registry now rolls back as the tool runtime does: its channel-type claims, its
`/operator/channels` directory entry, providers, routes, services, tools and jobs are
released. Before, they stayed until a later deactivation, so the type stayed taken and a
retry met its own leftovers ("duplicate provider"). A failure while claiming the declared
public paths after `activate()` releases the same set and closes the handle. A second
`activate()` of the same channel while one is running joins it instead of starting another,
so a rollback never touches a live instance. An `activate()` that does not settle within
10 seconds fails and is rolled back the same way, as in the tool runtime, so a hanging
plugin cannot hold later activations of the same channel; a handle it returns late is
closed. Not covered: a notification handler a channel
registered for its type (`ctx.notifications`), which has no owner record yet.
