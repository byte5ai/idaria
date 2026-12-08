import { z } from 'zod';
import type { KnowledgeGraph, LocalSubAgentTool, ToolPIIField } from '@idaria/plugin-api';

// `OdooScope` literal — graphLookupTool is generic over scope so an Odoo
// integration shipped from a separate repo can pass any of its literals.
type OdooScope = 'accounting' | 'hr' | 'crm';

/*
 * #2579 — answer shape and privacy declarations match the plugin's copy
 * (`byte5ai/idaria-integration-odoo` 0.9.0, `src/graphLookupTool.ts`): the
 * records of a person model come back under `people` instead of `entities`,
 * so their names can be declared as PERSON without masking journal, account
 * or department names, and a node's synced fields are columns of the row
 * (`email`, `workPhone` …) instead of a nested `extras` object. The Privacy
 * Shield applies a declaration to the columns of the one record array only
 * (`harness-plugin-privacy-guard/src/v4/declaredPii.ts`); a nested
 * `extras.*` path named no column. The two copies must not drift until the
 * kernel export goes away (#2545).
 */

/**
 * Sub-agent tool that reads stable master-data straight from the graph,
 * without round-tripping to Odoo. Scope-locked at construction time so an
 * HR sub-agent can never query res.partner through it, even if the LLM
 * tries.
 *
 * Why this is NOT the same as `query_knowledge_graph` (the orchestrator
 * tool): the orchestrator's variant has no scope — it can see the whole
 * graph including other users' sessions. The sub-agent version is locked
 * to its domain-relevant models only, to preserve the existing HR red-line
 * / accounting-scope boundaries.
 *
 * Freshness rule (baked into the tool description): slow-changing master
 * data only. Anything transactional (account.move, account.move.line, hr.leave,
 * hr.contract-data) must still come from Odoo via `odoo_execute`.
 */

const GRAPH_LOOKUP_MODELS: Record<OdooScope, ReadonlySet<string>> = {
  accounting: new Set([
    'res.partner',
    'account.journal',
    'account.account',
    'res.currency',
    'hr.department',
  ]),
  hr: new Set(['hr.employee', 'hr.department']),
  // No graph lookup for the CRM scope: the graph mirrors the main connection's
  // database, the CRM may read another one (ADR 0421 §6), so a partner id from
  // the graph need not be the CRM's. A stray call answers "not allowed".
  crm: new Set<string>(),
};

/** Models whose graph nodes are persons or partners (`people` in the answer). */
const PERSON_MODELS: ReadonlySet<string> = new Set(['res.partner', 'hr.employee']);

/**
 * Privacy-shield declarations of the answer, one column each. `people[]` holds
 * res.partner / hr.employee nodes (entity-sync fields `email`, `vat` /
 * `workEmail`, `workPhone`); `entities[]` holds the rest, where only a
 * department's `managerName` is a person. The value is its own dedup key for
 * scalars; a VAT id is masked with the ORG label (a sole trader's VAT id
 * identifies a person).
 */
export const GRAPH_LOOKUP_PII_FIELDS: readonly ToolPIIField[] = [
  { path: 'people[].displayName', idPath: 'people[].id', type: 'PERSON' },
  { path: 'people[].email', idPath: 'people[].email', type: 'EMAIL' },
  { path: 'people[].workEmail', idPath: 'people[].workEmail', type: 'EMAIL' },
  { path: 'people[].workPhone', idPath: 'people[].workPhone', type: 'PHONE' },
  { path: 'people[].vat', idPath: 'people[].vat', type: 'ORG' },
  { path: 'entities[].managerName', idPath: 'entities[].managerName', type: 'PERSON' },
];

const GraphLookupInputSchema = z.object({
  model: z.string().min(1).max(120),
  name_contains: z.string().min(1).max(200).optional(),
  limit: z.number().int().min(1).max(200).default(25),
});

export function createGraphLookupTool(
  scope: OdooScope,
  deps: { graph: KnowledgeGraph },
): LocalSubAgentTool {
  const allowed = [...GRAPH_LOOKUP_MODELS[scope]].sort();
  return {
    piiFields: GRAPH_LOOKUP_PII_FIELDS,
    spec: {
      name: 'query_graph',
      description: [
        'Read-only lookup of pre-synced business master-data from the local knowledge graph.',
        `Allowed models in the ${scope} scope: ${allowed.join(', ')}.`,
        'Use this BEFORE `odoo_execute` whenever the question is about stable master data — names of journals, departments, partners, accounts — because the graph answers in <10 ms instead of an Odoo round-trip.',
        'Data is synced from Odoo every 6h. Transactional state (open invoices, payments, leaves, contract amounts) is NOT in the graph and MUST come from `odoo_execute`.',
        'Input: `model` (required) + optional `name_contains` for case-insensitive substring on displayName/id + optional `limit` (default 25, max 200).',
        'Answer: `{ model, count, people }` for res.partner / hr.employee, `{ model, count, entities }` for every other model; each row has `id`, `displayName` and the node\'s synced fields as further columns (e.g. `email`, `jobTitle`, `managerName`).',
        scope === 'hr'
          ? 'HR entities in the graph are already red-line-scrubbed (no wage, no private contact, no bank).'
          : '',
      ]
        .filter((s) => s.length > 0)
        .join(' '),
      input_schema: {
        type: 'object',
        properties: {
          model: {
            type: 'string',
            description: `Exact Odoo model name. One of: ${allowed.join(', ')}.`,
          },
          name_contains: {
            type: 'string',
            description: 'Case-insensitive substring match on displayName or id.',
          },
          limit: { type: 'integer' },
        },
        required: ['model'],
      },
    },
    async handle(input: unknown): Promise<string> {
      const parsed = GraphLookupInputSchema.safeParse(input);
      if (!parsed.success) {
        return `Error: invalid query_graph input — ${parsed.error.issues
          .map((i) => `${i.path.join('.')}: ${i.message}`)
          .join('; ')}`;
      }
      const { model, name_contains, limit } = parsed.data;
      if (!GRAPH_LOOKUP_MODELS[scope].has(model)) {
        return `Error: model_not_allowed — ${model} is not in the ${scope}-scope graph whitelist (${allowed.join(', ')}). Use \`odoo_execute\` for other models.`;
      }
      try {
        const entities = await deps.graph.findEntities({
          model,
          ...(name_contains ? { nameContains: name_contains } : {}),
          limit,
        });
        const rows = entities.map((e) => ({
          ...collectExtras(e.props),
          id: e.props['id'],
          displayName: e.props['displayName'],
        }));
        return JSON.stringify({
          model,
          count: entities.length,
          ...(PERSON_MODELS.has(model) ? { people: rows } : { entities: rows }),
        });
      } catch (err) {
        return `Error: graph lookup failed — ${err instanceof Error ? err.message : String(err)}`;
      }
    },
  };
}

/**
 * Pull the useful extra fields off a node. We skip the `system`, `model`,
 * `id`, `displayName` keys (already returned at the top level) and every
 * internal-bookkeeping key so the sub-agent doesn't waste tokens.
 */
function collectExtras(props: Readonly<Record<string, unknown>>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const skip = new Set(['system', 'model', 'id', 'displayName']);
  for (const [k, v] of Object.entries(props)) {
    if (skip.has(k)) continue;
    if (v === undefined || v === null || v === '') continue;
    out[k] = v;
  }
  return out;
}
