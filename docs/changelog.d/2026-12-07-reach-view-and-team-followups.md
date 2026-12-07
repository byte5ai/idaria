### Fixed — the reach view follows ADR-0366 (#2423)

`GET /api/v1/operator/agents/:slug/reach` and the agent directory now read the instance default agent live: its reach is the base modules only (`systems` empty, `instance_default: true`), and the plugin, kernel capability and MCP tool grants it still has stored come back as `inactive_grants` instead of as reach. Every other agent lists its granted `kernel:<capability>` rows in `kernel_capabilities` next to the systems; they are not connected systems and do not change `broad`. `base_modules` names the tools every agent holds without a grant. All fields are additive; the canvas and the broad-reach refusal carry the same object.

### Changed — broad-reach confirmation token binds read/write (#2459)

The `confirmToken` of a broad-reach refusal (ADR-0388) is now `brc2:` and covers, per system, whether it is reached for reading and/or writing, plus the kernel capabilities shown. A write tool that appears on an already reached system between refusal and confirmation now asks again. A `brc1:` token sent back by a client is answered with a fresh refusal (one more round), as the prefix in ADR-0388 provides for.

### Fixed — agent builder broad-reach gate (#2459)

The agent builder routes answer a `confirmToken` that is not a string or longer than 200 characters with 400 `invalid_confirm_token`, like the other routes, instead of treating it as absent. The plugin MCP grant takes its checks and its audit entries from one pass.

### Fixed — broad-reach check and write run under one lock (#2459)

Every route that runs a broad-reach check (plugin grants, first-run flow, availability, team members, default agents, MCP tool grants, plugin MCP grants, agent builder edges) now holds one in-process lock from the check until its response is sent (`agents/broadReachLock.ts`). Two concurrent changes, such as adding a member and granting that member something, can no longer both pass against the state before the other's write.

### Fixed — an operator's install note ends with a run that installs nothing (#2459)

When the operator installs an agent into a Teams team or chat, the kernel notes the operator as the inviter of the coming arrival (ADR-0386). The note is now voided when the provisioning run ends without installing (failed, halted, stopped, retries exhausted), not only when it is refused, so an older recorded install of the same room no longer lends it to a person who adds the agent there afterwards. The check behind the note is a function of its own (`operatorOfKernelInstall`) with tests.

### Fixed — team co-invitation: late member bots and stale removals (#2459)

A member bot the kernel asked for, whose request timed out and whose lead left the room (left the team, or was deleted) before the platform delivered it, is taken out again when it arrives within the arrival window, instead of staying in the room as an agent of its own. A row that ends while the kernel's request is still open is marked for that (`INVITE_STILL_OPEN`). A lead that leaves while the channel is still being asked no longer gets a coupled room from the late answer. Writing the outcome of a removal now touches only a row that is still `ended`, so a lead that returned during the provider call keeps its fresh row.

### Fixed — kernel-written lines in member text, variants (#2459)

`asContributionData` (consultation) and `asJudgeData` (identity judge) fold compatibility forms (NFKC), drop invisible format characters and read `-`/`_` as word separators before they neutralise the kernel's header and part-title spellings. Look-alike letters of other scripts remain the residual risk ADR-0387 accepts.

### Changed — review follow-ups and ADR 0401 (#2459)

The broad-reach lock wraps the handler and is released when it settles (at most after 60 s), not when the response closes. The `brc2` token also binds read/write of every exposed team member's systems. The instance default stays a holder in the plugin MCP grant check: its stored rows become live when the instance entry moves. Only a `failed` row written within the last ten minutes is marked as still open; a call still running for the member decides over an old row; a bot that arrives during a call that then times out counts as the kernel's. Member text is folded only to find variants and is passed on as written otherwise. ADR 0401 (Proposed) records what the token binds, the in-process lock with its single-process limit, kernel capabilities as reach that never makes a reach broad, and how the checks count the instance default's stored grants.
