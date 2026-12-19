# Plugin platform — rules (plugin navigation, agent templates, ctx.http redirects, per-agent tool grants)

<!-- Part 10 of the plugin-platform spec; see plugin-platform.md for the list of parts. -->

**Code:** `kernel/src/platform/uiRouteCatalog.ts`, `kernel/src/routes/uiNavigation.ts`,
`kernel/src/plugins/agentTemplateManifest.ts`, `kernel/src/routes/agentTemplates.ts`, `kernel/src/plugins/pluginRuntimeOf.ts`,
`kernel/src/platform/httpRedirect.ts`, `kernel/src/channels/channelDispatcher.ts`, `kernel/src/channels/dispatchService.ts`,
`kernel/src/agents/helperToolHydration.ts`, `…/harness-agent-runtime/src/toolDispatchService.ts`,
`kernel/src/plugins/routines`, `kernel/src/plugins/bootstrap.ts`, `kernel/src/platform/publicPathClaim.ts`
**Decisions:** [ADR-0014](../adr/0014-plugins-are-only-the-delivery-form.md) plugins are only the delivery form,
[ADR-0016](../adr/0016-least-privilege-and-the-agent-envelope.md) least privilege and the agent envelope,
[ADR-0052](../adr/0052-plugin-routes-auth-modes-and-public-path-grants.md) plugin HTTP routes and public paths,
[ADR-0393](../adr/0393-a-plugin-runs-a-tool-only-inside-a-grant.md) a plugin runs a tool only inside a grant

## Plugin navigation

<a id="plg-189"></a>**PLG-189** — `ctx.uiRoutes.registerNav({ navId, href | pluginUi: true, cluster?, order?, label })` adds a menu entry
with an absolute in-app `href` (unlike `register`, relative to the plugin's mount) or, with `pluginUi: true` (never
both; npm-style plugin id), the kernel-built `/plugin-ui/<encodeURIComponent(pluginId)>`; both share the catalogue's lifecycle
and leave with the plugin. Every field is untrusted input: `href` canonical only (`/`, or leading `/` with segments of
`[A-Za-z0-9-._~]`, no empty or dot segment, no trailing `/`, query, fragment, percent-encoding or backslash; at most 256
characters); `navId` `^[A-Za-z0-9._-]+$` (at most 64); `cluster` `^[A-Za-z][A-Za-z0-9]*$` (at most 64); `order` a finite
integer (default 100); `label` a locale map with an `en` entry, at most 32 locales, each at most 40 characters and free
of C0/C1 controls, bidi embeddings, overrides and isolates and zero-width characters; at most 20 entries per plugin;
a violation throws. `GET /api/v1/ui/navigation?locale=<l>` sits behind `requireAuth`, answers `Cache-Control:
no-store` and labels already resolved for the requested locale (regional → base language → `en`); the locale map never
reaches the browser.
*Source: ADR 0052.*
Tested by: `test/uiRouteCatalogNav.test.ts` › requires an en label as the guaranteed fallback · accepts a normal in-app path (and the rejected href cases)
Tested by: `test/uiNavigationRoute.test.ts` › resolves labels for the requested locale · does not echo an unvalidated value back into label resolution

<a id="plg-190"></a>**PLG-190** — Declared public paths are claimed by every runtime that activates plugins, the tool
runtime and the channel registry, through one claim (`publicPathClaim.ts`).
*Source: ADR 0052.*

<a id="plg-199"></a>**PLG-199** — The tool runtime imports a plugin's entry module from its file URL. When an uploaded
package at that path has other content than the one this process imported first (a package removed and uploaded again
under the same version), the URL carries the package's content hash, so the activation runs the uploaded code and not
the module Node cached. Accepted: only the entry module is loaded anew; a package whose entry imports further files of
its own needs a restart after such a re-upload.
Tested by: `test/entryImportUrl.test.ts` › a package uploaded again under the same version runs its new entry module

## Agent templates and data-only plugins

<a id="plg-191"></a>**PLG-191** — A manifest block `agent_templates:` is read strictly, only for kinds `integration`,
`tool`, `skill`, `blueprint` and `agent-template`, at most 50 templates per package and 50 suggested capabilities per template;
the catalogue shows them as `Plugin.agent_templates`. `GET /api/v1/admin/agent-templates` (session) lists the
templates of installed plugins with `blueprint_available` and `suggested_capabilities` (`plugin_id`, `installed`,
`grantable`); `GET …/agent-templates/prefill?plugin=<id>&template=<id>` answers `{ template, agent, identity }`, the
bodies of `POST /api/v1/admin/agents` (without `slug`/`status`) and `PUT /api/v1/admin/agents/:slug/identity`, else
`400 agent_template.ref_missing` or `404 agent_template.not_found`. Both create and grant nothing; the Agent Builder
creates the draft agent. An `agent-template` plugin, and a `skill` without `lifecycle.entry`, is data only
(`isDataOnlyPlugin`): the upload needs no entry file and the tool runtime marks it active without importing anything.
*Source: ADR 0014.*

