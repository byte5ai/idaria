/**
 * ADR-0418 — administrator routes for the curated MCP catalog and for servers
 * reserved for plugins. Mounted on the agent-builder router (`/api/v1/admin`,
 * behind `requireAuth`), next to the other `/mcp-servers` routes.
 *
 *   GET  /mcp-catalog?q=                       hits by id, name or alias (exact)
 *   GET  /mcp-catalog/:catalogId/verify        RFC 9728 / 8414 check of a vouched entry
 *   POST /mcp-servers/from-catalog             create a server from a verified entry
 *   PUT  /mcp-servers/:id/plugin-only          reserve a server for plugins, or open it
 *   POST /mcp-servers/:id/catalog-test         call one of the entry's reading test tools (audited)
 *
 * Every refusal is decided here, not in the wizard, so an API client meets the
 * same rules. Catalog unavailability is a typed 200 answer on the read routes
 * (the UI then offers the manual URL) and a 503 on the routes that need the
 * entry to act — fail closed.
 */

import type { Request, Response, Router } from 'express';

import type { AgentGraphStore, McpCallResult, McpServerConfig, McpServerRow } from '@idaria/orchestrator';

import type { AuditEntryInput } from '../auth/adminAuditLog.js';
import type { Transaction } from '../platform/transaction.js';
import { MCP_CATALOG_ID_RE, MCP_TOOL_NAME_RE } from '../plugins/mcpDependencies.js';
import type { CuratedMcpEntry, McpCuratedCatalog, VerificationResult } from '../services/mcpCuratedCatalog.js';

/** What the routes need from the agent-builder router. */
export interface McpCatalogRouteDeps {
  readonly catalog: () => McpCuratedCatalog | undefined;
  /** The graph store, or undefined after answering 503 itself. */
  readonly graph: (res: Response) => AgentGraphStore | undefined;
  /** Agent slugs by agent id, for naming the holders a 409 refers to. */
  readonly agentSlugs: () => Promise<ReadonlyMap<string, string>>;
  /** Published workflows whose active version has a step `mcp:<serverId>:*`.
   *  Absent (no Conductor on this host): none. */
  readonly workflowsUsingServer?: (serverId: string) => Promise<readonly { slug: string; name: string }[]>;
  /** Best-effort audit row, for an action whose main effect is outside
   *  Postgres (a test call sent to the service). */
  readonly audit: (
    req: Request,
    serverId: string,
    action: AuditEntryInput['action'],
    before?: unknown,
    after?: unknown,
  ) => Promise<void>;
  /** ADR 0481 — one business step: the rows, their audit row and the epoch
   *  bumps commit together. */
  readonly step: <T>(work: (tx: Transaction | undefined) => Promise<T>) => Promise<T>;
  /** The audit row inside a step: a failed write rolls the step back. */
  readonly auditInStep: (
    req: Request,
    serverId: string,
    action: AuditEntryInput['action'],
    before: unknown,
    after: unknown,
    tx: Transaction | undefined,
  ) => Promise<void>;
  /** A reach change inside the step: both epoch bumps. */
  readonly bumpReachEpochs: (serverId: string, tx: Transaction | undefined) => Promise<void>;
  /** After the commit of a reach change: policy refresh + registry reload. */
  readonly afterReachCommit: () => Promise<void>;
  /** The router's own (administrator trust class) MCP call. */
  readonly callTool: (cfg: McpServerConfig, toolName: string, args: Record<string, unknown>) => Promise<McpCallResult>;
  readonly toConfig: (row: McpServerRow) => McpServerConfig;
  readonly node: (row: McpServerRow) => unknown;
  readonly fail: (res: Response, err: unknown) => void;
}

