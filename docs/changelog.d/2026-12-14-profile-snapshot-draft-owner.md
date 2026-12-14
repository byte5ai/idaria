### Fixed — profile snapshots of a Builder draft are the draft owner's (2026-12-14)

The profile snapshot routes resolve a Builder draft by id without its owner, so any administrator could snapshot,
list, read and download another administrator's draft (spec, slot code, built plugin ZIP) through
`/api/v1/profiles/<draftId>/snapshot[s]`; only rollback checked the owner (#2819, BLD-25). The agent.md, knowledge
and diff routes had the same gap. Every `/api/v1/profiles/:id` route now checks the owner once, before the route runs,
and answers another administrator's draft with the 404 an unknown id gets on that route (`profile_snapshot.not_found`,
`profile_storage.not_found`, `profiles.not_found`). The check also covers soft-deleted drafts, whose snapshots outlive
the deletion. Bootstrap profiles (`production`, …) are unchanged.
A draft removed from the store (deleted permanently, or purged after its grace period) leaves its snapshots without an
owner; that residual is accepted and recorded in ADR 0058, which is restored as a current record.