## `ctx.http` redirects

<a id="plg-192"></a>**PLG-192** — `ctx.http` follows no redirect inside the HTTP client: it fetches with `redirect:
'manual'` and walks hop by hop, each hop passing the same checks as the first URL (scheme, host prohibition, model
endpoint block, allow-list or the `public-web` address check) before it is sent; at most 10 hops
(`MAX_REDIRECT_HOPS`, then an error naming the last host); a call costs one unit of the budget. Method and body change
as the Fetch standard says; on a change of origin `authorization`, `cookie`, `proxy-authorization` and `host` are
dropped. A caller's own `redirect: 'manual'` or `'error'` applies unchanged; `res.redirected` and `res.url` stay
true. 303 (HEAD stays HEAD), and POST on 301/302, become GET without body; 307/308 repeat; a body readable only once (stream, async iterable) on 301/302/307/308
throws `TypeError` before the hop. Accepted: a credential in a custom header reaches every allowed host a redirect leads to.
*Source: ADR 0017.*

## Canvas turns addressed to an agent

## Per-agent grants of plugin tools

<a id="plg-194"></a>**PLG-194** — A native plugin tool (`ctx.tools.register`) whose plugin the agent does not hold is
neither offered, nor described in the prompt, nor run (`AgentRuntime.isToolGranted`, also in the subscription-CLI
dispatcher `ToolDispatchService` and in `ctx.tools.invoke`, where a plugin's own tool passes without it and a caller
the agent does not hold, unless a system function, acts on its own account, so a tool of a plugin it lists in `depends_on` runs without agent
identity, [PLG-54](plugin-platform-tools.md#plg-54)); the grant is checked before readiness, and the agent-runtime refusal
`Error: tool \`<name>\` is not available to this agent.` never names the plugin; `ctx.tools.invoke` instead throws
`ToolInvokePermissionError` naming the calling plugin and the tool (`agent_not_granted`). A deferred helper tool registers with
`agentScope` (the agent id): only that agent sees or runs it; the registry is keyed by name, so for two agents with a
deferred helper of the same name only the first to hydrate gets the deferred twin and its handler stays until
restart (`LONG_RUNNING_HELPER_TOOLS`, default empty). `memory` on a turn whose memory binding was denied is refused,
never routed to the provider's unscoped handler. A routine runs on the agent runtime that created it (stored slug);
the manual trigger answers `409 routines.agent_unavailable` or `503 routines.chat_unavailable` when it is gone;
`manage_routine create` is refused when a registry exists and the turn's agent runtime is unknown.
*Source: ADR 0016; ADR 0366.*
Tested by: `test/nativeToolGrantEnforcement.test.ts` › an un-granted plugin native tool is neither offered nor run · the grant is checked before readiness, so a refusal never names the plugin · subscription-CLI dispatcher: an un-granted tool is neither advertised nor run · an agent-runtime-scoped tool (deferred helper twin) is only its owner's · memory on a turn the binder denied memory is refused, never the unscoped provider handler

## Provider keys for plugins with their own model calls

<a id="plg-200"></a>**PLG-200** — Each `ctx.llm.complete` call resolves the plugin's provider pin or the
current global default once for both the model allowlist and dispatch. `calls_per_invocation` limits
dispatches per plugin context per turn, including concurrent calls. Outside a turn the limit applies
to the plugin context's lifetime. Builder preview counts the entire preview handle as one invocation:
exhausting its allowance does not predict a refusal on a new installed agent turn.
*Source: ADR 0017; [PLG-11](plugin-platform.md#plg-11).*
Tested by: `test/agent-reference-maximum/llmAccessor.test.ts` › resets the LLM budget for each agent turn · follows global provider changes for both the class gate and dispatch unless pinned

<a id="plg-195"></a>**PLG-195** — At boot the kernel copies the agent runtime's provider keys (vault to vault, only keys
the target lacks) into the scope of `@idaria/fast-path` always and of `@idaria/ui-orchestrator` only while the
installed registry holds that id, so keys never reach the canvas scope before that plugin is installed (the fast-path
scope gets them even before its plugin registers); a canvas plugin installed
later gets them at the next restart. `ctx.llm` does not read these copies ([PLG-11](plugin-platform.md#plg-11)).
Accepted: whoever the administrator installs under that id receives the keys.
*Source: ADR 0017.*
Tested by: `test/uiSupportKeyMirror.test.ts` › copies nothing into the scope of a canvas plugin that is not installed · mirrors the keys once the canvas plugin is installed
