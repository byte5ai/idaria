# MCP — rules (server configuration, static headers, stdio servers)

<!-- Part 3 of the mcp spec; see mcp.md for the parts. Paths are relative to `kernel/`; `orch` is
`packages/harness-agent-runtime/src`. The image and Compose halves of the stdio rules are in the deployment spec. -->

**Code:** `src/services/{mcpStaticHeaders,mcpConfigService,mcpStdioConfigSchema,mcpOutboundHostGuard,mcpStdioIsolationProbe,mcpSourceClient}.ts`,
`src/routes/{agentBuilder,mcpServerInput}.ts`, `src/agents/helperToolHydration.ts`, `orch/mcp/stdioIsolation.ts`, `src/config.ts`
**Decisions:** [ADR-0211](../adr/0211-stdio-mcp-servers-share-the-middleware-trust-domain.md) stdio servers and trust,
[ADR-0473](../adr/0473-an-administrators-yes-to-a-risk-is-an-acknowledgement-in-code.md) acknowledgement in code

## Route input

<a id="mcp-51"></a>**MCP-51** — The administrator MCP routes check input before anything is stored
(`src/routes/mcpServerInput.ts`). `POST /api/v1/admin/mcp-servers` answers `400 invalid_mcp_server` with `code`:
`name_required`, `name_too_long` (trimmed name over 120 characters), `invalid_transport` (not `stdio`, `http` or
`sse`), `invalid_status` (not `enabled` or `disabled`; default `enabled`), `endpoint_required`, `endpoint_invalid` (an
`http`/`sse` endpoint that is no http(s) URL with a host once its `{placeholder}` segments are filled). An MCP source
takes the same name check (`invalid_mcp_source`) and needs an http(s) URL (`400 invalid_source`, `url_invalid`). A
taken name is `409`: for a server created by hand or imported from a source `config_validation` with
`code: config.mcp_server_name_exists` (the store maps the unique violation first), from the catalog's pre-check
`mcp_server_exists` with `code: name_taken`, for a source `invalid_source` with `code: name_taken`. Under
`/mcp-servers/…` and `/mcp-sources/…` a first path segment that is neither a UUID nor a literal route (`rescan-all`, `from-source`, `from-catalog`) is
`404 { error: 'mcp_not_found', code: 'not_found' }` before any handler.
*Source: #1955 (no ADR).*

## Static headers and secret config

<a id="mcp-14"></a>**MCP-14** — Static headers and API keys are Vault-backed templates, never row values.
`PUT /api/v1/admin/mcp-servers/:id/headers` (and `headers` on `POST /api/v1/admin/mcp-servers`) takes
`[{ name, value?, secret }]`. A plain header is stored as typed; a secret header is stored on the row only as the
template `{header_<name>}`, and its value goes to the Vault (namespace `@idaria/mcp-config`, key
`<serverId>:header_<name>`, the name lower-cased with every non-alphanumeric as `_`). A secret header sent without a
value keeps the stored one; a new secret header without a value is refused (`header_secret_required`).
`GET …/mcp-servers/:id/headers` returns names and `secretSet`; no route returns a secret header value. A header change
is audited as `mcp_server.config_change` with header names only.
*Source: ADR 0210.*

<a id="mcp-15"></a>**MCP-15** — Header input is refused with `400 invalid_mcp_headers` and nothing written unless:
names are RFC 9110 tokens of at most 100 characters (`header_name_invalid`); no name the transport owns (`Host`,
`Content-Type`, `Content-Length`, `Accept`, `Connection`, `Transfer-Encoding`, `Mcp-Session-Id`,
`Mcp-Protocol-Version`, `Last-Event-Id`, … → `header_name_reserved`); no duplicates, compared by Vault field key
(`header_name_duplicate`); no CR, LF or NUL in a value and at most 8192 characters per value (`header_value_invalid`);
at most 20 headers (`headers_too_many`). `Authorization` is an allowed static header; on a server that also runs OAuth
the OAuth bearer token wins. stdio servers take environment variables (config fields), not headers: headers on a stdio
row are refused (`headers_not_supported`).
*Source: ADR 0210.*

