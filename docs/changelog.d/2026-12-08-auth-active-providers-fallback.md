### Fixed — the kernel boots with a sign-in method when the stored active subset names none that is allowed (#2619) (2026-12-08)

`platform_settings.auth.active_providers` is filtered at boot against the methods `AUTH_PROVIDERS`
allows and that are fully configured. A stored subset that lost every entry to that filter (for
example `["entra"]` after the `MICROSOFT_APP_*` secrets were removed) activated no method at all,
and nobody could sign in. `resolveActiveProviderIds` now treats such a subset like an empty one, as
ADR-0113 describes: all allowed methods become active, and the boot log says so. Accounts that only
sign in through the missing method still cannot sign in; an existing local account can, and fix the
configuration. This is deliberately fail-open: an admin's choice to turn password sign-in off is set
aside until one of the stored methods is configured again, then the stored subset applies again. A
deployment that must never offer password sign-in limits `AUTH_PROVIDERS` instead. No migration, no new environment variable.