/** A catalog entry as the UI sees it (no internals beyond the ADR's statements). */
export function catalogEntryView(e: CuratedMcpEntry): Record<string, unknown> {
  return {
    catalogId: e.catalogId,
    name: e.name,
    serverName: e.serverName,
    description: e.description,
    endpoint: e.endpoint,
    aliases: e.aliases,
    vendor: e.vendor,
    // Only a vouched entry can carry the vendor mark.
    vendorVerified: e.source.trusted && e.vendorVerified,
    auth: e.auth,
    recommendedSignInMode: e.recommendedSignInMode,
    recommendedAccess: e.recommendedAccess,
    tools: e.tools,
    testTools: e.testTools,
    plugin: e.plugin,
    origin: e.source.trusted ? 'catalog' : 'plugin_source',
    sourceName: e.source.name,
  };
}

function verificationView(v: VerificationResult): Record<string, unknown> {
  return {
    verdict: v.verdict,
    checks: v.checks,
    ...(v.clientRegistration ? { clientRegistration: v.clientRegistration } : {}),
  };
}

/** Answer the typed "no entry to act on" outcomes; true when answered. */
function answerNoEntry(
  res: Response,
  lookup: Awaited<ReturnType<McpCuratedCatalog['trustedEntry']>>,
  catalogId: string,
): lookup is Exclude<typeof lookup, { status: 'ok' }> {
  if (lookup.status === 'ok') return false;
  if (lookup.status === 'not_found') {
    res.status(404).json({ error: 'catalog_entry_not_found', catalogId });
  } else {
    res.status(503).json({ error: lookup.status, ...('reason' in lookup ? { reason: lookup.reason } : {}) });
  }
  return true;
}

/**
 * Mount the ADR-0418 routes on `router` (see the module header for the list).
 * Every write and every sent test call leaves an `admin_audit` row through
 * `deps.audit`; refusals write nothing.
 */
