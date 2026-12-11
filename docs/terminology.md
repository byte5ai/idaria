# idaria terminology

**Binding for the whole idaria project:** code comments and identifiers of new code, docs,
specs, UI texts, help, API descriptions, issues, pull requests, plugin manifests and
marketing in `byte5ai/idaria` and every `idaria-*` sister repo use these terms with these
meanings. Where an older text uses a term differently, the older text is wrong and gets
corrected. The German column is the term shown to German-speaking users, the English
column the term of the English UI and the English docs.

Source: `specs/2042-agents-as-virtual-employees/spec.md` and
`specs/2043-native-facilitators/spec.md`. A change to a definition here changes those specs
in the same pull request, and the other way round.

## Naming rules

Decided with the glossary of 2026-12-08
([ADR-0464](adr/0464-the-glossary-keeps-industry-english-and-one-word-per-thing.md)):

1. **English stays where the word is usual in the industry** (Tool, Trigger, Secret, Vault,
   Turn, Tenant, Provider, Kernel, Chat), in the German column too. Doublets and mixed
   forms go: one word per thing.
2. **One word has one meaning.** Where a word meant several things, each meaning has its
   own word now (see "Split words").
3. **The names hold for UI, help, docs, specs and this glossary, and later for the code,
   down to stored data.** The order is glossary, then UI texts, then code. The column
   "Code name today" says where the code stands:
   - **changes** — decided: the code name follows in a pull request of its own, with an
     ADR where a contract is touched (plugin-api, channel-sdk, manifest kinds, HTTP fields,
     migrations). The arrow points from today's name to the future one.
   - **open** — the product word differs from the code name, but whether the code follows
     is not decided. The name behind the arrow is only a candidate.
   - a plain code name — the code has followed: this is the name in code, schema and API,
     with the ADR that changed it. The former name is refused, not aliased.
   - no mark — the code name stays.

Until a code name has changed, new code uses the code name that exists, and prose
(comments, docs, UI texts, manifest labels) uses the product word.

## The building blocks, for everyone

| Term | German | In one sentence | Examples |
|---|---|---|---|
| **Agent** | Agent | A virtual colleague with a name, a job and a personality. | "Mira, sales" |
| **Blueprint** | Blueprint | The fixed basic form of an agent, set when it is created and never switched. | standard agent, moderator |
| **Capability** | Fähigkeit | What an agent is given: access to a system, a tool, or know-how (skill). | Odoo access, Jira, web search, skill "write offers" |
| **Channel** | Kanal | Where people reach agents. | Microsoft Teams, Slack, Telegram, web chat |
| **Model** | Modell | The AI an agent thinks with. | Claude, GPT, Mistral, Ollama |
| **System function** | Systemfunktion | Infrastructure of idaria itself that serves all agents and administrators. | Conductor, memory, fact check, idaria Proof |
| **Builder** | Builder | Admin tools for setting things up. | Agent Builder, Plugin Builder |
| **Plugin** | Plugin | Only the delivery form: an installable package from the store. | `idaria-integration-odoo`, `idaria-channel-teams`, `idaria-llm-mistral` |

In one breath: agents are virtual colleagues; they are given capabilities, people reach
them through channels, a model makes them think; system functions are the infrastructure
behind them; plugins are only the boxes all of this is delivered in. Below the agents runs
the deterministic **management layer**: it routes, enforces permissions and discretion,
schedules and audits, but never answers and never uses a model to pick who answers. There
is no orchestrator agent.

## People

| Term | German | Definition | Not to be confused with | Code name today |
|---|---|---|---|---|
| **Administrator** | Administrator | The person who runs an idaria instance and sets it up: agents, plugins, permissions and defaults. "Admin" stays only in the product name "idaria Admin". | Not byte5 (byte5 maintains the software, the administrator runs the instance). Formerly "operator" (English), "Admin", "Operator", "Betreiber" (German). | `admin` (ADR 0476; formerly `operator`). Frozen: the path `/api/v1/operator/mcp-oauth/callback`, the evidence keys `operatorClearedFields` and `operator_setting`, the shared MCP token key `operator` |
| **User** | Nutzer | A human who works with agents through a channel. | Not an agent. Not an account. Formerly also "Benutzer". | `user` |
| **Account** | Konto | A person's access to the administration. A user in Microsoft Teams does not necessarily have an account. | Not the user; not a bot (an agent's account in a channel). | `account`, `user` |
| **Group** | Gruppe | A named set of people the administrator keeps (key and label, its people the **members**, "Mitglieder"), selectable wherever people are chosen: agent availability, a human step and its approval in a workflow, and the access scopes a plugin declares (ADR-0130, ADR 0424). Members are resolved when asked; a partial answer confers no membership. Also the skill level that was called "team". | Not an agent's job ("Mira, sales") and not its blueprint, not an account role (every account is an administrator today, ADR-0113), not a database, Entra app or model role. Not a team (agents around a lead) and not an area (a label on one agent). Not an Entra group (read by later ADRs). | `group`, its people `member`; principal `group:<key>` (ADR 0463; formerly `role`, `holder`, `role:<key>`) |
| **Role** | Rolle | Only the Entra app role. | Not a group of people (see Group), not an agent's job, not the default agent ("the job as default agent", not "the role of"). | |
| **Workforce** | Belegschaft | All agents of an instance, shown as an org chart. | | `workforce` |
| **Initiator** | Initiator | The person who starts a moderation in a group. | Not the moderator's owner; the group owns the process. | |
| **Participant**, **stakeholder** | Teilnehmer, Stakeholder | In a moderation: the people who take part; confirmed recipients outside the process who receive the final protocol and next steps and, where agreed, invitations to follow-up meetings, with no participant or read rights in the running moderation. A participant has a scope: **home participant** (the moderation's home chat, sees the whole moderation) or **session participant** (only a linked session; sees that session's agenda, posts and summary). | A session participant is not a home participant. | |

