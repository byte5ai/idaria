### Fixed — Kernel checks are stable after load, and routes have no substitute names (#2745, 2026-12-10)

The kernel-built mark (ADR 0447), the boot handle slots and the identity records of a request
(ADR 0449) are kept and read with the functions their modules took when they loaded
(`fixedBuiltins.ts`).

A recorded name is always the signed-in person's: a route that records who did something checks
for them before its first change (`src/auth/signedInUser.ts`) and answers 401 without one. Names
such as `operator`, `unknown` or `admin` no longer stand in for a missing person. Signed-in
operators see no difference. The directory connect routes run from inside their own check, as
ADR 0449 rule 5 asks. The address check of the dev endpoints follows the same rule: it ends the
request with an error when it cannot finish.

No change for plugins, no migration, no SDK version.
