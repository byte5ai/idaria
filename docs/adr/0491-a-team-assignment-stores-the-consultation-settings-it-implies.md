# 0491 — A team assignment stores the consultation settings it implies

- **Date:** 2026-12-18
- **Deciders:** kernel maintainers (proposed in #3288)
- **Replaces:** "nothing is written" for a team edge in
  [ADR-0384](0384-an-agent-may-lead-a-team-of-agents.md)

## Context

A team edge lets a lead ask its direct members; no switch and no grant is needed (ADR-0384). The edge
was the only thing stored. The consultation settings of an agent, the place an administrator looks at to
see who may ask whom, therefore showed "may not ask anybody" for a lead whose team worked, and "nobody
may ask this agent" for its members. Two places described one permission and disagreed. A surface that
derived the team's permission for display would be a second reading of the same rule next to the
broker's.

Where is the permission a team gives recorded, so that every surface reads the same thing?

## Considered Options

- **A — Adding a member writes both switches and a grant marked as the team's; removing it deletes
  that grant.**
- **B — Write nothing, derive it where it is shown (the rule until now):** lost: every surface has to
  repeat the broker's rule, and the consultation settings contradicted a working team.
- **C — Write the marked grant only, leave the switches:** lost: the switches would still read "off"
  for a team that works.
- **D — Make the stored rows the permission and drop the edge's own rule:** lost: a team consultation
  gives the member its own access, a grant never does; teams formed before would stop working until
  rewritten, and an administrator switching one setting off would silently break a team.
- **E — Remove switches as well when the member leaves:** lost: other grants may rest on them, and
  nothing records who switched them on.

## Decision

Chosen option: **A**, because the settings then say what is true, and one act still makes a team work.

Adding a member switches "may ask" on for the lead and "may be asked" on for the member, and writes a
grant from the lead to the member with the default terms, marked as the team's. All of it commits with
the edge and is audited like the same change made by hand. A switch that is already on and a grant that
already exists are left alone. Removing the member deletes the grant while it is still marked; an
administrator who edited it made it their own, and it stays. Switches stay. The edge remains the
permission for a team consultation: the broker reads it on every call, and a team whose stored rows
were changed keeps working. Teams that existed got the same rows once.

## Consequences

- 🟢 **Good:** the consultation settings, the org chart and the broker agree; an administrator sees
  and can narrow the terms of a team pair where every other grant is.
- 🔴 **Bad (accepted residual):** the stored grant with both switches lets a lead ask its member by the
  ordinary rules where a team consultation does not apply: in a turn nobody started. The grant names no
  capability, so the member uses none of its systems there. Nothing is stored for the instance default
  agent as lead, which asks nobody over a team.
- 🔴 **Bad (accepted residual):** switches outlive the team. "May be asked" on a former member lets any
  agent an administrator later grants ask it without switching it on again.
- 🔴 **Bad (accepted residual):** two records of one relation can drift: revoking the stored grant does
  not end the team consultation, and the settings then show less than the team permits.
- 🔴 **Bad (accepted residual):** the rows written for existing teams have no audit entry.

## Rules

The rules that implement this decision: [AGT-189](../areas/agent-model-teams.md#agt-189), [AGT-86](../areas/agent-model-teams.md#agt-86), [AGT-96](../areas/agent-model-teams.md#agt-96), [AGT-57](../areas/agent-model-consultation.md#agt-57).

## Changes
