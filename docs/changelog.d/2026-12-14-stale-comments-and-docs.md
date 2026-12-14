### Fixed — stale comments and docs that described old behaviour (2026-12-14)

Comments and docs now say what the code does. The preview chat and the handoff doc name
`CapturedTurnContext.refused` instead of the gone `CliChatAgent.refusedByPolicy`; the field
review page is `/privacy/fields`; security architecture §6c lists the subscription-CLI loopback
once (under the CLI turn's handle) and its residuals name only the bypassed tool's returned error
and `captureRawToolResult`. `IDARIA_INJECTIVE_SCOPE_KEYS` is documented in `kernel/.env.example`
and handoff §10 (no new variable, no default change). The plugin migration lock comment no longer
claims the core migrators use a session lock, and `kernel/migrations/README.md` lists the graph
and memory series and warns that `src/services/graph/migrations` is read by no runner. The workflow builder's prompt lets an agent step's output cross into a follow-up (it carries the run's labels; only
null, a boolean, a finite number or a string of at most 1,000 characters crosses), and `passPathRefusal` says its agent-output refusal applies to legacy runs only (it refuses transcript paths for every run). Spec 005 FR-008 and
FR-009 note what is met and the declared-zone rule. The `scopedCoreApi` header includes turn
handling, the diagram and document routers name the route-prefixed signature, the `x-user-id`
identity comments are gone, and the workforce plan comment no longer mentions limits. PLG-78
states the real audit row shapes and PLG-40 names migration 0154. The builder prompt change can change the workflows the model writes; no runtime enforcement changes.
