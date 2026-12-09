### Fixed — a plugin activation the kernel gave up on registers nothing later (2026-12-09)

Each activation of a tool or channel plugin is now a revocable lease (ADR 0448, #2733).
After a rollback, a timeout or a deactivation, every registering call through that
activation's context or channel core API is refused with `ActivationRevokedError`, so a
call that settles late cannot leave a route, service, tool, job, notification handler or
channel-type claim behind, and a retry under the same plugin id keeps what it registered.
A handle a timed-out activation returns late is closed only when no newer activation of the
plugin runs or is active; late failures are logged. With that in place, a channel's
`activate()` has a time bound of 30 s (tool plugins keep 10 s), so a hanging channel no
longer blocks its later activations until restart. A second activation of a tool plugin
joins a running one, as channels already did; `deactivate()` waits for a running
activation and `activate()` for a running deactivation, so a hot swap, an uninstall or two
overlapping reactivations end in one state.
Notification handlers carry their plugin and go with the rest of its contributions, and
every release step runs on its own so one failing step does not skip the others.
