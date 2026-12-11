# Web UI — rules (agents: the agent page, the canvas, the org chart, workforce plans)

<!-- Part 3 of the web-ui spec; see web-ui.md for the parts. UI paths are relative to the idaria-admin root at the
pinned commit, kernel paths to `middleware/`. The kernel halves are in the agent-model spec. -->

**Code:** idaria-admin `src/features/agents/{detail,canvas,list,shared,workforce-prompt}/`, `src/lib/core/agents.ts`

## The agent page

<a id="wui-11"></a>**WUI-11** — A working mode is shown as "mode: X", never "answering as X" ([AGT-6](agent-model.md#agt-6)).
An agent's reach (systems read and write, kernel capabilities, the base-only state of the instance default and its
`inactive_grants`) is shown in the agent list and on the canvas inspector and permissions view. Kernel capabilities are
offered as grants in the agent editor and in the first-run picker (nothing preselected; none is a valid choice).
Stored grants of the instance default agent that have no effect are named on the agent page with a hint to move them
to a named agent. The room-access list (`GET …/agents/:slug/room-access`) is shown on the agent's page. Per-agent
blueprint settings (`GET|PUT …/archetype-settings`, fields from `archetype.agent_settings`) are rendered generically
from the declared field types (`enum`, `number_list`), without plugin-specific UI; today they are mounted in the
moderator body only. Known deviation: see [#2921](https://github.com/byte5ai/idaria/issues/2921).
*Source: ADR 0016; ADR 0366; ADR 0401; ADR 0389; ADR 0023.*

<a id="wui-12"></a>**WUI-12** — Saves send the revision the form was read at. The identity save
(`PUT /api/v1/operator/agents/:slug/identity`) always sends `expected_revision`; on `409 identity_revision_conflict`
the UI shows a localized "changed elsewhere" message and keeps the edit on screen; the baseline revision moves only for
the UI's own avatar write, when that write was the sole change since the read ([AUT-44](auth-ownership.md#aut-44)). The
panels for model policy, context memory, fast lane, agent-to-agent, availability and auto-memory send
`expected_revision` and show a localized conflict message on `409 config_revision_conflict`
([AGT-49](agent-model.md#agt-49)). The plugin and binding replace editors (`PUT …/plugins`, `PUT …/bindings`) and
`PATCH …/plugins` do not send it yet (the follow-up; the server is ready).
*Source: ADR 0216; ADR 0277.*

<a id="wui-13"></a>**WUI-13** — The character editor shows the baseline of the agent's model family (`personality_baseline`
from `GET/PUT …/identity`, [AGT-50](agent-model.md#agt-50)): it is each slider's fill origin and the value an unset
axis is drawn at, and the hint says so (en and de); a value moved back onto it stores the baseline and writes nothing.
The texts say "neutral = model default", never "50 = neutral". Known deviation: see [#2922](https://github.com/byte5ai/idaria/issues/2922). The context-memory
tab says what each mode does for web chat accounts and API keys (`enforce`/`enforce-strict`: an own `user` tier per
account and per key; `members`: a one-person audience; `off`: one shared tree, [MEM-35](memory-recall.md#mem-35)).
Known deviation: see [#2923](https://github.com/byte5ai/idaria/issues/2923).
*Source: ADR 0217; ADR 0182.*

## The canvas

<a id="wui-14"></a>**WUI-14** — Before a deletion of persisted configuration the canvas confirms which persisted items it
affects; consultation revoke and team removal go through the confirmation. Every removal is one request, and the canvas
reloads the server graph after every write, also after a failure. Agents, shared skills and MCP servers are not deleted
from the canvas (no delete key); they stay managed on their own surfaces. Drawing a line from an agent to an MCP server
node is refused; an MCP grant names one tool and its server and is made from the agent's tools tab through the grant
checks ([MCP-47](mcp.md#mcp-47)). Existing channel bindings stay visible on the graph. Helpers and working modes are not
drawn on the canvas; a working mode is detached on the agent's work tab, from that agent only
([AGT-151](agent-model-workforce.md#agt-151)). Known deviation: see [#2924](https://github.com/byte5ai/idaria/issues/2924).
*Source: ADR 0238.*

## The org chart and teams

<a id="wui-15"></a>**WUI-15** — The org chart's lines mean "who can reach the agent", "what the agent reaches" and "who
may ask whom", never "reports to". It derives the list of areas from the agents and orders them itself (alphabetically
or by size); an area orders, nothing else. Against spelling variants it offers the existing area values to pick from.
An area write sends `expected_revision` (`PUT …/:slug/area`), so it never overwrites a change made in another tab
([AGT-54](agent-model.md#agt-54)). An agent with several leads is shown once, with a team line to each
further lead (`leads`; `lead` only for readers that draw one line), and the administrator sees in one place who reaches an
agent through its leads (`GET …/agents/:slug/team`, leads with status and availability). Team wording says "team
(around)", "lead", "member", never "reports to". Where a team assignment is made, the UI says for every assignment,
not only the first lead, that it opens the member's answers (with its own rights) to everybody who may use the lead.
When a binding line gave nobody anything, the canvas says so and why (from the bind result's `roomAccess`).
*Source: ADR 0377; ADR 0384; ADR 0387; ADR 0389.*

## Workforce plans and broad reach

<a id="wui-16"></a>**WUI-16** — The client runs a compiled plan's steps one by one with the administrator's session, only after
the administrator confirmed the plan (never while the shown plan is unchecked), and stops at the first failed step. Before
the administrator ticks a proposal for an existing agent it shows the old and the new value; only ticked fields are
overwritten, and a `fills_empty` proposal is shown as "will be filled", without a checkbox. On
`409 broad_reach_confirmation_required` the client shows every check of `changes[]` and sends `confirmBroadReach: true`
back with the refusal's `confirmToken`; the dialog of a `default_agent` check shows the entry it binds (`target`).
Known deviation: see [#2925](https://github.com/byte5ai/idaria/issues/2925).
*Source: ADR 0385; ADR 0388; ADR 0400; ADR 0410.*

## Agent switches

<a id="wui-26"></a>**WUI-26** — The agent page has the automatic-memory switch (per agent, read live by the kernel) and
the switch "The agent's model reads files people send", saying the off consequence in words (the agent cannot
summarise, read or describe files; plugins that pass files on keep working); the plugin-assignment dialog offers to
switch upload ingest off when a plugin declares `turn_uploads.requires_upload_ingest_off`, and says why.
`agents.privacy_profile` is labelled as not enforced. The memory tab shows the switch notice while `switchedFromOffAt`
is set (notes written under `off` stay in the agent tier and are no longer read; choosing `off` again makes them
readable to everyone) and asks for an acknowledgement before it sends `shared: true`
([MEM-11](memory-context.md#mem-11)). Known deviation: see [#2932](https://github.com/byte5ai/idaria/issues/2932).
*Source: ADR 0092; ADR 0261; ADR 0428; ADR 0433.*

<a id="wui-27"></a>**WUI-27** — The canvas reads running turns by polling `GET /api/v1/operator/turns` every few seconds,
within the kernel's 15 s linger, and draws each running turn from its input (channel, web chat, trigger, routine,
workflow) to the agent, and from the asking turn to the asked turn, using `origin` and `asked_by_turn`. Administrators see
and stop running agent discussions in the execution view ([CON-9](conductor.md#con-9)). Known deviation: see [#2933](https://github.com/byte5ai/idaria/issues/2933).
*Source: ADR 0368; ADR 0376; ADR 0126.*
