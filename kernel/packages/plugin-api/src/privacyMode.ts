/**
 * Slice 2.5 — Administrator-owned per-plugin Privacy Mode contract.
 *
 * Every installed plugin that contributes tools picks up a synthetic
 * `_privacy_mode` setup field (kernel-injected by `extractSetupSchema`).
 * The administrator selects how the agent runtime's dispatch hook should treat
 * raw tool results from that plugin:
 *
 *   - `shielded`  default — the plugin's raw results are interned behind the
 *                Privacy Shield v4 Data-Plane Boundary and the LLM gets an
 *                identity-free digest in their place. Not interned: the
 *                kernel's intern-exempt tools (results and errors) and
 *                control-flow results (an `Error:` text is redacted or
 *                withheld instead, an MCP connect prompt passes as it is),
 *                see `privacyInternPolicy.ts` and `toolErrorRedaction.ts`
 *                in `@idaria/orchestrator`.
 *   - `bypass`   the agent runtime passes raw results through unmasked;
 *                the LLM sees real values. Administrator opt-in for sources
 *                the administrator trusts AND whose shape v4 cannot usefully
 *                summarise (document-shaped pages, binary blobs, …).
 *                A `BypassedToolEntry` lands in the receipt for each
 *                dispatch, best-effort, so the user sees a transparency
 *                notice.
 *   - `per_tool` advanced — the administrator picks specific tool names via
 *                `_privacy_bypass_scopes`; non-listed tools stay
 *                `shielded`. Use when one plugin contributes both
 *                v4-friendly (search hits, row-shape) and v4-incompatible
 *                (document bodies) tools.
 *
 * Compliance override — the org-level env var
 * `IDARIA_PRIVACY_FORCE_SHIELDED=true` clamps every plugin to `shielded`
 * regardless of administrator settings, for the results the model gets — and for
 * the agent runtime's MCP-to-knowledge-graph ingestion: a server flagged for
 * both ingestion and privacy bypass then stores a value-free digest of each
 * result instead of the raw result (`isMcpServerBypassInForce`,
 * docs/security-architecture.md §6f). UI MUST surface the override as a
 * "Locked by org policy" badge.
 *
 * The constants here are imported by both the agent runtime dispatch hook
 * (to resolve the mode at dispatch time) AND the install service (to
 * inject the synthetic field into every plugin's setup schema).
 */

/** Config-key the admin-UI writes the selected mode into. Leading
 *  underscore marks it as kernel-synthetic (not authored by the plugin). */
export const PRIVACY_MODE_CONFIG_KEY = '_privacy_mode';

/** Config-key for the per-tool override list (only meaningful when
 *  `_privacy_mode === 'per_tool'`). Stored as a `string[]` of tool names. */
export const PRIVACY_BYPASS_SCOPES_CONFIG_KEY = '_privacy_bypass_scopes';

/** Org-policy env var. When `'true'`, every plugin is clamped to
 *  `shielded` regardless of the administrator's per-plugin setting. */
export const PRIVACY_FORCE_SHIELDED_ENV_VAR = 'IDARIA_PRIVACY_FORCE_SHIELDED';

/** Allowed values for `_privacy_mode`. Order is the UI-display order. */
export const PRIVACY_MODE_VALUES = ['shielded', 'bypass', 'per_tool'] as const;

export type PrivacyMode = (typeof PRIVACY_MODE_VALUES)[number];

/** Universal default. Picked when the administrator never opened the dropdown. */
export const PRIVACY_MODE_DEFAULT: PrivacyMode = 'shielded';

/**
 * Resolve the effective mode for a tool given (a) the plugin's stored
 * config and (b) the org-policy env var. Pure — no IO. Callable from the
 * agent runtime dispatch hook AND from tests with synthetic inputs.
 *
 * `toolName` is consulted only for `per_tool` mode; ignored otherwise.
 */
export function resolveEffectivePrivacyMode(input: {
  /** The value stored at `config[_privacy_mode]`, or `undefined` if the
   *  administrator never set one. */
  readonly storedMode: unknown;
  /** The value stored at `config[_privacy_bypass_scopes]`, or `undefined`.
   *  Consulted only when `storedMode === 'per_tool'`. */
  readonly storedScopes: unknown;
  /** The tool name being dispatched. */
  readonly toolName: string;
  /** Process env — pass `process.env` from the caller. The hook reads
   *  `PRIVACY_FORCE_SHIELDED_ENV_VAR`; everything else is ignored. */
  readonly env: NodeJS.ProcessEnv;
}): 'shielded' | 'bypass' {
  // Org-policy override is absolute — it short-circuits before any other
  // resolution so the audit story is simple: "FORCE_SHIELDED was on → no
  // bypass ever fired this turn, end of story".
  if (input.env[PRIVACY_FORCE_SHIELDED_ENV_VAR] === 'true') return 'shielded';
  const mode = isPrivacyMode(input.storedMode)
    ? input.storedMode
    : PRIVACY_MODE_DEFAULT;
  if (mode === 'shielded') return 'shielded';
  if (mode === 'bypass') return 'bypass';
  // per_tool — bypass iff the tool name is in the administrator's whitelist.
  // Tolerant parsing — accept both forms the install flow may produce:
  //   - array of strings (programmatic API write)
  //   - comma- or whitespace-separated string (manual administrator entry
  //     via the install UI, which uses a plain `string` field for
  //     simplicity in Slice 2.5d MVP)
  for (const tool of parseScopes(input.storedScopes)) {
    if (tool === input.toolName) return 'bypass';
  }
  return 'shielded';
}

/** Parse the scope-list config value to a flat tool-name array. Trims
 *  entries and drops empty/non-string items. Idempotent across both
 *  array and string inputs. Exported for the install-service validator. */
export function parseScopes(stored: unknown): readonly string[] {
  if (Array.isArray(stored)) {
    return stored
      .filter((s): s is string => typeof s === 'string')
      .map((s) => s.trim())
      .filter((s) => s.length > 0);
  }
  if (typeof stored === 'string' && stored.length > 0) {
    return stored
      .split(/[\s,]+/)
      .map((s) => s.trim())
      .filter((s) => s.length > 0);
  }
  return [];
}

function isPrivacyMode(v: unknown): v is PrivacyMode {
  return (
    typeof v === 'string' &&
    (PRIVACY_MODE_VALUES as readonly string[]).includes(v)
  );
}
