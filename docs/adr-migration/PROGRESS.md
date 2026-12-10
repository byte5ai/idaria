# ADR split migration — progress

The agent updates this file before every commit. On a restart it reads this file and
`ledger.tsv` and continues with the first unchecked item.

**Stopped:** <!-- reason and date when the agent stops early; empty while running or done -->

## Phases

- [x] 0 — Set up (worktree, merge main, `ORIGINALS_SHA` recorded, ledger refreshed)
- [x] 1 — Classify every ledger row
- [x] 2 — Area specs (list below)
- [x] 3 — Rewrite the decisions (list below)
- [x] 4 — Remove files, redirects, issues for proposals and deviations
- [x] 5 — Process docs, guard test
- [x] 6 — Verify, report in the PR, delete this folder

**ORIGINALS_SHA:** `fa18521da4f7bebb3b1f02a7aab5d46c1b1403e4` <!-- the main commit merged in phase 0; permalinks to originals use it -->

## Classification totals

**Totals:** DECISION 74, MERGE 31, RULE 257, DROPPED 3, PROPOSAL 5 (370 rows).

### DECISION (74; ← records that MERGE into it)

- 0001 Plugin distribution via signed ZIP packages (plugin-platform)
- 0002 MIT license for the open-source core (product-docs)
- 0003 Capability-based, multi-provider middleware (plugin-platform,models) ← 0053
- 0004 Knowledge graph as the agent memory substrate (memory)
- 0005 Two-phase confirmation for write-capable connectors (turn-pipeline,auth)
- 0007 Client ID Metadata Documents coexist permanently with manual OAuth clients (auth,mcp)
- 0012 Agents are virtual employees; no orchestrator agent (agent-model)
- 0013 Speaker stamping, one typed emitter and a fail-closed identity guard (agent-model,turn-pipeline,channels)
- 0014 Plugins are only the delivery form; one manifest kind per plugin (plugin-platform)
- 0015 Agent archetypes, delivered by archetype plugins (agent-model,plugin-platform) ← 0166
- 0016 Least privilege by default; everything inside one agent's envelope (agent-model,auth) ← 0366
- 0017 Model gateway, execution contexts and the plugin sandbox (plugin-platform,models) ← 0165, 0195, 0196, 0215
- 0018 Consultation instead of delegation between agents (agent-model,turn-pipeline) ← 0379, 0382
- 0019 Discretion as information flow control (agent-model,privacy) ← 0431
- 0020 Proactive agents through bounded triggers, no heartbeats (agent-model)
- 0021 Deterministic first, side channels for data, natural chat answers (agent-model,turn-pipeline,privacy)
- 0022 Native facilitators: an archetype delivered by an archetype plugin (facilitators)
- 0034 No session-scoped Postgres state on the shared pool; a notification is only a hint (memory)
- 0036 Agent names are not personal data; a human's name vetoes the exemption (agent-model,privacy)
- 0040 Private knowledge stays private: one graph read boundary per turn for every read path (turn-pipeline,memory)
- 0044 Plugins read the graph only through bounded services (plugin-platform,memory) ← 0255, 0256, 0257
- 0049 plugin-api is versioned by its type surface; a snapshot guards it and `compat.core` is enforced where a package comes in (plugin-platform) ← 0405
- 0050 Plugin database access: declared, operator-granted, and migrated by the kernel's one runner (plugin-platform,memory)
- 0052 Plugin HTTP routes: session by default, no self-declared "no auth", public only by an operator-granted prefix (plugin-platform,auth) ← 0105, 0452
- 0055 An agent's computer is a Docker container per scope, off by default, with wired limits and a command floor (builder)
- 0065 A plugin may propose to extend itself; the kernel refuses any widening, and an operator can only narrow (builder)
- 0066 A plugin UI is a static bundle in a same-origin frame, styled only through core's vocabulary (builder,web-ui) ← 0367
- 0070 The answer verifier binds verdicts to evidence; `enforce` is a delivery gate that fails closed (turn-pipeline)
- 0072 Chat stream events: `text_delta` is a preview, `done` is authoritative, new fields are additive (turn-pipeline,channels)
- 0083 One neutral LLM contract; vendor SDKs live only in wire-format adapters (models)
- 0089 AI disclosure is computed behind the model, in the outgoing contract, and only an operator can switch it off (privacy,channels)
- 0092 Privacy posture: `guarded` by default, bypass by the tool's owner, one org clamp that fails closed (privacy)
- 0094 Privacy Shield: tool results stay behind a data-plane boundary, the model works on a digest (privacy)
- 0101 API keys are a second authentication method: one shared implementation, a service identity per key, exact scopes (auth,channels)
- 0102 Credential keychain: the broker stamps the secret onto the request; only the owner approves an ask (auth) ← 0290, 0355, 0394
- 0106 Operator sessions: a stateless signed cookie, one evaluation function, revocation by a per-user version (auth)
- 0107 Org security postures: three levels, tighten-only, inbound screening outside the model, fail-open with evidence (auth)
- 0108 Outbound requests: the rule follows who chose the URL; untrusted targets are checked at connect time (auth,mcp)
- 0112 Secrets at rest: a namespaced encrypted vault and a separate keychain key; production refuses dev keys (auth)
- 0113 Sign-in providers behind one contract; every operator account is an administrator (auth) ← 0396
- 0115 Binary objects live in one optional S3-compatible store; metadata stays in Postgres (memory,builtin-tools)
- 0116 Context memory: one memory stack per chat context, four per-agent modes, fail-closed (memory) ← 0261
- 0119 Schema changes are forward-only SQL files in independent series, applied at boot (memory)
- 0131 Conductor: a pure engine decides the path, the kernel performs the steps (conductor)
- 0134 One bot per agent per channel; its key routes exclusively and its credentials stay in the channel plugin (channels)
- 0135 Channels are plugins behind one kernel contract; a channel type belongs to the plugin that claimed it first (channels)
- 0143 The public MCP endpoint is stateless, dark by default, and a key reaches only the tools an operator named (mcp)
- 0150 The self-hosted stack is a three-service core from prebuilt images; every optional feature is an overlay file (deployment)
- 0153 The desktop shell holds the master keys, authenticates its own database and gates the renderer by origin and phase (desktop)
- 0154 The desktop app is an Electron shell that supervises the unmodified kernel and web-ui on a bundled PostgreSQL (desktop)
- 0156 Self-update is notify-only by default; applying one is an opt-in sidecar, gated on the new version's health (deployment)
- 0157 Non-trivial work starts from a spec in `specs/`; every commit comes from a worktree and reaches `main` through a squash-merged PR (ci-process)
- 0158 Releases are cut automatically from Conventional Commits as tags; a release is published only once its macOS update feed exists (deployment) ← 0372
- 0178 Stored attachments come only from channel adapters, as structured data, and are bound to their conversation at upload (privacy,channels,builtin-tools) ← 0310
- 0190 Memorable knowledge lifecycle: retired turns, one promotion path, safe auto-merge (turn-pipeline,memory)
- 0211 stdio MCP servers share the middleware's trust domain; the Compose stack ships them off (mcp) ← 0270
- 0225 A channel account is linked to an idaria user only through the kernel, on an operator-issued pairing (auth,channels)
- 0300 Entra directory people anchor channel identities and per-person tokens; they are not accounts (auth,channels)
- 0362 The product name is idaria: a hard cut with a one-time instance migration (product-docs)
- 0363 byte5's own instance runs released images on Azure; the Fly instance and its deploy script are retired (deployment)
- 0364 The operator UI lives in its own repository; the core pins a commit and publishes the image under the unchanged name (web-ui,desktop,deployment,ci-process)
- 0384 An agent may lead a team of agents, as a named relation without authority (agent-model,web-ui) ← 0387, 0432
- 0389 Inviting an agent into a room lets the people in that room use it there (agent-model)
- 0393 A plugin runs a tool through `ctx.tools.invoke` only inside a grant: the agent's, or a declared dependency (agent-model,plugin-platform,turn-pipeline)
- 0409 A turn's identity is the kernel's: the agent turn carries it, and a plugin names the user only for a channel it holds (plugin-platform,channels) ← 0442, 0447, 0450
- 0411 Plugins run in the kernel process until the Hub opens to third-party publishers (plugin-platform,auth)
- 0415 A plugin tool reads the bound uploads of its turn through a kernel service; the bytes never reach a model (plugin-platform,memory,channels)
- 0418 Remote MCP servers are offered from a curated catalog on the Hub, and a plugin is granted named tools of a server closed to agents (plugin-platform,conductor,mcp,web-ui)
- 0424 A plugin declares access scopes; the operator binds them to people and groups, and the kernel checks them at routes and tool calls (agent-model,plugin-platform,auth)
- 0425 Plugin data outlives the uninstall; deleting it is a separate, previewed and audited operator action (plugin-platform,memory) ← 0441
- 0426 The user purge reaches plugin data: plugins declare their tables and person keys, the kernel stores the declaration and executes it (plugin-platform,memory)
- 0428 Automatic memory is a per-agent switch, read live before every write, fail closed (privacy,memory)
- 0437 `main` lands without "up to date" via REST squash merge; the merge queue is off (ci-process)
- 0451 Docs state what holds: ADRs record decisions, area specs hold the rules (product-docs,ci-process)

