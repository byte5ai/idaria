<!-- Keep PR descriptions short. Reviewers scan this in seconds. -->

## What
<!-- 1-2 sentences. Reference issue/task ID if any (e.g. OB-30 Block 6). -->

## Why
<!-- One paragraph. Optional if "what" already encodes the why. -->

## Test plan
<!-- Checklist of what you actually ran. Be specific:
     - [ ] `npm run lint && npm run typecheck && npm run test` in kernel
     - [ ] `docker compose -f infra/docker-compose.yml up postgres` + 9 migrations
     - [ ] manual: ___                                                            -->

## ADR check
<!-- Required (AGENTS.md "ADR-Abgleich"). Name the area spec rules (docs/areas/) and the ADRs
     you checked, and one of:
     - conforms to <rule ids> / ADR NNNN
     - changes rules <ids> (same PR changes the spec)
     - adds ADR NNNN / changes ADR NNNN / removes ADR NNNN (REDIRECTS.md row)      -->

## Upgrade note
<!-- The PR title becomes the release-notes line (CIP-11). If an operator must do or know
     something when updating (ENV variable, schema, config key, plugin API, secret rotation),
     name the `## Next release — …` section this PR adds to docs/upgrading.md; else "none". -->

## Risk / blast radius
<!-- Optional. Mention if this:
     - changes existing schema (migration safety)
     - bumps a public API (consumer impact)
     - touches CI / release tooling
     - introduces a new env-var (docs+compose updated?)                            -->

## Naming-decisions still pending
<!-- Delete if no naming-decision flags. Otherwise list:
     - [ ] uses placeholder scope/name that needs Block-2 finalization             -->
