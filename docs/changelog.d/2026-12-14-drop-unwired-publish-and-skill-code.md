### Removed — unwired publish gateway and skill sharing code (2026-12-14)

The owner decided to remove code that was built but never wired (#2955, #2956). `@idaria/publish` no
longer has the own-origin `PublishGateway` (`createPublishGateway`) or its test. Gone with it are
the gateway's read path (`createGrantCheckedResolveTarget` in the agent runtime's
`publishAccess.ts`) with its tests. Published apps still deploy, but nothing serves them;
`publish:read:<appId>` has no effect (BLD-6, BLD-7). The
skill services `skillSharing.ts` and `skillResolver.ts` had no importer and are deleted with their
tests (BLD-14). The skill lifecycle transitions and `assignPersonalOwner` stay, because they sit on
`PgSkillOwnershipLifecycleStore`, which the promotion route imports, and the promotion tests use
them to set a skill up. No route, environment variable or migration changes.
