# idaria architecture overview

The one-page map of idaria: what runs, where the code lives, how a turn flows, and where the binding rules are. The
rules themselves are in the area specs ([`areas/`](areas/README.md)) and the decisions behind them in
[`adr/`](adr/README.md); this page names no rule of its own.

idaria is a self-hostable agentic operating system. Agents are virtual employees ([ADR-0012](adr/0012-agents-are-virtual-employees.md)),
built from plugin packages pinned by SHA-256 and run in one kernel process. A per-run trace, where recorded, shows what they did. On the
Postgres backend, a turn in which the Privacy Shield acted also appends a hash-chained receipt. That write is
best-effort: a failed one is logged and not retried ([PRV-11](areas/privacy-receipts.md#prv-11)).

## Component map

| Component | What it does | Rules |
|---|---|---|
| **Kernel** | The Node process that boots everything, loads plugins and serves the HTTP API (`:8080` in Compose, `PORT` in dev, default 3979). | [deployment](areas/deployment.md) |
| **Management layer** | Picks the one agent that answers a turn (addressing, bots, availability), stamps the speaker and guards its identity. No model routes. | [agent-model](areas/agent-model.md) |
| **Agent runtime** | Runs an agent's turn: prompt, tool loop, helpers, consultation, stream events. | [turn-pipeline](areas/turn-pipeline.md) |
| **Plugin runtime** | Loads plugins behind one contract, [`@idaria/plugin-api`](../kernel/packages/plugin-api). Plugins ship as ZIPs pinned by SHA-256; there is no publisher signature. A ZIP can bundle its dependencies, and whatever it does not bundle resolves from the idaria image. Plugins run in the kernel process. | [plugin-platform](areas/plugin-platform.md) |
| **Model gateway** | Every model call runs in an execution context and through a provider adapter; providers are plugins. | [models](areas/models.md) |
| **Privacy Shield** | A plugin that masks personal data in what reaches a model and restores it in the answer; records receipts. Names are masked only with the name detector wired. The user's typed message, inlined document text and replayed user messages are masked only with `mask_user_prompt` on (default off); `read_attachment` text, embeddings, images and a plugin's `ctx.llm` call outside a turn go out as they are ([PRV-7](areas/privacy-shield.md#prv-7), [`trust-and-privacy.md`](trust-and-privacy.md)). | [privacy](areas/privacy.md) |
| **Fact check** | Opt-in (`fact_check_enabled`, default off; then `shadow` until set to `enforce`); it runs only with a key for its provider (not `claude-cli`) and the knowledge graph ([TRN-5](areas/turn-pipeline.md#trn-5)). Checks answers its trigger patterns match (amounts, dates, percentages, hours, aggregates) against the turn's evidence. `enforce` releases an answer no trigger matches unless a check that needs no trigger (failure replay, tool postconditions, missing citations) blocks it, and a turn ending in an input card or a turn-incomplete notice unchecked. The subscription-CLI runtime and routines are not checked. | [turn-pipeline](areas/turn-pipeline.md) |
| **Memory and knowledge graph** | Per-agent and per-context memory trees, the knowledge graph (pgvector on Postgres, in-memory for tests), datasets, object storage. | [memory](areas/memory.md) |
| **Conductor** | Deterministic workflow engine: the engine, not the model, picks every next step; human steps, webhooks, discussions. | [conductor](areas/conductor.md) |
| **Channels** | Where chats enter: web chat in-tree, Teams, Telegram, Slack, Discord and others as channel plugins; agents own their bots. | [channels](areas/channels.md) |
| **MCP** | Client for remote and stdio MCP servers, and a public MCP endpoint. | [mcp](areas/mcp.md) |
| **Auth and vault** | Sessions, API keys, the encrypted vault (`VAULT_KEY`) and credential keychain (`CREDENTIAL_KEYCHAIN_KEY`), the credential broker, audit. | [auth](areas/auth.md) |
| **Builder** | Plugin Builder, sandbox containers, published apps, plugin UI. | [builder](areas/builder.md) |
| **Admin UI** | Next.js app in its own repository, [`byte5ai/idaria-admin`](https://github.com/byte5ai/idaria-admin); this repo pins its commit in `admin-ui.json` (`:3333` in Compose). | [web-ui](areas/web-ui.md) |
| **Updater** | Sidecar that applies a released image when an administrator clicks Update, with health gate and rollback. | [deployment](areas/deployment.md) |

## Where the code lives

```
kernel/                  the kernel (npm workspace idaria-kernel)
  src/index.ts           boot and wiring
  src/config.ts          zod schema of every env var (defaults in kernel/.env.example)
  src/routes/            HTTP routes (/api/v1/…, /api/v1/admin/…)
  src/platform/          the PluginContext and kernel capabilities given to plugins
  src/plugins/           install, activation, tool runtime, Builder, routines
  src/channels/          channel dispatch and the send contract
  src/conductor/         workflow engine glue, routes, own migration series
  src/auth/ secrets/ credentials/ privacy/ receipts/ mcp/ triggers/ …
  packages/              bundled packages: plugin-api, channel-sdk, agent runtime
                         (harness-agent-runtime), fact check, Privacy Shield,
                         memory and graph stores, LLM provider adapters, …
  migrations/            core SQL migration series (others live in their package)
  test/                  node --test suites; *.pg.test.ts need Postgres
  sidecars/              updater, pii-detector, skillspector
docs/areas/              binding rules per area
docs/adr/                decisions in force; REDIRECTS.md for removed numbers
admin-ui.json            pinned idaria-admin commit
```

## How a turn flows

```
channel ─▶ dispatcher ─▶ management layer ─▶ agent runtime ─▶ tools / helpers / MCP
            (attests)     (one agent,          (model gateway,    (plugins, grants,
                           speaker, guard)      Privacy Shield)     envelope)
   ▲                                                  │
   └──── answer (+ fact check verdict, receipt) ◀─────┘
```

1. A channel plugin hands the message to the kernel's dispatcher, which attests the room and the person.
2. The management layer resolves the one agent that answers: an explicit address, the agent's own bot, or the
   availability and default tables. A refusal is a system notice, never another agent.
3. The agent runtime builds the prompt (identity, working mode, memory recall) and runs the tool loop. Every model
   call goes through the gateway in the turn's execution context; the Privacy Shield applies the instance's privacy
   settings.
4. Tools run only inside the agent's envelope and grants; helpers and consultations run as their own turns.
5. The answer streams back (`done` is authoritative). The fact check, when on, judges it before release under
   `enforce`. The transcript is the primary record (a failed write is logged and the turn still answers); the knowledge-graph trace is best-effort telemetry, and a
   missing trace means "not recorded", never "no such turn".
   A person can stop a web chat turn on the server: no model or tool call follows, and the turn keeps its partial
   answer, marked as stopped ([TRN-77](areas/turn-pipeline-origin.md#trn-77), [CHN-46](areas/channels-turns.md#chn-46)).

## Commands

From `kernel/`:

```bash
npm install
npm run dev                    # kernel with live reload
npm run lint && npm run typecheck
npm run test:file -- <files>   # targeted tests; CI runs the full suite
npm run test:pg                # Postgres suites; GRAPH_PG_TEST_URL, MEMORY_PG_TEST_URL, `WS3_PG_URL`, every suite-specific `*_PG_TEST_URL` and `DATABASE_URL` (many suites fall back to it) must be unset or name disposable pgvector databases (a suite takes the first one set in its list, e.g. `WS3_PG_URL` before `MEMORY_PG_TEST_URL`, the shared URLs before `WS5_PG_TEST_URL`): the suites truncate and drop tables
npm run build                  # workspace packages, then the kernel
```

The full stack from source, and the end-to-end dev environment, are in `/AGENTS.md` and
[`local-dev.md`](local-dev.md). Never export the test DSNs globally: `npm test` would then run the Postgres suites in
parallel.

## Where to read next

- The area spec of the task and the ADRs it lists ([`areas/README.md`](areas/README.md)). This is binding.
- [`terminology.md`](terminology.md) before naming anything.
- `git log` and the GitHub Releases for recent changes; [`upgrading.md`](upgrading.md) for what the next release asks of operators.