### PROPOSAL (5)

- 0285 Proof inclusion (anp) ships as the omadia-proof plugin on top of the receipt chain — Accepted design, implementation not planned (#442); nothing built
- 0286 A versioned deployment directory with check and plan gates; agent-run apply comes later and only as a granted capability — Accepted design, implementation not planned (#582); nothing built
- 0287 The audio meeting source is part of the Teams channel plugin and joins as the agent's own tenant user — Accepted design, nothing built; spikes pending
- 0288 Satellites are outbound-only capability bridges; agents stay on the hub — Accepted design, implementation not planned (#746); nothing built
- 0289 The Linear channel is a third plugin, with one Linear app per agent — Accepted design, implementation not planned (#1031); nothing built

### DROPPED (3)

- 0010 → none: Canvas packages left the repo (#1682); no icon vocabulary here
- 0221 → 0265: Fully superseded by 0265
- 0381 → 0437: Merge queue never switched on; 0437 turned it off for REST squash

## Areas

| Area | Spec (phase 2) | Decisions (phase 3) | Words |
| ---- | -------------- | ------------------- | ----- |
| product-docs | [x] | [x] | 1,422 |
| agent-model | [x] | [x] | 14,767 in 6 parts (core 3,980; consultation 2,747; teams 2,363; rooms 2,006; workforce 1,800; access 1,871) |
| facilitators | [x] | [x] | 2,687 |
| plugin-platform | [x] | [x] | 17,383 in 9 parts |
| builder | [x] | [x] | 3,845 in 2 parts |
| turn-pipeline | [x] | [x] | 5,604 in 3 parts |
| models | [x] | [x] | 4,351 in 2 parts |
| privacy | [x] 19,535 in 9 parts (V1–V5) | [x] | |
| auth | [x] 22,182 in 9 parts (A1–A6) | [x] | |
| memory | [x] 7,540 in 6 parts (M1–M6) | [x] | |
| conductor | [x] 8,270 in 6 parts (C1–C6) | [x] | |
| channels | [x] 5,360 in 4 parts (H1–H5) | [x] | |
| mcp | [x] 7,840 in 6 parts (X1–X5) | [x] | |
| builtin-tools | [x] 2,176 (B1–B2) | [x] none | |
| web-ui | [x] 6,400 in 5 parts (W1–W5) | [x] | |
| desktop | [x] 1,591 (K1) | [x] | |
| deployment | [x] 2,930 (E1–E3) | [x] | |
| ci-process | [x] 3,050 (G1–G3) | [x] | |

## Method notes (phase 2 onwards)

- Owner review of phase 1 on 2026-12-10: classification approved as committed in aa05f97b8, open questions read as chosen.
- A record in several areas: each area pass places the statements its area owns; statements owned by a later area wait for that pass. The last area of a record places everything not yet carried (check with `rg "ADR NNNN" docs/areas`). `done` becomes `yes` for a `RULE` row when its last area is written.
- Specs, ADRs and `REDIRECTS.md` must not name the old brand outside `rebrand-keep:start` / `rebrand-keep:end` lines (CI gate `npm run check:old-brand`; it checks tracked files, so `git add` before running it).
- `middleware/test/docsClaimsGuard.test.ts` reads ADR 0001 and 0005 by file name (retired-claim scan): those files must keep their names and must not regain a retired claim. Positive check: ADR 0005 must keep one sentence that mentions "process-local deduplication" together with "15 minutes" and "1,000 records"; its phase-3 rewrite keeps that sentence (the guard test is not ours to change).

- Extraction: subagents follow `EXTRACT_PROMPT.md` and write `extract/<area>/<batch>.md` (committed; deleted with this folder). Each lists, per record, the statements its area owns (with OK / DEVIATION / UNVERIFIABLE and evidence) and a "Deferred" line per other area. A later area greps `extract/*/*.md` for `Deferred: … <area>:` as a loss check besides reading its records.
- `RULE` rows whose ledger `target` names another area are read in that area's pass, not in every area they touch (agent-model pass skipped 0032, 0166, 0241, 0242, 0279, 0290, 0298, 0299, 0316, 0321, 0322, 0323, 0355, 0376, 0394, 0413, 0429, 0433, 0438). If that pass finds a statement agent-model owns, it adds a rule to the right `agent-model*.md` part (next free `AGT-` id).
- An area pass also reads `RULE` rows whose `target` is that area even when their `areas` column does not list it (found: 0060, 0063, 0159, 0264 → plugin-platform; 0175 → mcp).
- For `MERGE` rows `target` reads `<survivor> | <rule ids>`.
- `node docs/adr-migration/checkspecs.mjs` checks budgets, rule-id uniqueness and prefixes, anchors and relative links of every spec; run it before each spec commit.
- From turn-pipeline on, one extraction batch per area also collects the `<area>:` items of earlier `Deferred:` lines (heading "Deferred to <area> from earlier areas" in the extract), so the loss check runs per area.
- Next free rule ids: DOC-24, AGT-152, FAC-28, PLG-125, BLD-31, TRN-41, MOD-32, AUT-56, PRV-37, MEM-42, CON-40, CHN-27, MCP-48, TLS-13, WUI-36, DSK-9, DEP-16, CIP-14. Phase 3 done; next: phase 4 (remove, redirect, issues), per PLAN.md.

## Open questions

- deployment (high-stakes): ADR 0086 says the public image has no subscription CLI, but `publish-images.yml` builds every published middleware image with `INSTALL_SUBSCRIPTION_CLIS=true` (D-173; MOD-12 now states the pipeline's behaviour). The owner decides which side holds (licence of the vendor CLI).

<!-- One line each: ADR number, question, the reading the agent chose. -->

- Phase 3, Rules sections: an ADR links the union of its own ledger target and the targets of the records that MERGE into it.
- Phase 3, decisions whose code deviates: the ADR states what holds and names the drift (0015 ← D-21); parts in force only on paper are left out of the ADR text and stay in DRIFT.md (0019 labels on instructions and skills, D-6; 0021 short answers by default, D-130).
- Phase 3: ADR 0014's "builders are admin tools, never agents" and "Hub categories follow the kinds" have no spec rule; they stay as binding text in ADR 0014.

- 0023 item 2 (generic `archetype.agent_settings` contract) is in the facilitators spec (FAC-5), the only archetype plugin today; the agent-model core part has no room left.
- 0029 vs ADR 0405 (D-14): the spec states the CI as it runs (pinned published plugin-api); the record's checkout-and-build reading is drift.
- 0166 vs code (D-21): the spec states the code (no archetype plugin gets the shared pool); ADR 0015's rewrite in phase 3 should say so.
- 0067, 0068: the unbuilt parts (own-origin publish gateway; skill lifecycle transitions, personal owner assignment, name resolution, sharing as grant — code exists without a caller) are not rules; each record gets one issue in phase 4.
- 0400 item 1 vs code (D-9): the spec states the code (exact registry description counts as a fill) and logs the record's reading as drift.
- 0217 UI parts (model-default tick, radar polygon, "50 is neutral" text): left to the web-ui pass; the kernel side is AGT-50.
- 0383, 0432 say `Proposed` but are merged and cited; read as in force (agreed classification).

- 0285–0289: accepted by the owner on 2026-11-27, but "implementation is not planned" and nothing is built. Read as `PROPOSAL` (docs state what holds); each becomes an issue that says it was owner-accepted. Reclassify to `DECISION` if accepted-but-unbuilt designs should stay as ADRs.
- 0067, 0068 (`Proposed`): partly in force. The parts in force (immutable versions plus pointer; signed manifest, promotion route) are `RULE builder`; the unbuilt parts (own-origin gateway; skill lifecycle, owner assignment) go into one issue each in phase 4.
- 0052 ← 0105, 0452: read as one decision (one session gate; public reach only by the core list or an operator grant). 0105 is cited more often; survivor is 0052 by the lowest-number rule.
- 0384 ← 0387, 0432: the team relation and the team edge as consult permission read as one decision. Alternative: 0387 stands alone.
- 0102 ← 0290, 0355, 0394: the credential broker chain folds into one decision.
- 0017 ← 0165, 0195, 0196, 0215: the model-gateway chain folds into 0017; 0086 (subscription login) stays a models rule with its no-DPA residual risk kept as a spec risk rule.
- 0409 ← 0442, 0447, 0450: survivor 0409 although 0302 is lower, because 0302 holds only a narrower check (RULE) and the decision that the kernel owns turn identity starts in 0409.
- 0049 ← 0405, 0113 ← 0396: later records that replaced one clause of an earlier decision fold into it rather than standing alone.
- Demoted to `RULE` by the bar (strength-1 or one-area, residual risks kept as spec risk rules): 0037, 0057, 0064, 0086, 0096, 0133, 0151, 0161, 0163, 0164, 0180, 0193, 0216, 0217, 0218, 0220, 0240, 0251, 0266, 0301, 0380, 0385, 0420, 0433, 0435. Any of these can be raised to `DECISION` on review.
- When a chain's earlier record is `RULE` (0008, 0028, 0056, 0074, 0124, 0125, 0142, 0145, 0398), the later records that revised it are `RULE` too (0205, 0127, 0232, 0265, 0414, 0192, 0419, 0212, 0182, 0412), not `MERGE`.
- 0006, 0155, 0159, 0160, 0161: the operator-UI code lives in `byte5ai/idaria-admin` (ADR 0364). Kept as `RULE web-ui` to lose nothing; phase 2 checks them against that repository and drops what no longer holds.
- 0010: `DROPPED none` (the canvas packages left the repo in #1682). Phase 2 rechecks that no renderer in this repo still binds the icon specs.
- Status drift seen while classifying: 0382, 0383 still say `Proposed` but are on `main` (#2454); 0381's body still says `Proposed`; 0152 still says installers build on every release (0372 changed it); the ledger's `superseded_by` lists records that are only amended in part (0012, 0013, 0113, 0386, 0387).

- web-ui (settled): ADR 0397's `accountId` is the session `sub`, not `users.id` (WUI-9, D-149). Open for the owner: ADR 0155's Lume rule no longer holds in idaria-admin and no record replaces it (D-145); most of ADR 0159's i18n checks were replaced by idaria-admin's own rules (D-160); 0160's per-segment boundaries and guard are gone (D-146). D-163 is material: saving a workflow in the designer drops `human.notifyOnOpen`, so a quiet step messages its holders again. UI rules are checked at the admin-ui.json pin f8f9c6c.

- memory: D-96 (an `enforce` context turn reads transcripts, against ADR 0116's unconditional sentence) is privacy-relevant; the owner decides whether the record meant only `enforce-strict`/`members` or the code leaks. ADR 0034's deferred "no notification for scopes, reservations, kill switches, grants" was not in the facilitators spec and is placed as MEM-5.
- mcp: three behaviours changed after their records without an amending ADR and the specs state the code: a stdio timeout retires the child (#2307, D-131), import refuses bad stdio env keys with 422 while an operator save answers 400 (#2532, ADR 0402), the server list shows `refusedEnvKeys` (#2529). The owner decides whether any of these needs a record. ADR 0418 says the wizard sets `plugin_only` for a plugin connect; the kernel sets it at creation from the entry's `recommended_access` (MCP-45). For the web-ui pass: the pinned UI (idaria-admin f8f9c6c) shows a fixed stdio hint and never uses `stdioIsolated`/`stdioIsolationError` (ADR 0270), and shows "active" for a binding whose key is revoked or expired instead of "Key inactive" (ADR 0213); both are in X3's notes.
- builtin-tools: the dataset tools `query_dataset` and `read_attachment` (kernel tools in `harness-orchestrator/src/tools/`) are placed in builtin-tools (TLS-12), not turn-pipeline. Office importing `@idaria/orchestrator` directly sits uneasily with "plugins import no kernel code"; treated as a built-in exception, not decided by any record.
- conductor: ADRs 0434 and 0443 are `Proposed` in their files but implemented and cited as in force (0417, 0438); treated as in force. `CONDUCTOR_AGENT_EGRESS_MODE` still defaults to `audit` (ADR 0438 promised enforcement after one release).

## Issues to open in phase 4 (follow-ups found in phase 3)

Unbuilt follow-ups that DECISION records named; they are not rules, so they went into issues (#2962 to #2964, see `issues.tsv`).

- ADR 0387 item 13 (now in 0384): keep a lead's answers readable by restoring the member's wording with the member's surrogate table and masking it again at once with the lead's shield.
- ADR 0396 follow-up (now in 0113): a lower password minimum for accounts with a second factor once local MFA exists (NIST allows 8; the breach list then needs a lower floor).
- ADR 0424 follow-ups: Entra groups as a holder source for groups; accounts without administrator rights; read-access audit beyond `admin_use` and `unattended_use`.

## Run log

<!-- One line per session: date, start commit, end commit, what was done. -->

- 2026-12-10, 17fd40339 → (this commit): phase 0 (ORIGINALS_SHA fa18521da) and phase 1. Eight read-only subagents pre-classified the records in number ranges; the agent applied the bar across all of them (106 candidate decisions cut to 74), folded the supersession chains and wrote the ledger in one pass. Stopped for review.
- 2026-12-10, b7f094e65 → 108bca760: owner approved phase 1; phase 2 specs for product-docs, agent-model (6 parts), facilitators and plugin-platform (9 parts) written from subagent extracts (`extract/`), each rule checked against the code; drift D-1 to D-44 logged. Builder extracts (B1, B2) are committed and waiting.
- 2026-12-10 (same session, later): builder, turn-pipeline (3 parts) and models (2 parts) specs written; drift up to D-65. Privacy (V1–V5) and auth (A1–A6) extractions launched; when they land, write `privacy*.md` and `auth*.md` with `Tested by:` lines.
- 2026-12-10: auth done (AUT-1..54 in 9 parts, D-66..D-81) and privacy done (PRV-1..36 in 9 parts, D-82..D-95); every rule carries Tested by lines. Next: memory.
- 2026-12-10: memory done (MEM-1..39 in 6 parts, D-96..D-106). Conductor extracts C1–C5 done.
- 2026-12-10: conductor done (CON-1..38 in 6 parts, D-107..D-123); C6 placed TRN-38, MOD-30, BLD-30, AGT-148, PLG-123, FAC-27 in finished areas.
- 2026-12-10: channels done (CHN-1..24 in 4 parts, D-124..D-130; D-126/D-129: plugin-stated origin ids dropped at intake). H5 placed MEM-40, AGT-149, PLG-124, AUT-55.
- 2026-12-10: mcp done (MCP-1..46 in 6 parts, D-131..D-140); X5 placed TRN-39, TRN-40, MOD-31, CHN-25, CON-39, AGT-150 in finished areas and added sources (AUT-11 ← 0139, PRV-16 ← 0297).
- 2026-12-10: builtin-tools done (TLS-1..12 in one file, D-141..D-143).
- 2026-12-10: web-ui done (WUI-1..35 in 5 parts, D-144..D-170; checked at the pinned idaria-admin commit); CHN-26, MCP-47, AGT-151 hold the kernel halves found.
- 2026-12-10: desktop done (DSK-1..8, D-171..D-172; MEM-41 holds the kernel's SCRAM rule).
- 2026-12-10: deployment done (DEP-1..15 in one file, D-173..D-177; D-173 high-stakes: the published image carries the subscription CLI).
- 2026-12-10: ci-process done (CIP-1..13 in one file, D-178..D-182; DOC-23 takes 0157's docs part). Phase 2 complete: 18 areas, every RULE/MERGE row done, every DECISION row has a target.
- 2026-12-10/11, 0a6a2ed01 → (this commit): phase 3 done. All 74 DECISION ADRs rewritten to the short form (≤700 words, no code paths, Rules = own plus merged records' rule ids), one commit per area; drafts by subagents from a shared brief, reviewed and checked here. Specs gained the statements the rewrite found unplaced (PLG-67, PLG-114 purge lock cycle, TRN-27, MEM-34); D-183 logged; follow-ups for phase-4 issues listed above.
- 2026-12-11: phase 4 done. 193 issues opened over REST (D-1..D-183 → #2772..#2954, proposals 0067, 0068, 0285–0289 → #2955..#2961, follow-ups → #2962..#2964; map in `issues.tsv`); 296 record files removed; `docs/adr/REDIRECTS.md` written; 809 links to removed files point at their redirect row; every `see DRIFT.md D-n` in specs and ADRs links its issue; comment on #2768 lists 69 PRV/AUT rules with untested parts. The code comment in `harness-orchestrator/src/mcp/mcpClient.ts` naming `docs/adr/0008-…` stays (code); REDIRECTS row 0008 resolves it.
- 2026-12-11: phase 5 done (ADR index, docs/areas/README.md with the topic map, short template, AGENTS.md ADR-Abgleich, CLAUDE.md, docs/README.md, PR template, new adrIndexGuard.test.ts green with docsClaimsGuard). Phase 6 started: loss check of all 186 high-stakes records and a 15-record sample of the others by fresh subagents.
- 2026-12-11: phase 6 loss check: all 186 high-stakes records checked (57 findings fixed in 44147277d); other-area samples 1–4 each found 3–5 records with dropped conditions or residuals (fixed or queued in the scratch FINDINGS2). Next: check every remaining non-high-stakes record, fix, draw a confirming sample, then the PR report and deleting this folder.
- 2026-12-11: phase 6 done: full loss check (all records), about 90 gaps restored, confirming sample clean; report in the PR description; this folder deleted next.
