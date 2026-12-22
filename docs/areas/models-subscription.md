# Models — rules (subscription CLI: login, spawn, loopback boundary, CLI turns)

<!-- Part 3 of the models spec; see models.md for the list of parts. -->

**Code:** `kernel/src/platform/{cliAuthService,cliInstallService,cliBackendDetector,cliBinary,providerAssignment}.ts`,
`kernel/src/routes/{adminCliBackends,adminLastTurn}.ts`, `kernel/src/plugins/routines/turnOwnerGuard.ts`,
`…/harness-agent-runtime/src/{cliChatAgent,cliSpawnGate,loopbackMcpServer,cliHelper,cliHelperObserverBridge,cliMemoryTool,cliTurnRecord}.ts`,
`…/harness-agent-runtime/src/{lastTurnOutcome,agentTurnExecution}.ts`
**Decisions:** [ADR-0017](../adr/0017-model-gateway-and-execution-contexts.md) model gateway and execution contexts,
[ADR-0083](../adr/0083-neutral-llm-contract-and-wire-format-adapters.md) one neutral LLM contract

## Login and hand-off

<a id="mod-40"></a>**MOD-40** — `/api/v1/admin/cli-backends` (auth required): `GET /` (detected CLIs; `?refresh=1` busts the
cache), `POST /recheck`, `POST /:id/install` (optional `version`, strict semver only; `409 install_in_progress` while one
runs; 5 min timeout), `GET /:id/install/status`, `POST /:id/login/start` → `{ sessionId, verificationUrl, codeEntry,
status }`, `GET /:id/login/status` (`idle`, or the session's `pending | authorized | expired | error`, with `account`, `error`), `POST /:id/login/code`,
`POST /:id/login/cancel`, `POST /:id/logout`. Only the paste prompt sets `codeEntry: true` (waited for up to 2.5 s,
`CODE_PROMPT_PROBE_MS`); browser lines carry no signal. A wrong code answers `invalid` and leaves the session `pending`.
Exit 0 while pending is `authorized` only after detection confirms `loggedIn: yes`, else `error`; a non-zero exit is
`error` with the output tail; terminal sessions stay readable until reaped. A successful install clears the detector
snapshot and the spawn gate's version cache.
*Source: ADR 0086.*

<a id="mod-41"></a>**MOD-41** — The pending → authorized transition (`markAuthorized`) fires the login hook once per
session; the kernel hooks `autoAssignSubscriptionCli`. It switches an installed LLM plugin to `claude-cli` (the provider's
balanced class default) only when `llm_provider` is unset or `anthropic` and that provider has no credential; skip reasons
`not_installed`, `requires_tools`, `subscription_cli_unsupported`, `already_cli`, `explicit_provider:<id>`,
`provider_has_credential:<status>`, `no_cli_model`. A plugin with `primaryApplied: true` counts as assigned. After boot and
on `POST /recheck` the same hand-off runs (`handOffExistingCliLogin`, single-flight) with `onlyUnassigned`, and only when
no provider key exists (vault or `ANTHROPIC_API_KEY`/`OPENAI_API_KEY`) and the CLI login verifies.
*Source: ADR 0086.*

## Spawning the CLI

<a id="mod-42"></a>**MOD-42** — Every spawn site (chat turn, completion provider, `ask_<slug>` helpers, Builder, preview
chat) resolves the binary per spawn: `<CLI_TOOLS_DIR>/bin/claude` (default `<PLATFORM_DATA_DIR>/cli-tools`, else
`./data/cli-tools`) when executable (`X_OK`), made absolute, else `claude` from `PATH`. The kernel publishes the rule as
`cliBinaryResolver@1`, which the agent runtime declares under `optional_requires` and reads with `getOptional`; without
it every site uses `PATH`. Accepted: whoever writes the install dir (the install route, the data volume) chooses the
binary the gate wraps; the install route takes any semver, so an install below 2.1.248 drops `--restricted`; a plugin
declaring the service may `replace` it.
*Source: #1085 (no ADR).*
Tested by: `test/cliBinaryResolverGrant.test.ts` › every CLI helper spawn site hands the resolved binary in · forwards the resolved rule into the CLI agent, per turn · declares it as optional, so a host without the resolver still boots

<a id="mod-43"></a>**MOD-43** — `--restricted` is passed only when `claude --version` (cached 5 min per binary, a failed
probe too) is ≥ `RESTRICTED_FLAG_MIN_CLI_VERSION` 2.1.248; an unknown version omits it and keeps the other layers. Every
gated spawn (turns, completions, helpers) sets `CLAUDE_CODE_RESTRICTED=1` and `ENABLE_TOOL_SEARCH=false`. `--system-prompt` replaces the CLI's prompt, never
appends. The mcp-config is written `0600`; the completion shape's declares no servers and pre-approves nothing; the chat
shape pre-approves `mcp__idaria__*`. A non-zero exit whose stderr names an unknown option of ours is
`CliIncompatibleError` (`cli_incompatible`) with the update instruction.
*Source: ADR 0086.*
Tested by: `test/cliBridge/cliSpawnGate.test.ts` › draws the line at 2.1.248, numerically, not lexically · leaves the flag out when the version is unknown · sets the environment twin on every spawn · carries the gate and replaces the system prompt

<a id="mod-44"></a>**MOD-44** — The child environment is `CLI_ENV_ALLOWLIST_KEYS` (`PATH`, `HOME`, `CLAUDE_CONFIG_DIR`,
`TMPDIR`, `LANG`/`LC_*`, `TZ`, proxy and CA variables, `USER`, `LOGNAME`; plus Windows essentials on `win32`), then
`CLI_ENV_SCRUB_KEYS` deleted as a second layer; the two lists never overlap. Detection, login and logout spawn with
`scrubbedEnv` instead: the host environment minus `CLI_ENV_SCRUB_KEYS`, no allowlist, gate variables not set (host values pass through); for Claude, `HOME` and `CLAUDE_CONFIG_DIR` point at
the CLI profile ([MOD-18](models-gateway.md#mod-18)); if the boot could not prepare it, detection keeps the host values. `CLI_BUILTIN_TOOL_DENYLIST` is a superset of
the installed binary's built-ins, aliases and SDK names; the drift guard mines the binary and fails on any name not
denied, on an unresolved name, on missing anchors (`Bash`, `Read`, `Write`, `Edit`, `Glob`, `Grep`, `WebFetch`,
`WebSearch`) and on an installed but unreadable binary; it skips only when no CLI is installed.
*Source: ADR 0086.*
Tested by: `test/cliBridge/cliSpawnGate.test.ts` › keeps only what the CLI needs, including the credential dir · drops code injection, credentials and billing switches · keeps the allowlist and the deny list disjoint · names every built-in tool and alias the installed binary declares

## The loopback boundary

<a id="mod-45"></a>**MOD-45** — The per-turn loopback MCP server binds `127.0.0.1` on an ephemeral port behind a bearer
token from the `0600` mcp-config. `tools/call` refuses a name it did not advertise (`McpError` `MethodNotFound`) before
dispatch. `tool_use` events not named `mcp__idaria__*` carry `foreign: true`; an init listing a foreign tool refuses the
turn. Teardown kills the child (SIGTERM, then SIGKILL) before `stop()`, which drops live connections and bounds `close()`
at 2 s. Accepted: any local process that reads the mcp-config can call the turn's tools.
*Source: ADR 0086.*
Tested by: `test/cliBridge/loopbackMcpServer.test.ts` › refuses a tool it never advertised · stops in bounded time with a live keep-alive connection open

<a id="mod-46"></a>**MOD-46** — A loopback tool call runs in the async context captured at `chat()`/`chatStream()` entry
(`AsyncLocalStorage.snapshot()`), so `routineTurnContext` reaches `manage_routine`. The kernel publishes
`routineTurnOwnerGuard@1` (agent runtime: `optional_requires`, `getOptional`; CLI path only) and the guard runs right
before dispatch: no restored context → pass; context but no turn `userId` → refuse; ids differ (trimmed, blank =
absent) → refuse; equal → pass. The refusal (`TurnOwnerMismatchError`) names no principal and carries a correlation ref
also logged. A host without the service behaves as before. Accepted: only Teams leaks a principal forward
(`enterWith`); discussion tools read the same context and are not covered by the guard.
*Source: #1016 (no ADR).*
Tested by: `test/routineTurnOwnerGuard.test.ts` › refuses when the restored context belongs to a different user · refuses when a context exists but the turn cannot vouch for an owner · passes when there is no context at all, leaving the tool to refuse · keeps both principals out of the message the caller sees
Tested by: `test/routineTurnOwnerGuardGrant.test.ts` › declares it as optional, so a host without the service still boots
Tested by: `test/cliBridge/loopbackMcpServer.test.ts` › prefers the caller-captured async context over its own construction scope · refuses a dispatch when the restored context is not this turn
Tested by: `test/cliBridge/turnOwnerGuardComposition.test.ts` › refuses a dispatch whose restored context belongs to an earlier turn

## CLI turns

<a id="mod-47"></a>**MOD-47** — A terminal `is_error` result fails the turn whatever the exit code, checked before the
exit code; the parser emits no `done` until the exit checks pass, so `chatStream()` ends with exactly one `error`,
unless a bridge tool committed (returned without error, or still running after the bounded wait): then it ends with a
`done` carrying `degraded: true` and `committedTools`, and the turn is recorded as degraded (run trace `error`) when
`recordDegradedTurn` is wired and the turn has a session and session logger; a failing record is logged and the notice still goes out.
`describeCliTerminalError` names a login problem ("not logged in, or its login expired", sign in on the Subscriptions
tab), a usage limit, else `Claude subscription CLI failed: …`; `error_max_turns` is `TurnLimitError`. The spawn timeout
message `CLI timed out after <n>ms` is a contract read by the last-turn status.
*Source: #1325 (no ADR).*

<a id="mod-48"></a>**MOD-48** — `GET /api/v1/admin/last-turn` (auth required) → `{ lastTurn: { status: ok | failed, at,
errorCode?, errorMessage?, cliVersion?, minCliVersion? } | null }`, in memory per process (`null` = no turn since
start, shown as unknown). Written by the outermost layer of every agent's chat agent for each turn a person started in
a channel (web chat, Telegram, Teams, other messengers; `chat()` and `chatStream()`) that runs inside no other turn.
Not written for a turn inside another turn (consultation, helper, step) nor for one a routine, trigger, workflow,
discussion or the conductor builder started (its stated origin, ADR 0376; data actions run no turn). Both chat routes
also write it, which covers a failure outside the turn. A thrown failure, a stream `error` event and a
degraded answer or `done` are `failed`; a stream its consumer closes before a terminal event writes nothing. Codes:
`cli_incompatible` (with installed and required version), `cli_timeout`, `agent_runtime_failure`; a `ChatTurnError` is
classified by its `cause`; the message is the first line, capped at 300 characters.
*Source: ADR 0086.*

<a id="mod-49"></a>**MOD-49** — The agent runtime's setup field `cli_turn_seconds` sets the CLI child's timeout, spawn to its streams' `close` (recall and record lie outside), for the
default agent and every registry-built agent; empty or 0 means unset. `IDARIA_CLI_SPAWN_TIMEOUT_MS` is read with
`parseInt` (leading digits: `1e6` is 1 ms) and counts only when positive; precedence explicit dependency, then env, then
600 s.
*Source: ADR 0086.*

<a id="mod-50"></a>**MOD-50** — A CLI chat turn replays the newest completed turns of its session into stdin, as many as
the context retriever's `tailSize` (`context_tail_size`, default 10), cut to 600 characters per question and 1,200 per
answer, role markers neutralised. Only a chat turn (with `sessionScope`), never a CLI helper, gets recall
(`recallCliContext` = `retrievePriorContext`, same audience floor and context-memory isolation), as a `System Hint:` block
on stdin, never argv; deadline 15 s (`recallTimeoutMs`), after which, or on error, the turn runs without it. A
successful turn is recorded before `done` (`recordCliTurn`: transcript, chat mirror, graph turn and run trace with the
`mcp__idaria__` prefix stripped, fact extraction, excerpt, auto-promotion, `onAfterTurn` with the CLI turn id;
`onBeforeTurn` does not run); a failed turn is recorded only when degraded (MOD-47); a failing recall or record is logged and never fails the
turn. Turn timers stop when the CLI exits.
*Source: ADR 0086.*

<a id="mod-51"></a>**MOD-51** — The CLI `memory` tool is a per-turn handler bound like in-process (`bindTurnMemoryForTurn`,
the memory plugin's readiness gate, the agent-private stack when `MemoryBinder.forOrigin` throws), advertised as
`CLI_MEMORY_TOOL_SPEC` with the memory rules in the system prompt; `memory` goes to that handler, everything else to the
shared dispatch. No handler (binding failed, plugin not ready, past the 15 s deadline) means no tool, and a `memory` call
is refused, never passed to the shared dispatch.
*Source: ADR 0086.*
Tested by: `test/cliBridge/cliMemoryTool.test.ts` › refuses memory on an unbound turn instead of reaching the shared dispatch · offers no memory tool when the binding hangs past its deadline

<a id="mod-52"></a>**MOD-52** — Accepted by the maintainers: without a Privacy Shield, a CLI turn's live message, tool
results, replayed history (including real values restored by an earlier shielded API-key turn), recall from other chats
and the `memory` tool's reads reach the vendor unmasked, and the record feeds the capture scorer, the embedding provider
and fact extraction with real text. Masking under a shield is [PRV-35](privacy-runtime.md#prv-35).
*Source: ADR 0086.*

## CLI helpers and the Builder

<a id="mod-53"></a>**MOD-53** — `createCliHelper().ask(question, observer?, options?)` keeps the `Askable` contract.
`CliObserverBridge` maps `mcp__idaria__` tool events (prefix stripped; `isError` from the flag or an `Error:` prefix) and
text deltas (`ceil(chars/4)` tokens, phases `thinking → streaming → tool_running`, `idle` on every exit, each completed
non-degraded spawn's usage on its last iteration, so a re-prompt can report twice; a degraded spawn reports none) to the observer. A foreign tool call never reaches the observer: it goes to
`recordForeignToolCall` (`builder`, `builder-preview`) or is logged as `[security] FOREIGN` at error level. A missed
`expectedTurnToolUse` gets exactly one re-prompt (question, first answer, the tool to call, the tools already run with
the instruction not to repeat state-changing ones, which nothing enforces; `maxEscalations: 0` disables; a degraded first pass returns its notice); an abort seen before either spawn throws `AbortError`; a throwing
re-prompt fails `ask()` naming the expected tool and the tools already run; a degraded re-prompt returns its degraded
notice as text; an empty second answer returns the first.
*Source: #1072 (no ADR).*

<a id="mod-54"></a>**MOD-54** — The Builder's model resolution (`resolveBuilderProvider`): an Anthropic model uses the API
with a key (vault `provider:anthropic/api_key` or `ANTHROPIC_API_KEY`), else the CLI when it is logged in (`cliModel`
alias `opus`/`haiku`/`sonnet`), else `BuilderLlmAccessError`; a `claude-cli` model needs the login or gets the same
error. `GET /api/v1/builder/models` marks `claude-cli` `usable` by the same login check. On the CLI
path the Builder and preview chat run through `createCliHelper`.
*Source: ADR 0086.*
