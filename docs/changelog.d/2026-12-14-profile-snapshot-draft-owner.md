### Fixed — profile snapshots of a Builder draft are the draft owner's (2026-12-14)

The profile snapshot routes resolve a Builder draft by id without its owner, so any administrator could snapshot,
list, read and download another administrator's draft (spec, slot code, built plugin ZIP) through
`/api/v1/profiles/<draftId>/snapshot[s]`; only rollback checked the owner (#2819, BLD-25). Snapshot create, list,
detail, download and mark deploy-ready now answer `404 profile_snapshot.not_found` when the profile id is a draft of
another administrator, like rollback. Bootstrap profiles (`production`, …) are unchanged.