<a id="mcp-16"></a>**MCP-16** — Secret config fields work in the endpoint URL too: `McpConfigService.getConfigEndpoint`
fills secret placeholders per call (through the auth provider's `getConfigEndpoint`), never on the pooled config or the
row. The Discover placeholder guard (`422 mcp_endpoint_placeholder`) counts a secret field with a stored Vault value as
configured. The connect guard checks the final URL, after placeholder and secret substitution. For `http`/`sse`
servers the config schema is reconciled with endpoint and header placeholders on every read and save
(`reconcileConfigSchema`): new placeholders appear, existing labels and secret flags are kept, gone fields are dropped
and their Vault secrets deleted. Deleting a server deletes its config secrets (secret fields and secret headers) from
the Vault, best effort, after the connection is gone. A changed header or secret drops the pooled connection through
the invalidation of [MCP-3](mcp.md#mcp-3). Accepted by the maintainers: a secret in the endpoint URL can be quoted by a
transport or upstream error; only the re-scan redacts the server's stored secrets out of its failure text
(`redactSecrets`), other error paths only redact by pattern, and the UI recommends a header.
*Source: ADR 0210.*

## Targets and the stdio switch

<a id="mcp-17"></a>**MCP-17** — Which hosts an administrator-configured MCP server may reach is
[AUT-11](auth.md#aut-11); catalog endpoints keep the stricter rule of [AUT-10](auth.md#aut-10). The stdio switch
`MCP_STDIO_ENABLED` has the built-in default `true` (from-source runs and non-Compose instances; the
Compose default is in the deployment spec). With `false`, creating a stdio server by hand or by catalog import answers
`400 { error: 'mcp_stdio_disabled', code: 'stdio_disabled' }`, and an existing stdio row is refused at connect time
with no process started. Catalog imports only ever write `npx -y -- <package>`, the name checked against a strict npm
name grammar (at most 214 characters); a manual entry accepts any command. The audit of a stdio save logs id, name,
source and actor, never the command line. Accepted by the maintainers: redirects are not re-checked by idaria (the SDK
transports' same-origin default is not an idaria control).
*Source: ADR 0139; ADR 0211; ADR 0108.*

<a id="mcp-52"></a>**MCP-52** — How the administrator outbound rule ([AUT-11](auth.md#aut-11)) and the connect guard
answer. On save only `blocked_host` is refused (`400 mcp_endpoint_refused` for a server endpoint, `400 invalid_source`
for a source URL, both `code: blocked_host`); an endpoint still holding `{placeholder}` segments is checked once filled,
at connect. The connect guard runs before anything is dialled or spawned on Discover, Re-scan all, the periodic
re-scan, runtime tool calls and plugin `ctx.mcp` calls. Discover answers its refusals as
`502 { error: 'mcp_discover_failed', code }` (`blocked_host`, `stdio_disabled`, `stdio_isolation_unavailable`,
`config_env_unavailable`) without the OAuth fallback; `GET …/auth-status` and `POST …/authorize` refuse a blocked host
with `502 mcp_endpoint_refused` (`blocked_host`) before fetching OAuth metadata; a failed catalog fetch
(`GET /mcp-sources/:id/catalog`) answers `502 mcp_source_unreachable` with the source error's `code`; a failed fetch
on `POST /mcp-servers/from-source` answers that code as `error` (`404` for `catalog_entry_not_found`, else `502`). A re-scan
records a refusal as that server's failure and goes on with the others.
*Source: ADR 0108; ADR 0139.*

## stdio servers

<a id="mcp-18"></a>**MCP-18** — Trust: with `MCP_STDIO_RUN_AS` unset (from-source run, or an administrator who
unsets it) a stdio server runs as the kernel's OS user and is inside the kernel's trust domain: it can read the
kernel's data directory and so every stored secret; saving or importing one is a decision to trust that code with
all of it. With `MCP_STDIO_RUN_AS` set, MCP-19 applies. On every install a stdio child gets only the MCP SDK's curated
base (`HOME`, `LOGNAME`, `PATH`, `SHELL`, `TERM`, `USER`), the locale variables `LANG`, `LC_ALL`, `LC_CTYPE` and `TZ`
(copied from the kernel when set) and the row's config env (administrator values and Vault secrets), never the
kernel's process environment; the env is passed through `execve`, never on a command line. Accepted by the owner:
with stdio on and `MCP_STDIO_RUN_AS` unset, a stdio server and a catalog
package can read every stored secret; on from-source runs isolation is the env scrub only unless
the administrator creates a user and a sudo rule and sets `MCP_STDIO_RUN_AS`.
*Source: ADR 0211; ADR 0270.*

<a id="mcp-19"></a>**MCP-19** — `MCP_STDIO_RUN_AS=<user>` (a plain POSIX name, `^[a-z_][a-z0-9_-]{0,31}$`; empty means
unset) starts every stdio child through `sudo -n -E -H -u <user> -- <command> <args…>`. Fail closed: before the first
stdio spawn the connect guard runs `sudo -n -E -H -u <user> -- true` (`createStdioIsolationProbe`); success is cached
for the process lifetime, a failure for 30 s; on failure the connect is refused with guard code
`stdio_isolation_unavailable` (Discover answers `502 mcp_discover_failed`, like `stdio_disabled`) and no child is
started, never a silent fallback to the kernel's user. `GET /api/v1/admin/mcp-servers` reports `stdioIsolated`
(run-as configured) and, while stdio is enabled and the probe fails, `stdioIsolationError` with its reason. Isolation
removes access to secrets, not the shared network or CPU. Accepted by the owner: all stdio children share the one
run-as user, so a hostile stdio server can read the others' `/proc/<pid>/environ` (their config values including Vault
secrets), files and npm caches and signal them (one user per server is the follow-up); the child shares the
container's network and can reach Postgres, sidecars and the kernel's port without their credentials; a server
that used files under `/data` or the kernel's home no longer finds them; a runtime that forbids setuid makes
stdio refuse with `stdio_isolation_unavailable` until it allows it or the administrator unsets `MCP_STDIO_RUN_AS`.
*Source: ADR 0270.*

<a id="mcp-20"></a>**MCP-20** — With `MCP_STDIO_RUN_AS` set, a `/bin/sh` shim (`MCP_STDIO_CHILD_SHIM`) runs as the target
user between sudo and the server. It sets `umask 077`, gives each server its own npm cache
`$HOME/.npm-cache/<first 16 hex of sha256(server id)>` (a row's own `npm_config_cache` wins), and supervises: it starts
`setsid "$@"` (plain `"$@"` where `setsid` is missing) in the background with the kernel's stdin passed on, waits
for the server and returns its exit status (no `exec`). On SIGTERM, SIGINT or SIGHUP, and when `/proc/<parent>`
disappears (Linux, polled once a second), it sends TERM to the server's process group and, after
`MCP_STDIO_STOP_GRACE_S` (3 s), KILL, so a server that ignores stdin EOF and SIGTERM is gone well inside the 30 s
retire grace of [MCP-2](mcp.md#mcp-2); without `/proc` only the signal path applies. The server's command line stays
positional (`"$@"`); the shell re-parses nothing. Accepted: one extra `sh` process (and a polling subshell on Linux)
per stdio child.
*Source: ADR 0270; ADR 0317.*

<a id="mcp-62"></a>**MCP-62** — A stdio command line is split into arguments first, and non-secret config values are
substituted into each argument afterwards (`stdioArgvFromRow` → `McpServerConfig.argv`): a value with spaces, quotes
or shell characters stays one argument and cannot add, remove or split arguments, an argument only the substitution
left empty is dropped, and the transport spawns `argv` without splitting again. A value in its own argument is still
read by the server as what it says (a leading `-` is an option). Only values sent as `secrets` go to the Vault and
are passed only as environment variables; `argv` substitutes whatever the stored `config` holds, unfiltered, so a
secret-declared field sent in `config`, or one turned secret without a new `config`, reaches `argv` (#3118). When the config
environment cannot be resolved (a Vault or database error) no process is started (`config_env_unavailable`); a child
already running keeps its environment.
*Source: ADR 0211; ADR 0402.*

<a id="mcp-21"></a>**MCP-21** — A key of a stdio config field is a portable variable name `[A-Za-z_][A-Za-z0-9_]*`
(either case, at most 128 characters) or a `{placeholder}` of the command line; at most 50 fields, no duplicates,
`type` `string` or `number`, booleans for `required` and `secret`, a label cut to 200 characters. Reserved names
(`MCP_STDIO_RESERVED_ENV_KEYS`: `PATH`, `HOME`, `USER`, `LOGNAME`, `SHELL`, `IFS`, `ENV`, `BASH_ENV`, `CDPATH`,
`NODE_OPTIONS`, `NODE_PATH`, `PYTHONPATH`, `PYTHONHOME`, `PYTHONSTARTUP`, `PYTHONINSPECT`, `PYTHONUSERBASE`,
`PERL5LIB`, `PERL5OPT`, `PERLLIB`, `RUBYLIB`, `RUBYOPT`, `GCONV_PATH`, `GLIBC_TUNABLES`, `OPENSSL_CONF`,
`JAVA_TOOL_OPTIONS`, `_JAVA_OPTIONS`, `JDK_JAVA_OPTIONS`) and prefixes (`MCP_STDIO_RESERVED_ENV_PREFIXES`: `LD_`,
`DYLD_`, `BASH_FUNC_`) are defined in `@idaria/orchestrator`, matched exactly on POSIX and ignoring case on Windows.
`PUT …/mcp-servers/:id/config` refuses a bad stdio schema before anything is written: `400 invalid_mcp_config_schema`
with `code` (`config_schema_invalid`, `config_schema_too_many`, `config_key_invalid`, `config_key_reserved`,
`config_key_duplicate`) and `key`. An import from the store runs the same check and refuses with
`422 invalid_mcp_config_schema` (`code`, `key`) before storing; the registry self-heal stores no refused schema and
Discover answers the same 422. A stdio field that is removed or no longer secret has its Vault secret deleted before
the schema is written; secret values are stored only for fields declared secret. Before every spawn the config env
(`McpConfigService.getConfigEnv`) refuses a stored stdio key with a value that is neither a variable name of the save
pattern nor a `{placeholder}` of the row's command line, or that is reserved, and throws naming the key; `McpManager`
then starts no process (`config_env_unavailable`, the key in the log). `stdioChildEnv` refuses a reserved key and a
key that cannot be a variable (empty, containing `=` or NUL) once more and throws naming the key; Discover and tool calls
report it. The server list names every refused stored key as `refusedEnvKeys` (`[{ key, reason: 'reserved' |
'invalid' }]`). Placeholder keys stay in the child env, as before. Accepted by the maintainers: a server
that needs a reserved variable must set it in its own launcher, and a row that already had such a key stops connecting
after the update until the field is removed (`docs/upgrading.md`); the denylist is best effort (`npm_config_*`,
`UV_*`, `PIP_*` stay allowed) and does not replace the trust in the administrator of MCP-18.
*Source: ADR 0402.*

<a id="mcp-49"></a>**MCP-49** — An administrator's explicit yes to a risk verdict is an acknowledgement in code:
tables `skill_verdict_acknowledgements` and `mcp_tool_verdict_acknowledgements` (`acknowledged_by`,
`acknowledged_at`), `plugin_verdicts.acknowledged_by|at|severity`, routes `…/verdict/acknowledgement` for skills,
MCP tools and store plugins ([PLG-120](plugin-platform-services.md#plg-120)) answering `{ acknowledgement }`, grant
fields `acknowledged` / `acknowledgementStale`, codes `mcp_server_has_unacknowledged_risks`,
`mcp_tool_unacknowledged_risk`, `store.acknowledgement_failed`, audit `mcp_server.verdict_acknowledgement`. Core
migration `0158_bot_sign_in_mode_acknowledgement.sql` renames the tables, constraints, indexes and columns; an
acknowledgement keeps its row, content hash and time. Kept: every `receipt` name (privacy evidence, not an
acknowledgement); incident acknowledge (`conductor.incident_acknowledged`), the reaction `acknowledge`, protocol
acks. Audit rows written before keep `mcp_server.verdict_ack`. Accepted: no rollback (an older kernel fails on the
verdict tables). Tests: `acknowledgementVocabularyGuard.test.ts` ("frozen: a receipt is privacy evidence and keeps
its name", "frozen: an incident is acknowledged, and an agent reacts with acknowledge"),
`botSignInModeAcknowledgementMigration.pg.test.ts` ("every acknowledgement survives and the store reads and writes
the renamed columns"), `skillVerdictAcknowledgementReadPath.test.ts`.
*Source: ADR 0473.*

<a id="mcp-63"></a>**MCP-63** — Every write of the MCP Control Center and the Agent Builder is one business step
(ADR 0482): the rows, their `admin_audit` row and the epoch bumps (`bumpMcpGrantEpoch`, `bumpSkillBindingEpoch`)
commit together, so a failed audit write answers 500 and nothing changed. Policy refresh (`refreshMcpGrantPolicy`),
registry reload, room access and connection drops run after the commit. This covers server create, patch, delete,
discover, headers, config, sign-in mode, verdict acknowledgement, agent and plugin MCP grants, skill tool bindings,
MCP sources, imports from a source or the catalog, the `plugin_only` switch, helpers, working modes, positions, skill
import and graph edges. A Vault change cannot join the transaction: it goes first and a rolled-back step undoes it (the
old secret is put back, a new one removed); after a commit whose outcome stays unknown (`CommitOutcomeUnknownError`) it
is kept, because the stored row may name it. That holds for the secrets a config or header save writes, for the secrets of
fields the save drops (the stored schema is the only record of a server's keys, so a delete refused after the commit
could not be found again) and for the token of a new MCP source and the header secrets of a new manual server, which
are stored under an id chosen before the insert (server, headers, schema and audit row are one step). A Vault that
refuses answers 500 with nothing changed. Saves of one server's secrets run one at a time through that compensation
and plan from the server row read under that lock; the step of a config or header save locks the server row first
(`lockMcpServer`) and answers 404 when the server is gone, with the touched secrets deleted, not put back; a failed save whose server another process deleted meanwhile deletes them too. Server deletion takes the same lock
and reads the server behind its row lock, so it removes the secrets of the last committed schema. So do the writers of one issuer's OAuth client, the automatic
registration on Connect included (`withClientLock`; per kernel process), so no compensation undoes a later write. A
manual OAuth client secret is staged under a Vault reference of its own and published with the client row, so a
concurrent refresh reads the committed pair; the replaced secret is deleted after the commit (a failed delete is
logged), and the staged one after a rollback only once the stored row is read and does not name it. A reader takes no
writer lock: when the secret its row names is gone it reads the row again, four times at most, and then fails with
`client_secret_unavailable` without calling the provider, so no token is marked `refresh_failed`. Server deletion reads
the users' authorizations in its step, behind the row lock, and ends them (provider revocation, Vault) after the
commit, so a failed delete disconnects nobody. Accepted by the maintainers: the secrets of a deleted server go after
the commit and a failed delete is logged; the token of a deleted source goes after the commit and a failed delete
answers 500 although the source is gone (the retry repeats only the delete); a failure while ending the authorizations
of a deleted server is logged, its token values in the Vault are read by nothing and go with a repeated `DELETE`, and
the grant may stay live at the provider; the self-heal of a reconciled config schema stays outside the step.
Tests: `agentBuilderTransaction.test.ts`, `mcpCatalogRoutes.test.ts` ("ADR 0482 · a catalog write is one step"),
`agentGraphStoreStep.pg.test.ts`, `mcpOAuth.test.ts` ("a manual client secret ahead of its row"),
`agentBuilderTransaction.test.ts` ("a save that waited for another drops the secret", "POST /mcp-servers with headers",
"a save of a server that is deleted before its step", "DELETE /mcp-servers/:id waits for a config save", "DELETE
/mcp-servers/:id and the users' authorizations", "a commit whose outcome is unknown keeps"), `mcpOAuth.test.ts` ("retired
by two saves in a row", "the compensation keeps a staged secret the stored client names"), `mcpOAuthTokenState.test.ts`
("a client whose stored secret cannot be read"), `agentGraphStoreStep.pg.test.ts` ("a delete step reads the
authorizations behind the server lock").

<a id="mcp-64"></a>**MCP-64** — A registry reload that changes anything refreshes the MCP grant policy after it loaded
its snapshot and before it builds (`AgentRuntimeRegistry.setBeforeRebuild`, wired in `kernel/src/index.ts`). The epoch
bump of MCP-63 commits before the route refreshes the policy, and the notify of that commit or the periodic reconcile
can reload in between; without the refresh that reload would hydrate from the new epoch and the old blocklist, and the
route's own reload would find nothing left to rebuild. Reloads run one at a time from load to adoption, and callers
arriving meanwhile share one queued reload, so an older snapshot never replaces a newer one. A refresh that fails or
does not settle within 15 s is logged and the reload goes on; each agent it built, or failed to build, stays pending
until a build after a successful refresh went through or the agent is no longer served, and every reload retries until
then.
Tests: `agentRuntimeRegistryHotReload.test.ts` ("a reload refreshes outside state after loading the snapshot and
before it rebuilds", "a reload that waits before rebuilding does not replace the snapshot of a later reload", "an agent
built after a failed refresh is rebuilt once a refresh succeeds", "a repair build that throws is repeated by the next
reload", "an agent whose first build threw while the refresh failed is built once a refresh succeeds").

<a id="mcp-65"></a>**MCP-65** — A step that deletes an MCP tool grant locks the grant's server row first
(`AgentGraphStore.deleteToolGrant` with a transaction), the order `applyMcpToolAllowlist` and a status change take.
The step then bumps the epoch on every grant of that server; two revokes on one server that each deleted their own
grant first would deadlock there. Discover takes the same lock before its first verdict write
(`AgentGraphStore.lockMcpServer`), the order server deletion takes; a config or header save and the deletion itself
take that lock as the first statement of their step. Tests: `agentGraphStoreStep.pg.test.ts` ("two
steps that each revoke a grant of one server and bump its epoch both commit", "two discoveries of one server that
list its tools in opposite orders both commit"), `agentGrantsStore.test.ts`, `mcpGrantsHydration.test.ts`.