## Agents

| Term | German | Definition | Not to be confused with | Code name today |
|---|---|---|---|---|
| **Agent** | Agent (pl. Agenten) | A virtual colleague: one configured entity with its own identity, personality, capabilities, permissions, memory, model policy and bots. The only thing that speaks to people in chats (besides `system` notices). Created by an administrator. | Not a plugin, not a tool, not a bot (a bot is how one agent appears in one channel), not an "assistant" in the sense of one entity serving everyone. | `agent` |
| **Blueprint** | Blueprint | The fixed basic form of an agent (today: standard or moderator), set when the agent is created; an agent never switches it. `standard` is the built-in blueprint; further blueprints come from blueprint plugins (today `moderator`). The blueprint defines what an agent of that class inherits, adds and deliberately omits ([ADR-0457](adr/0457-blueprint-replaces-archetype-as-the-product-term.md)). | Not an agent template (a preset of one agent), not a working mode, not an agent's job ("Mira, sales"). Never "agent type". Not the Agent Builder's "Bauplan" (the growing description of the agent being built, UI key `blueprint`; see "Open points"). Formerly "archetype" / "Archetyp". | `blueprint` (ADR 0466; formerly `archetype`) |
| **Standard agent** | Standard-Agent | An agent of the built-in blueprint `standard`, idaria's normal agent: works for people and teams and may pursue their interests. | Not the default agent. | |
| **Moderator** | Moderator | An agent of the blueprint `moderator`: it leads a group of people impartially through a shared process. Serves no particular person, holds no business capabilities and no general memory ([ADR-0456](adr/0456-moderator-replaces-facilitator-in-product-texts.md)). | Not a moderation mode of a standard agent, not a capability. Formerly "facilitator". | `moderator` (ADR 0467; formerly `facilitator`). Frozen: the plugin id `@idaria/agent-facilitator` |
| **Default agent** | Standard-Ansprechpartner | The agent that answers a message nobody explicitly addressed, configured per human user and channel, per user, per channel or for the instance; any entry can be `off`. | Not a special super-agent, not the standard blueprint. Formerly "fallback agent" / "Standard Orchestrator". | |
| **Area** | Bereich | A part of the organisation (Sales, Service …) the administrator files an agent under, so the workforce reads as an org chart. Optional free text per agent; ordering only, no effect at run time (ADR-0377). | Not a team (see Team), not a supervisor, grants no rights. Not a group (people), not the blueprint. Agents in an area stay peers. | `area` |
| **Team** | Team | The agents an administrator groups around one of them, the **lead** ("Leitung"): a named relation lead → **member** ("Mitglied"). Only that. An agent may have several leads (the relation is acyclic). Its effects are the org chart, the co-invitation (when a person adds the lead's own bot to a chat, the direct members are brought along where the platform allows it) and the team consultation: the lead may ask its direct members when a person who may use the lead asks, and the member answers with its own rights (ADR-0384, ADR-0386, ADR-0387). | Not a reporting line and not delegation: the lead cannot instruct a member, speak for it or use its systems. Not availability for addressing a member directly. Not an area (a label on one agent). Not Microsoft Teams, the channel ("Microsoft Teams"), and not a team inside it ("Teams-Team"). Not a skill level (that is a group). | `agentTeams` |
| **Bot** | Bot | How an agent appears in a channel: its account there, with name and picture. | Not the agent itself (one agent may have several bots). Formerly "channel identity" / "Kanalidentität", and "bot" was not a user word. | `bot` (ADR 0470; formerly `channel identity` for the agent side). A person's account on a channel stays a `channel identity` |

## Inside an agent

| Term | German | Definition | Not to be confused with | Code name today |
|---|---|---|---|---|
| **Identity** | Identität | Display name, avatar, descriptions and instructions of an agent. | | |
| **Personality** | Persönlichkeit | The configurable way an agent speaks: tone, verbosity, axes; within the bounds of its blueprint. | Not a working mode. Formerly "persona". | `personality` (ADR 0461; formerly `persona`) |
| **Instructions** | Anweisungen | The administrator's standing guidance for an agent. | | |
| **Working mode** | Arbeitsmodus | A skill an agent selects per turn to shape how it works on a request. Never changes the agent's name, personality or boundaries. | Formerly "persona skill"; it no longer replaces the identity. | `working_mode` (ADR 0460; formerly `persona_skill`) |
| **Helper** | Helfer | A run inside one agent's envelope that does part of its work: configured helper, fast lane, model router, mode selection, presentation helper. Has no name towards people; its work is the agent's own. | Not an agent, not a consultation. Formerly "sub-agent" and "internal helper". | `helper` (ADR 0462; formerly `sub-agent`, `internal helper`) |
| **Fast lane** | Schnellspur | The agent's helper that answers simple data questions without the full model loop, rendering data without a model seeing it. | Formerly "fast path" as a separate answer path. | `fastLane` / `fast_lane` (ADR 0475; formerly `fastPath` / `fast_path`). Frozen: the plugin id `@idaria/fast-path` |
| **Envelope** | Rahmen | Everything an agent may use in a turn: its identity, instructions, personality, boundaries, model policy, skills, grants and memory scope, capped by the audience's rights. "No more, no less." | | |
| **Availability** | Verfügbarkeit | Which users (named people, groups or everyone in the tenant) may use an agent, and in which channels (all or selected). Set by the administrator in the Agent Builder, checked by the management layer before every turn. | Not grants (what the agent can do), not reach (which systems), not discretion (what it may tell whom), not the default agent (routing preference), not a bot (how it appears). | |
| **Reach** | Reichweite | Every connected system an agent can read or write through its grants. Shown on its page. | | |
| **Model policy** | Modellrichtlinie | Which models an agent may use, including cheaper ones for helpers. | | |

## Working together

| Term | German | Definition | Not to be confused with | Code name today |
|---|---|---|---|---|
| **Consultation** | Konsultation | One agent asking another agent, as a colleague, for a contribution. Off by default, configured per agent and per pair; possible only where the asked agent has a bot of its own in the chat; never gives the asking agent more access than it has itself. Inside a team the assignment permits it and the member uses its own rights (ADR-0387). The German word was "Rückfrage" until [ADR-0455](adr/0455-konsultation-is-agent-to-agent-rueckfrage-is-agent-to-person.md). | Not delegation to a hidden helper; idaria has no delegation between agents. Not a clarifying question. | `consultation` |
| **Clarifying question** | Rückfrage | An agent asking the person before it goes on. | Not a consultation (agent asks agent). | `clarifyingQuestion` (ADR 0471; formerly `userChoice`). The model-facing tool stays `ask_user_choice` |
| **Contribution** | Beitrag | What a consulted agent answers: unchanged, as that agent's own message under its own identity (ADR 0379). In a moderation: what a participant contributes (idea, position, vote, commitment …). | | |
| **Speaker** | Absender | Who a message is from: an agent, or `system`. Stamped by the management layer, never by a model. | | |
| **System notice** | Systemhinweis | A message of the management layer (for example "this agent is not available"), never attributed to an agent. | | |
| **Agent discussion** | Agentendiskussion | A visible exchange between agents in a chat, run by the Conductor, authorised like a consultation. | Not a discussion step of a moderation. | |

## Platform

| Term | German | Definition | Not to be confused with | Code name today |
|---|---|---|---|---|
| **idaria** | idaria | The team-first agentic OS. | | |
| **Instance** | Instanz | One installation of idaria, run by an administrator. | Formerly also "Deployment". | `instance` |
| **Tenant** | Tenant | The Microsoft Entra tenant people and teams are read from. | Formerly also "Mandant". | `tenant` |
| **Kernel** | Kernel | The core software of idaria (`byte5ai/idaria`), including the management layer and the agent runtime. | Formerly "Kern", "Middleware" ("Middleware-Log" is the "Kernel-Log"). | `kernel`; folder `kernel/` (ADR 0479). Frozen deployment names keep the former word: Compose service `middleware`, volume `middleware-data`, image `idaria-middleware`, `MIDDLEWARE_URL`, the CI check names |
| **idaria Admin** | idaria Admin | The web interface in which the administrator runs an instance (`byte5ai/idaria-admin`). In prose always under this name, without an article: "in idaria Admin", "idaria Admin shows …". | Not the administrator (the person), not the kernel. Formerly "operator UI", "admin UI", "Operator-UI", "Admin-UI". | routes under `/api/v1/admin` (ADR 0476); `admin-ui.json` stays |
| **Management layer** | Verwaltungsebene | The deterministic part of the kernel below the agents: routing, identity, permissions, discretion, Privacy Shield, memory scoping, scheduling, audit, Conductor. Never answers, never uses a model to choose who answers. | Not an agent. Formerly "orchestrator" in the product sense. | |
| **Agent runtime** | Agentenlaufzeit | The code that runs one agent's turns. | | `agent runtime` (ADR 0478; formerly `orchestrator`): `AgentRuntime`, package directory `harness-agent-runtime`. Frozen: the plugin ids `@idaria/orchestrator`, `@idaria/orchestrator-extras`, `@idaria/ui-orchestrator` |
| **Orchestrator** | (not used) | **Retired as a product term, and since ADR 0478 as a code name.** Left only in three frozen plugin ids (`@idaria/orchestrator`, `@idaria/orchestrator-extras`, `@idaria/ui-orchestrator`). Never in UI texts, docs for users or administrators, specs or marketing. idaria has no orchestrator agent. | | |
| **System function** | Systemfunktion | Infrastructure of idaria itself that serves all agents and administrators, whether built into the kernel or delivered as a plugin. For example Conductor, memory, fact check, idaria Proof, idaria UI, the dev platform, the agent runtime, the fast lane. No identity; agents use it through kernel services and their grants. The plugin kind is shown in the store as "System" ([ADR-0465](adr/0465-system-function-replaces-system-module-as-the-product-term.md)). | Not an agent, not a capability; being delivered as a plugin does not make it a capability. Formerly "system module" / "Systemmodul"; "Basis-Module" of the instance default is the "Grundausstattung". | plugin kind `system-function` (ADR 0459; formerly `system-module`); the plugin kind `extension` is removed (ADR 0458) |
| **Conductor** | Conductor | The system function for administrator-designed workflows (triggers, steps, human steps). | Not the management layer as a whole; not a plugin. | |
| **Privacy Shield** | Privacy Shield | The function that masks personal and classified data before a model sees it and restores it for permitted readers. Its plugin is the "Privacy Shield plugin". | Formerly also "Privacy Guard". | `privacy-shield` (ADR 0468; formerly `privacy-guard`); the privacy mode is `shielded` (formerly `guarded`) |
| **Fact check** | Faktenprüfung | The check of an answer against excerpts before it goes out. | Formerly "verifier", "Antwort-Verifier". | `factCheck` / `fact-check` / `fact_check` (ADR 0469; formerly `verifier`). Frozen: the evidence key `verifierEgress` |
| **Evidence** | Nachweis | The privacy record of a turn: what was masked and what the model saw. Also "privacy evidence"; its hash-chained rows are the "evidence chain". | Not an excerpt, not an acknowledgement. Formerly "privacy receipt", "receipt". | open: `receipt` → `evidence`? |
| **Excerpt** | Beleg | What the fact check checks a claim against: a verbatim quote from the knowledge graph, or a tool or source result, that a statement rests on. | Not evidence (the privacy record). Formerly also "evidence" in the fact check. | `excerpt`; in the fact check open: `evidence` → `excerpt`? |
| **Acknowledgement** | Bestätigung | The administrator's explicit yes to a risky tool or an imported skill. | Not an approval (a step in a workflow), not a grant. Formerly "Quittung". | `acknowledgement` (ADR 0473; formerly `ack`) |
| **Harness** | Harness | The kernel's deterministic machinery around models: routing, permissions, guards, budgets, scheduling and emission. Used in code and developer docs; in product texts say management layer. | Not an agent, not a model. | |
| **Audience floor** | Leserkreis-Grenze | The rule that an answer may contain only what every human who can read it is allowed to know; enforced by the management layer. | | |
| **Model** | Modell | The AI an agent thinks with, chosen by the agent's model policy; delivered by a model plugin. | Not the model context. Formerly also "LLM" ("LLM-Zugang" is the "Modell-Zugang"). | `model` |
| **Provider** | Provider | The supplier of a model: Anthropic, OpenAI, Mistral. Only that. | Not a plugin that delivers a capability (say "delivers"). Formerly also "Anbieter". | `provider` |
| **Model context** | Modellkontext | The chat history and inputs a model sees in one agent's turns. | Not a session. | |
| **Secret** | Secret | A single confidential value the administrator stores in the vault. | Not a credential: "credential" stays for the credential keychain, token sets and id+secret pairs. Formerly also "Geheimnis", "Zugangsdaten", "Schlüssel", and "Credential" for a single stored value. | `secret` |
| **API key** | API-Key | A secret in the form of a key for an interface. | | `api key` |
| **Vault** | Vault | The encrypted store for secrets. | Formerly also "Tresor". | `vault` |
| **Side channel** | Seitenkanal | The path on which data from a system reaches people without passing through a model; the agent coordinates and gets a status. | | |

## Plugins and capabilities

| Term | German | Definition | Not to be confused with | Code name today |
|---|---|---|---|---|
| **Plugin** | Plugin | Only the delivery form: an installable package. Delivers exactly one of: capabilities, a channel, a model, a blueprint, a system function, agent templates; its manifest `kind` says which. Never an actor: no identity, never speaks to people. | Not an agent. "Plugin" says how something is delivered, never what it does. | `plugin` |
| **Store** | Store | The place in the administration where plugins and MCP servers are found and installed. The MCP marketplace is a tab of the store. | Formerly also "Katalog", "Hub", "Marketplace". "Katalog" stays only for Microsoft's Teams app catalogue; the model catalogue is the "Modellliste". | `store` |
| **Source** | Quelle | What the store is fed from. The standard source carries the proper name "idaria Hub". "Registries" are "Plugin-Quellen". | | `plugin source`, `MCP source` (ADR 0474; formerly `registry`). Frozen: the Hub's wire format (`/registry/index.json`), its hosts and the vault owners `__registries__` and `@idaria/mcp-registry` |
| **Capability plugin** | Fähigkeits-Plugin | A plugin that delivers capabilities (kinds `integration`, `tool`, `skill`). Installing it attaches it to no agent. | Formerly "agent plugin"; kind `agent` is retired. | |
| **Channel plugin** | Kanal-Plugin | A plugin that delivers a channel (kind `channel`). | | |
| **Model plugin** | Modell-Plugin | A plugin that delivers a model, embeddings or transcription (kind `model`, for example `idaria-llm-anthropic`). Only the model gateway calls it. | Formerly of kind `extension`, which is removed (ADR 0458). | |
| **Blueprint plugin** | Blueprint-Plugin | A plugin that delivers a blueprint (kind `blueprint`), for example `idaria-agent-facilitator`. The administrator then creates agents of that blueprint; the kernel runs them under all agent rules. Installing it needs an explicit confirmation. | Not a plugin that is attached to an agent. Formerly "archetype plugin". | kind `blueprint` (ADR 0466; formerly `archetype`) |
| **Capability** | Fähigkeit | Something an agent may be granted: a tool, access to a system (read or write), a skill. | | `capability` |
| **Grant** | Freigabe | The permission that gives one agent one capability (or one consultation). "Grant" does not appear in the German UI. | Not an approval (a yes in a workflow), not freeing a reserved chat ("frei machen"). | `grant` |
| **Model gateway** | Modell-Gateway | The kernel service through which every model call runs (operations `complete`, `embed`, `transcribe`, `run_loop`); only it calls model plugins, and every call needs an execution context (agent turn, execution scope, inbound processing, admin job or maintenance run). | Not a model plugin. | |
| **Execution scope** | Ausführungsfreigabe | A bounded authorization the kernel issues for the actions of a blueprint plugin's process (`configuring`, `active`, `closing`, `scheduling`, `follow_up`), each with a deadline, a budget and the targets it may send to. | Not a grant, not an envelope. | `execution scope` |
| **Reservation** | Reservierung | The exclusive hold of one running process (a moderation or an agent discussion) on a chat; at most one per chat; released by the process itself, or by the kernel when it ends the process (agent disabled or deleted, blueprint plugin removed). | Not a binding; never removes one. | |
| **Follow-up permission** | Nachverfolgungsberechtigung | The non-exclusive permission a moderation keeps after its reservation is released: remind owners of open action items and post status in its home chat until `ended`. | Not a reservation; another process may hold the chat meanwhile. | |
| **Tool** | Tool | A function an agent can call. | Formerly "Werkzeug" in German. | `tool` |
| **Integration** | Integration | The connection to a third-party system, with its secrets in the vault; agents never see the secrets. | Formerly also "Connector", "Konnektor". | `integration` |
| **System** | System | The connected third-party system itself: Odoo, Jira, Confluence. | Not the integration (the connection to it), not a system function. | |
| **Skill** | Skill | Instructions and knowledge an agent can load; delivered by a skill plugin or authored, imported or forked in the instance. A capability, never an actor. | Not an agent, not a plugin by itself. | `skill` |
| **Agent Builder** | Agent Builder | The admin tool in which an administrator creates and configures agents (identity, personality, capabilities, skills, helpers, triggers); a model proposes, the administrator decides. | Not an agent. Not the Plugin Builder: it never creates code or plugins. | |
| **Plugin Builder** | Plugin Builder | The admin tool in which an administrator generates capability plugins as code. | Not an agent. Not the Agent Builder: it never creates agents or personalities. Not the Conductor's workflow designer. | |
| **Agent template** | Agentenvorlage | A preset of identity, personality and suggested capabilities from which an administrator creates an agent of an existing blueprint. Never runs itself. | Not a blueprint. | |
| **MCP server** | MCP-Server | An external tool supplier connected through the Model Context Protocol; its tools are capabilities. | | `mcp` |
| **Sign-in as the user** | Anmeldung als Nutzer | An agent signs in to an MCP server with the identity of the user it works for. | Formerly "delegation"; the word is not used any more, because there is no delegation between agents. | `signInMode` / `sign_in_mode` with the values `per_user` and `service` (ADR 0472; formerly `delegation`) |

## Channels and chats

| Term | German | Definition | Not to be confused with | Code name today |
|---|---|---|---|---|
| **Channel** | Kanal | A platform through which people reach agents: Microsoft Teams, Slack, Discord, Telegram, WhatsApp, iMessage, web chat, the public API. Provided by a channel plugin. Every capability must work through plain text in every channel. | Not a Teams "channel" inside a team (that is a chat). | `channel` |
| **Chat** | Chat | A 1:1 chat, a group chat, a thread in a channel or a meeting chat. | Formerly "conversation" / "Gespräch", "Unterhaltung", "Konversation". | `chat` (ADR 0477; formerly `conversation`). Frozen: the literal `conversation` in the memory key of a chat; third-party wire names |
| **Turn** | Turn | One incoming message together with everything the agent does until its answer is out. The UI explains the word where it first appears. | | `turn` |
| **Binding** | Zuordnung | The fixed link from a whole chat to one agent. Explicit addressing and a user's selection come before it. | Not a selection. | `binding` |
| **Selection** | Auswahl | A user's stored choice of an agent for one chat, made in channels without one bot per agent (for example `/agent Mira`); per user, so people in one group can each keep their own agent. | Not a binding. | |
| **Explicit addressing** | direkte Ansprache | Reaching an agent through its own bot, a mention, an explicit selection, or the agent slug of an API chat. | | |

## Memory, knowledge and discretion

| Term | German | Definition | Not to be confused with | Code name today |
|---|---|---|---|---|
| **Memory** | Gedächtnis | An agent's ability to keep something across turns, stored in context tiers; recall only where the current context allows it. | Not the process state of a blueprint plugin. Not a single entry (see Memory entry). | `memory` |
| **Memory entry** | Erinnerung | A single entry in the memory. | Formerly "Memories" in the navigation ("Erinnerungen"). | `memory`, `MemorableKnowledge` |
| **Knowledge graph** | Wissensgraph | Stored turns, facts and entries from systems as a graph. | Formerly also "Graph-Explorer". | `knowledge graph` |
| **Topic**, **Dataset**, **Tier**, **Excerpt** | Topic, Dataset, Tier, Excerpt | Building blocks of the knowledge graph. They stay English technical words; each gets its own definition here (pending, see "Open points"). The German user word for an excerpt a statement rests on is "Beleg". | The graph type "Session" is not a session of a moderation. | same |
| **Discretion** | Diskretion | The rule that information flows only to recipients who may know it, in the permitted level of detail, across memory, capability calls and agent-to-agent communication. | | |
| **Label** | Herkunftskennzeichen | What every piece of information carries about its origin (context, system, grant, classification); it persists into everything derived from it. | | |
| **Audience** | Leserkreis | The humans who can read an answer; their rights cap what any agent may disclose. | | |
| **Disclosure level** | Offenlegungsstufe | How much of an information may flow: `full`, `redacted`, `aggregate`, `existence`, `none`. | | |

## Processes and proactivity

| Term | German | Definition | Not to be confused with | Code name today |
|---|---|---|---|---|
| **Workflow** | Workflow | A process the administrator designs, with triggers, steps and steps for people. | | `workflow` |
| **Run** | Lauf | One single execution: of a workflow, a routine, a maintenance. | | `run` |
| **Process** | Vorgang | What a plugin such as the moderator is doing with a group right now, with a deadline and a budget. | Not a workflow, not a run's timeline, not a business process. Formerly "Prozess", "Ablauf" ("Abläufe" stays only as the heading of the navigation group). | `process`, `execution scope` |
| **Approval** | Genehmigung | A person's yes at a step of a workflow. | Not a grant ("Freigabe"), not an acknowledgement. | `approval` |
| **Trigger** | Trigger | What lets an agent act unasked: a **hook** on an event, a one-shot **wakeup** ("Weckruf") or a short-lived **timer**. Always with a deadline, limits and a budget enforced by the management layer. | Not a heartbeat; idaria has none. Formerly "Auslöser" in German. | `trigger`, `hook`, `wakeup`, `timer` |
| **Routine** | Routine | A trigger a user asked an agent to run on a schedule; the user stays its owner. | Not its schedule. | `routine` |
| **Schedule** | Zeitplan | The time rule of a routine or a workflow. Only the rule, not the thing. | Not a routine. | `schedule`, `cron` |
| **Plugin job** | Plugin-Job | Technical maintenance of a plugin (for example a sync). Never calls a generative model; a job that keeps an index current may use embeddings as a maintenance run. | Not a trigger. | |
| **Maintenance run** | Wartungslauf | The execution context of a kernel or plugin job that keeps an index current: only embeddings, charged to the instance's maintenance budget, deadline per run, never posts to people. | Not an agent turn. | |

## Moderation

| Term | German | Definition | Not to be confused with | Code name today |
|---|---|---|---|---|
| **Moderation** | Moderation | The process through which a moderator leads a group, from preparation to follow-up. | Formerly "facilitation" in English. | `moderation` (ADR 0467; formerly `facilitation`) |
| **Session** | Sitzung | A part of a moderation: an asynchronous phase in the chat or a live meeting. Only that. | Not the model context; not the sign-in to the administration; not the graph type "Session". | `session` |
| **Step** | Schritt | One item of the agenda (collect, discuss, cluster, prioritise, decide, assign …). | | |
| **Discussion step** | Diskussionsschritt | A step of kind `discuss` in which the participants discuss a topic under moderation. | Not an agent discussion. | |
| **Format** | Format | An agenda template for a kind of process (decision, prioritisation, assignment, idea collection, retrospective, alignment). | | |
| **Decision method** | Entscheidungsverfahren | How a step decides (ranked vote, single choice, approval, consent, assignment), counted deterministically. | | |
| **Session protocol**, **moderation protocol** | Sitzungsprotokoll, Moderationsprotokoll | The protocol of one session (to its participants and the home participants) and the final protocol of the whole moderation (to home participants and confirmed stakeholders, only at close or abort). | Stakeholders never receive session protocols. | |
| **Result status** | Ergebnisstatus | How a final protocol (session protocol or moderation protocol) ended: `published` (no confirmation required), `confirmed`, `not confirmed` (with its reason: objection, participants not verifiable, not delivered, stopped) or `aborted`. Always shown with the protocol; it never widens who receives it. | "Final" means the status is set; it does not mean confirmed. Not the delivery status. | |
| **Delivery status** | Zustellstatus | Whether a closing document reached its recipients: `delivered` or `not delivered`. | Not the result status. | |
| **Definition of done** | Definition of Done | When the moderation has reached its goal; versioned, changed only by group consent. | | |

## Split words

One word used to mean several things. Each meaning has its own word now.

| Word | Meant | Now |
|---|---|---|
| Team | Agents around a lead; the product Microsoft Teams; a team inside Teams; a skill level | "Team" only for the agents around a lead. Otherwise "Microsoft Teams" and "Teams-Team". The skill level is "Gruppe" (in code already `group`). |
| Rolle / role | A group of people in a workflow; the Entra app role; an agent's job | "Gruppe" / "group" for the people. "Rolle" / "role" only for the Entra app role. "Die Rolle des Standard-Ansprechpartners" is "die Aufgabe als Standard-Ansprechpartner". |
| Freigabe | An agent is given a capability; a yes in a workflow; a reserved chat becomes free | "Freigabe" (grant), "Genehmigung" (approval; navigation "Genehmigungen"), "frei machen". |
| Sitzung / session | A part of a moderation; the sign-in to the administration; a type in the knowledge graph | "Sitzung" only for the moderation. The graph type is "Session". |
| Prozess, Ablauf | What a plugin is doing; a run's timeline; a business process | "Vorgang" for what a plugin is doing. |
| Rückfrage, Konsultation | Mostly agent asks agent, once agent asks person | "Konsultation" for agent asks agent, "Rückfrage" for agent asks person. |
| Delegation | MCP setting: the agent signs in as the user | "Anmeldung als Nutzer". |
| Systemmodul, Basis-Module, Erweiterung | Infrastructure; the base set of the instance default; an old plugin kind | "Systemfunktion" for the infrastructure, "Grundausstattung" for the base set. "Erweiterung" and the plugin kind "Agent" leave the store filter. |
| Quittung, Beleg, Nachweis | The yes to a risky tool; a quote from the knowledge graph; the privacy record | "Bestätigung", "Beleg", "Nachweis". |
| Zeitplan, Routine | Partly the same | "Routine" is what was ordered, "Zeitplan" only its time rule. |

## Retired terms

| Do not use | Use instead |
|---|---|
| Orchestrator (as a product concept, in UI, docs, specs, marketing) | Agent, or management layer, depending on what is meant |
| Standard Orchestrator, fallback agent | Default agent |
| Sub-agent, internal helper | Helper (inside one agent) or agent (if people address it) |
| Persona | Personality or working mode, depending on what is meant |
| Persona skill, "answering as X" | Working mode |
| Direct Line | Explicit addressing; consultation |
| Fast path (as a separate answer path) | Fast lane of an agent |
| Plugin of kind `agent`, "agent plugin" for capabilities | Capability plugin; blueprint plugin for a new agent class |
| Archetype, Archetyp, archetype plugin | Blueprint, blueprint plugin |
| Agent type ("Agent-Typ") | Blueprint |
| Facilitator, facilitation (as product words) | Moderator, moderation |
| System module, Systemmodul | System function, Systemfunktion |
| Manifest kinds `extension`, `system-module`, `provider`, `ui` | `system-function`; `model`; a UI is a part any plugin may bring |
| Heartbeat | Trigger (hook, wakeup, timer) |
| Operator, Admin, Betreiber (for the person) | Administrator |
| Operator UI, admin UI, Operator-UI, Admin-UI | idaria Admin |
| Benutzer, User (German) | Nutzer or Konto, depending on what is meant |
| Werkzeug | Tool |
| Auslöser | Trigger |
| Conversation, Gespräch, Unterhaltung, Konversation | Chat |
| Kern, Middleware (as product words) | Kernel |
| Connector, Konnektor | Integration |
| Katalog, Hub, Marketplace, Registries (for the store) | Store; Quelle / source ("idaria Hub" is the proper name of the standard source) |
| Geheimnis, Zugangsdaten, Schlüssel, Credential (for a single stored value) | Secret, API-Key ("credential" stays for the credential keychain, token sets and id+secret pairs) |
| Tresor | Vault |
| Memories | Erinnerungen / memory entries |
| LLM | Modell / model |
| Anbieter | Provider (only the supplier of a model) |
| Privacy Guard | Privacy Shield |
| Verifier, Antwort-Verifier | Faktenprüfung / fact check |
| Run (German) | Lauf |
| Deployment (for an installation) | Instanz / instance |
| Mandant | Tenant |
| Graph-Explorer, Knowledge Graph (German) | Wissensgraph |
| Kanalidentität, channel identity (towards users) | Bot |
| Delegation | Anmeldung als Nutzer / sign-in as the user |
| Quittung | Bestätigung / acknowledgement |
| Grant (German UI) | Freigabe |

## Open points

Taken over from the glossary of 2026-12-08. Nothing here is decided; a text that needs one
of these words keeps the word it has until the point is closed.

- **English words.** Only the German words are agreed. The English column follows the same
  rule (one word per thing) and is a proposal; the English UI texts have not been counted.
  Area specs (`docs/areas/`) and ADRs say "administrator" now; only the feature specs under
  `specs/` (2042, 2043) and the UI texts still say "operator" and are to follow.
- **Code names marked "open"**: `receipt` (the privacy evidence; the name stays in code and
  is not renamed for now), `evidence` in the fact check (the excerpt). Deferred until the
  code is due. Every other code name followed on 2026-12-11 (ADR 0459 to 0463 and 0466 to
  0479, the last one the folder `kernel/`, formerly `middleware/`); what kept its former
  name is a frozen name, listed with its reason in the term's ADR.
- **"Provider" for a plugin.** Prose still says "provider" for a plugin that delivers a
  capability, following the code names `provides` / `provider_conflict`. No product word is
  fixed for it yet.
- **Standard agent and default agent.** "Standard-Agent" (agent of the built-in blueprint)
  and "Standard-Ansprechpartner" (answers when nobody is addressed) sound almost alike.
- **The Builder's "Bauplan".** The Agent Builder shows a "Bauplan" (UI key `blueprint`): the
  growing description of the agent being built. The code follows the word Blueprint since
  ADR 0466, so the two share it; whether that key gets another name is open.
- **Proposals not confirmed yet:** "Angemeldet bis …" instead of "Sitzung bis …" for the
  sign-in to the administration; "Fähigkeit" instead of "Capability" in the German UI;
  "Hintergrundaufgabe" instead of Job and Task (technical maintenance, a Builder order);
  "Startpaket" instead of "Profil" for the preconfigured plugin set; "Export" instead of
  "Bundle".
- **Definitions still to write:** Topic, Dataset, Tier, Excerpt as building blocks of the
  knowledge graph.
- **Not treated, therefore unchanged:** Canvas, Workbench or debug chat, Sandbox, Snapshot,
  Manifest, Slug, Scope, Embeddings, Webhook, promotion ("Beförderung").
