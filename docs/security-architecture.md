# Security architecture: section index

The security rules live in the area specs ([`areas/README.md`](areas/README.md)); this file only maps the old section
numbers, which code comments and ADRs still cite (`security-architecture §10m`), to those rules. Spec files are under
`docs/areas/`. Credentials belong in the deployment vault, never in prompts, config or this repository.

| § | Topic | Rules |
|---|---|---|
| 1 | No credentials in prompts, agent config or manifests | auth-secrets AUT-100 |
| 2 | Outbound calls through kernel routes; the FX rate fetch | auth-secrets AUT-105; models MOD-35; models-gateway MOD-61 |
| 3 | Helpers get scoped lookups, never the raw graph | memory-recall; agent-model-runtime-agent AGT-163, 164 |
| 3a | Subscription-CLI process boundary, deny list, gate tests, Privacy Shield on that path | models-subscription MOD-42–47, 50–53; models MOD-12; models-gateway MOD-18; privacy-runtime PRV-35 |
| 3b | Agent sandbox resource ceilings | builder BLD-31 |
| 4 | Plugin install surface: hash pinning, no publisher signature, trusted in-process code | plugin-platform; plugin-platform-install; plugin-platform-access PLG-52 |
| 4 | Agent/plugin boundary, model gateway, plugin network sandbox | plugin-platform PLG-8, 9, 12; plugin-platform-access PLG-49, 50; plugin-platform-tools PLG-185; plugin-platform-runtime PLG-192; models-gateway MOD-17 |
| 4 | Kernel services are contract facades; request identity; caller-bound services | plugin-platform-tools PLG-61, 64; plugin-platform-scopes PLG-90–92; auth-ownership AUT-48 |
| 4 | Channel routes need a session | plugin-platform-access PLG-45, 47, 48; auth-access AUT-49 |
| 4 | Builder preview rights; plugin workflow templates | builder-plugin-builder BLD-22–26; conductor-runs CON-53 |
| 4 | `ctx.tools.invoke` only inside a grant, memory in the caller's scope; capabilities without an agent | plugin-platform-tools PLG-54–60, 180, 183; plugin-platform-access PLG-163; plugin-platform-runtime PLG-194 |
| 4 | Audience floor, context memory, consultation | memory-context; plugin-platform-services PLG-27–33; memory-recall MEM-34; agent-model-consultation AGT-59, 62, 63, 75 |
| 4 | Discretion labels and egress; which channels reach a context tree | privacy-runtime PRV-36; privacy-attachments PRV-23; agent-model-access AGT-141, 145, 146; auth-identity AUT-29 |
| 4 | Directory people, administrator direct sends, recipient grants | plugin-platform-io PLG-80–85; channels-adapters CHN-24; agent-model-runtime-agent AGT-173, 174 |
| 4 | Plugin tools read the turn's bound uploads | plugin-platform-io PLG-75–78; plugin-platform-identity PLG-187 |
| 4 | Plugin MCP grants; curated MCP catalog | plugin-platform-scopes PLG-88, 89; mcp-catalog MCP-42–46, 60 |
| 4a | npm audit gate, Dependabot scope, one Node runtime | ci-process CIP-5, 6, 15; deployment DEP-17 |
| 5 | Signed artefact URLs | builtin-tools TLS-3, 4 |
| 5-1 | Stored attachments bound at upload | privacy-attachments PRV-20 |
| 5-2 | The speaker's time zone | turn-pipeline-origin TRN-28 |
| 5a | Office exports carry no caller formula | builtin-tools TLS-8, 15 |
| 5b | Plugin routes `auth: 'session'` | plugin-platform-access PLG-48; builder-plugin-builder BLD-34 |
| 5b-1 | `auth: 'teams-sso'` token verification | channels-turns; builder BLD-29 |
| 5b-1a | Access scopes for plugin routes and tools | plugin-platform-scopes PLG-93, 96, 97; turn-pipeline-origin TRN-36; auth-access AUT-50, 52; builder-plugin-builder BLD-33 |
| 5b-2 | Channel accounts linked to idaria accounts | auth-identity AUT-29; auth-ownership AUT-45; channels-turns CHN-13 |
| 5b-3 | Entra directory people, per-person tokens | auth-identity AUT-29–31; auth-ownership AUT-46 |
| 5b-4 | Teams chat installs on delegated sign-in | channels-turns CHN-17 |
| 5c | Per-agent plugin assignment covers native tools | agent-model AGT-21, 22; plugin-platform-runtime PLG-194 |
| 5d | Helpers stay inside their agent's envelope | agent-model-runtime-agent AGT-163, 164 |
| 5e | Least privilege: no auto-attach, broad-reach confirmation | agent-model AGT-17, 19; agent-model-workforce AGT-117; agent-model-runtime-agent AGT-166, 168 |
| 6 | Cached data, rendered tables, `deliver_data` side channel | privacy-shield; turn-pipeline TRN-58 |
| 6a | Dataset link keys | privacy-attachments; privacy-provenance |
| 6b | Uploaded PII cells encrypted at rest | privacy-provenance PRV-59 |
| 6c | Tool errors withheld or redacted | privacy-tools PRV-27, 64; privacy-exemptions PRV-16, 18; mcp-public MCP-32 |
| 6d | `privacy_profile` is no shield control | privacy PRV-3; agent-model AGT-45, 48 |
| 6e | Fact-check requests under the turn's privacy view | privacy-provenance PRV-15, 63; turn-pipeline TRN-41, 56 |
| 6f | What the shield masks and what passes as it is | privacy-shield PRV-5–7, 38, 41; privacy-receipts PRV-9, 10; privacy-provenance PRV-13, 59–62; privacy-exemptions PRV-17, 18; privacy-attachments PRV-21, 22, 24; privacy-tools PRV-30; privacy-runtime PRV-33, 35, 68; privacy-classification PRV-50–57; privacy PRV-58; auth AUT-8 |
| 7 | Conductor generic webhooks | conductor-results CON-68; conductor-runs CON-11 |
| 7d | Webhook hardening | conductor CON-4, 44; auth-api AUT-32, 33 |
| 7b | Tamper-evident receipt chain | privacy-receipts PRV-11, 49; README PRV-12 |
| 7c | Fact-check verdicts, `enforce` gate, re-entry, evidence judge and lookup | turn-pipeline TRN-3–6, 56, 57; turn-pipeline-fact-check TRN-46–55; turn-pipeline-loop TRN-12, 14, 63, 64 |
| 7a | Conductor approvals, cancellation, baton audit | conductor-runs CON-13, 50; facilitators FAC-20, 22 |
| 8 | Vault contents; provider keys; agents' own bot tokens; master-key posture off `/health` | models-gateway MOD-19, 20; models MOD-8; channels CHN-3, 30, 34; auth-secrets AUT-23 |
| 8a, 10i | Desktop secret custody and shell: dropped (ADR 0481) | none |
| 8a-1 | Database notifications are hints | memory MEM-59 |
| 8b | SCRAM-only database connections | memory-stores MEM-41, 60 |
| 9 | API-key authentication | auth AUT-1–4, 6; auth-secrets AUT-103 |
| 10 | Administrator surfaces vs. `/api/dev` | auth-api AUT-35 |
| 10a | Tenant checks never authorise table-wide statements | models-gateway MOD-59 |
| 10b | Session renewal and absolute cap | auth AUT-5–7; auth-sessions AUT-59, 60 |
| 10c | Credential asks | auth-credentials AUT-17, 19–21 |
| 10d | WebSocket upgrade authentication | channels CHN-7, 35; auth-sessions AUT-62 |
| 10e | Same-origin return URLs | auth-sessions AUT-64 |
| 10f | Self-update control plane | deployment DEP-4, 5; deployment-ops DEP-22 |
| 10g, 10h | Admin UI login gate, public allowlist, response headers | web-ui WUI-1–3, 36, 37 |
| 10j | Filesystem attachment store | memory MEM-58 |
| 10k | Server-side session revocation | auth AUT-6, 7; auth-identity AUT-25; auth-sessions AUT-59, 61–63 |
| 10l | First-user setup | auth-api AUT-36 |
| 10m | Password sign-in rate limiting | auth-identity AUT-26–28; auth-gates AUT-37, 38, 66, 67; auth-api AUT-34 |
| 10n | Credential broker egress | auth-credentials AUT-13–16, 18; auth-credentials-agents AUT-109–111 |
| 10o | Request trust boundary (forwarded headers) | auth-gates AUT-40 |
| 10p | MCP outbound targets and stdio servers | mcp-servers MCP-14, 16–21, 52, 62; auth AUT-11 |
| 10q (purge) | Danger-Zone memory purge | memory-context MEM-15; memory-purge MEM-26, 56, 57 |
| 10q (audit) | Admin audit trail | auth-api AUT-32, 33, 107 |
| 10r | Ephemeral run state, owner-scoped run seams | conductor-actions CON-63; conductor-runs CON-12 |
| 10s | Provider credentials leave with the plugin | plugin-platform-data PLG-170 |
| 10t | Decision model and MCP reads on the fast lane | turn-pipeline TRN-10, 59 |
| 10u | Provider keys for the canvas plugin | plugin-platform-runtime PLG-195 |
| 10z | One agent speaks: routing, speaker, identity guard | agent-model-rooms; agent-model-teams; agent-model AGT-3, 8 |
| 10za | Execution scopes bound closings | facilitators FAC-8, 9 |
| 10zb | `ADMIN_TOKEN` surface before the session gate | auth-secrets AUT-104 |
| 10zc | Channel attachment reads over loopback; fast-lane output | turn-pipeline-loop TRN-23; channels-turns CHN-16 |
| 10zd | Web-chat uploads | privacy-attachments PRV-20, 65; auth-ownership AUT-43 |
| 10ze | Credential broker as an agent capability | auth-credentials AUT-13–20; auth-credentials-agents AUT-110–113 |
| 10zf | Bounded failure text of channel plugins | channels-providers CHN-19 |
| 10zg | Workflow steps are no agent tools (`conductor_only`) | conductor-actions CON-34, 35, 65, 66; plugin-platform-io PLG-87 |
| 10zh | A workflow started by another workflow's end | conductor-workflows CON-25–27 |
| 10zi | An agent can keep uploads from its model | privacy-uploads PRV-31, 66 |
| 10zj | User purge from plugin declarations | plugin-platform-data PLG-103–107; plugin-platform-purge PLG-108–112, 188; plugin-platform-scopes PLG-186 |
| 10zk | Conductor run discretion labels | conductor-labels CON-30–33, 72, 73 |
| 11 | Reviewer checklist: replaced by the area specs | [`areas/README.md`](areas/README.md) |