export function registerMcpCatalogRoutes(router: Router, deps: McpCatalogRouteDeps): void {
  router.get('/mcp-catalog', async (req: Request, res: Response) => {
    try {
      const catalog = deps.catalog();
      if (!catalog) {
        res.json({ status: 'no_catalog_source', entries: [] });
        return;
      }
      const q = typeof req.query['q'] === 'string' ? req.query['q'] : '';
      const listing = q.trim() === '' ? await catalog.list() : await catalog.search(q);
      if (listing.status !== 'ok') {
        res.json({ ...listing, entries: [] });
        return;
      }
      res.json({
        status: 'ok',
        entries: listing.entries.map(catalogEntryView),
        unavailableSources: listing.unavailableSources,
      });
    } catch (err) {
      deps.fail(res, err);
    }
  });

  router.get('/mcp-catalog/:catalogId/verify', async (req: Request, res: Response) => {
    try {
      const catalogId = String(req.params['catalogId'] ?? '');
      if (!MCP_CATALOG_ID_RE.test(catalogId)) {
        res.status(400).json({ error: 'invalid_catalog_id' });
        return;
      }
      const catalog = deps.catalog();
      if (!catalog) {
        res.status(503).json({ error: 'no_catalog_source' });
        return;
      }
      const lookup = await catalog.trustedEntry(catalogId);
      if (answerNoEntry(res, lookup, catalogId)) return;
      const verification = await catalog.verify(lookup.entry);
      res.json({ catalogId, entry: catalogEntryView(lookup.entry), ...verificationView(verification) });
    } catch (err) {
      deps.fail(res, err);
    }
  });

  router.post('/mcp-servers/from-catalog', async (req: Request, res: Response) => {
    const graph = deps.graph(res);
    if (!graph) return;
    try {
      const catalogId = String(req.body?.catalogId ?? '');
      if (!MCP_CATALOG_ID_RE.test(catalogId)) {
        res.status(400).json({ error: 'invalid_catalog_id' });
        return;
      }
      const rawName: unknown = req.body?.name;
      if (rawName !== undefined && (typeof rawName !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9 ._-]{0,63}$/.test(rawName))) {
        res.status(400).json({ error: 'invalid_name' });
        return;
      }
      const catalog = deps.catalog();
      if (!catalog) {
        res.status(503).json({ error: 'no_catalog_source' });
        return;
      }
      const lookup = await catalog.trustedEntry(catalogId);
      if (answerNoEntry(res, lookup, catalogId)) return;
      const { entry } = lookup;
      // ADR-0418 — only a `verified` entry is connected from the catalog.
      const verification = await catalog.verify(entry);
      if (verification.verdict !== 'verified') {
        res.status(409).json({ error: 'catalog_entry_not_verified', catalogId, ...verificationView(verification) });
        return;
      }
      const name = typeof rawName === 'string' ? rawName : entry.name;
      if ((await graph.listMcpServers()).some((s) => s.name === name)) {
        res.status(409).json({ error: 'mcp_server_exists', code: 'name_taken', name });
        return;
      }
      // ADR 0481 — the catalog was read and verified above; the row, its
      // audit row and (for a reserved server) the epoch bumps commit together.
      const row = await deps.step(async (tx) => {
        const created = await graph.createMcpServer({
          name,
          transport: 'http',
          endpoint: entry.endpoint,
          status: 'enabled',
          author: entry.vendor,
          catalogId: entry.catalogId,
          pluginOnly: entry.recommendedAccess === 'plugin_only',
        }, tx);
        await deps.auditInStep(req, created.id, 'mcp_server.create', null, {
          name: created.name,
          transport: created.transport,
          endpoint: created.endpoint,
          catalogId: entry.catalogId,
          pluginOnly: created.pluginOnly === true,
        }, tx);
        if (created.pluginOnly === true) await deps.bumpReachEpochs(created.id, tx);
        return created;
      });
      if (row.pluginOnly === true) await deps.afterReachCommit();
      res.status(201).json({ server: deps.node(row), entry: catalogEntryView(entry), ...verificationView(verification) });
    } catch (err) {
      deps.fail(res, err);
    }
  });

  router.put('/mcp-servers/:id/plugin-only', async (req: Request, res: Response) => {
    const graph = deps.graph(res);
    if (!graph) return;
    try {
      const id = String(req.params['id'] ?? '');
      const pluginOnly: unknown = req.body?.pluginOnly;
      if (typeof pluginOnly !== 'boolean') {
        res.status(400).json({ error: 'invalid_plugin_only' });
        return;
      }
      const server = (await graph.listMcpServers()).find((s) => s.id === id);
      if (!server) {
        res.status(404).json({ error: 'mcp_server_not_found' });
        return;
      }
      if (pluginOnly && server.pluginOnly !== true) {
        const holders = await reservationBlockers(graph, id, deps.agentSlugs, deps.workflowsUsingServer);
        if (holders !== null) {
          res.status(409).json({ error: 'mcp_server_has_other_holders', serverId: id, ...holders });
          return;
        }
      }
      if ((server.pluginOnly === true) !== pluginOnly) {
        // ADR 0481 — the switch, its audit row and the epoch bumps in one step;
        // policy refresh and reload after the commit.
        await deps.step(async (tx) => {
          await graph.setMcpServerPluginOnly(id, pluginOnly, tx);
          await deps.auditInStep(req, id, 'mcp_server.plugin_only_change',
            { pluginOnly: server.pluginOnly === true }, { pluginOnly }, tx);
          await deps.bumpReachEpochs(id, tx);
        });
        await deps.afterReachCommit();
      }
      const updated = (await graph.listMcpServers()).find((s) => s.id === id) ?? server;
      res.json(deps.node(updated));
    } catch (err) {
      deps.fail(res, err);
    }
  });

  router.post('/mcp-servers/:id/catalog-test', async (req: Request, res: Response) => {
    const graph = deps.graph(res);
    if (!graph) return;
    try {
      const id = String(req.params['id'] ?? '');
      const toolName = String(req.body?.toolName ?? '');
      if (!MCP_TOOL_NAME_RE.test(toolName)) {
        res.status(400).json({ error: 'invalid_tool_name' });
        return;
      }
      const server = (await graph.listMcpServers()).find((s) => s.id === id);
      if (!server) {
        res.status(404).json({ error: 'mcp_server_not_found' });
        return;
      }
      if (server.status === 'disabled') {
        res.status(409).json({ error: 'mcp_server_disabled' });
        return;
      }
      if (!server.catalogId) {
        res.status(409).json({ error: 'mcp_server_not_from_catalog' });
        return;
      }
      const catalog = deps.catalog();
      if (!catalog) {
        res.status(503).json({ error: 'no_catalog_source' });
        return;
      }
      const lookup = await catalog.trustedEntry(server.catalogId);
      if (answerNoEntry(res, lookup, server.catalogId)) return;
      // Fail closed: only a tool the entry lists as a reading test tool.
      if (!lookup.entry.testTools.includes(toolName) || !lookup.entry.tools.read.includes(toolName)) {
        res.status(403).json({ error: 'not_a_catalog_test_tool', toolName, testTools: lookup.entry.testTools });
        return;
      }
      // The endpoint must still be the entry's: a server whose address moved
      // away from the catalog is not tested on the catalog's say-so.
      if (server.endpoint !== lookup.entry.endpoint) {
        res.status(409).json({ error: 'mcp_server_endpoint_mismatch' });
        return;
      }
      const args = req.body?.args && typeof req.body.args === 'object' && !Array.isArray(req.body.args)
        ? (req.body.args as Record<string, unknown>)
        : {};
      const startedAt = Date.now();
      const outcome = await deps.callTool(deps.toConfig(server), toolName, args);
      // A call was sent to the service: who, which tool, how it ended. The
      // arguments and the result stay out of the audit trail.
      await deps.audit(req, id, 'mcp_server.catalog_test', undefined, {
        catalogId: server.catalogId,
        toolName,
        status: outcome.status,
      });
      // ADR-0206 — the outcome is the typed status, never a reading of the text.
      res.json({
        serverId: id,
        toolName,
        result: outcome.text,
        ok: outcome.status === 'ok',
        status: outcome.status,
        durationMs: Date.now() - startedAt,
      });
    } catch (err) {
      deps.fail(res, err);
    }
  });
}

/**
 * Who would lose access when the server is reserved: agents and helpers with
 * MCP grants, skill bindings, published workflows with `mcp:<id>:*` steps, and
 * plugins with a server-wide grant (not valid on a reserved server). Null when
 * nobody.
 */
async function reservationBlockers(
  graph: AgentGraphStore,
  serverId: string,
  agentSlugs: () => Promise<ReadonlyMap<string, string>>,
  workflowsUsingServer: McpCatalogRouteDeps['workflowsUsingServer'],
): Promise<{
  agents: string[];
  workflows: { slug: string; name: string }[];
  helperGrants: number;
  skillBindings: number;
  serverWidePluginGrants: string[];
} | null> {
  const [grants, bindings, pluginGrants, workflows] = await Promise.all([
    graph.listAllToolGrants(),
    graph.listAllSkillToolBindings(),
    graph.listPluginMcpGrants(),
    workflowsUsingServer ? workflowsUsingServer(serverId) : Promise.resolve([]),
  ]);
  const onServer = grants.filter((g) => g.toolKind === 'mcp' && g.mcpServerId === serverId);
  const slugs = await agentSlugs();
  const agents = [...new Set(onServer.flatMap((g) => (g.agentId ? [slugs.get(g.agentId) ?? g.agentId] : [])))].sort();
  const helperGrants = onServer.filter((g) => g.agentId === null).length;
  const skillBindings = bindings.filter((b) => b.mcpServerId === serverId).length;
  const serverWidePluginGrants = pluginGrants
    .filter((g) => g.mcpServerId === serverId && (g.tools === null || g.tools === undefined))
    .map((g) => g.pluginId)
    .sort();
  if (agents.length + workflows.length + helperGrants + skillBindings + serverWidePluginGrants.length === 0) {
    return null;
  }
  return {
    agents,
    workflows: workflows.map((w) => ({ slug: w.slug, name: w.name })),
    helperGrants,
    skillBindings,
    serverWidePluginGrants,
  };
}
