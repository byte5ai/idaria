/**
 * #2414 — the config schema an administrator saves for a stdio MCP server. Its
 * fields become environment variables of the spawned process
 * (`McpConfigService.getConfigEnv`), so the route checks them before they are
 * stored: shape, name, duplicates and the reserved names of
 * `stdioEnvKeyRefusal`. http/sse schemas are derived from placeholders
 * (`reconcileConfigSchema`) and do not pass through here.
 */
import { stdioEnvKeyRefusal } from '@idaria/orchestrator';
import type { McpConfigField } from '@idaria/orchestrator';

/** A portable environment variable name (POSIX, either case). */
export const STDIO_ENV_KEY_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/;
export const STDIO_CONFIG_MAX_FIELDS = 50;
const MAX_KEY_LENGTH = 128;
const MAX_LABEL_LENGTH = 200;

export interface StdioSchemaRefusal {
  readonly code:
    | 'config_schema_invalid'
    | 'config_schema_too_many'
    | 'config_key_invalid'
    | 'config_key_reserved'
    | 'config_key_duplicate';
  readonly message: string;
  readonly key?: string;
}

export function isStdioSchemaRefusal(
  value: McpConfigField[] | StdioSchemaRefusal,
): value is StdioSchemaRefusal {
  return !Array.isArray(value);
}

/** `{name}` placeholders of a stdio command line; they keep their own names. */
function commandPlaceholders(endpoint: string | null): Set<string> {
  const keys = new Set<string>();
  for (const m of (endpoint ?? '').matchAll(/\{([^}]+)\}/g)) keys.add(m[1]!);
  return keys;
}

/**
 * #2906 — why a STORED stdio config key cannot be handed to the child, or
 * `null`: a key must be a variable name ({@link STDIO_ENV_KEY_PATTERN}) or a
 * `{placeholder}` of the row's command line, as on save, and not be refused by
 * `stdioEnvKeyRefusal`. A row saved before the save check can hold others.
 */
export function storedStdioEnvKeyRefusal(key: string, endpoint: string | null): 'invalid' | 'reserved' | null {
  const named = STDIO_ENV_KEY_PATTERN.test(key) || commandPlaceholders(endpoint).has(key);
  if (!named) return 'invalid';
  return stdioEnvKeyRefusal(key);
}

function fieldOf(raw: unknown): McpConfigField | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const f = raw as Record<string, unknown>;
  if (typeof f.key !== 'string') return undefined;
  const label = f.label === undefined || f.label === null ? f.key : f.label;
  const type = f.type === undefined ? 'string' : f.type;
  if (typeof label !== 'string') return undefined;
  if (type !== 'string' && type !== 'number') return undefined;
  if (f.required !== undefined && typeof f.required !== 'boolean') return undefined;
  if (f.secret !== undefined && typeof f.secret !== 'boolean') return undefined;
  return {
    key: f.key,
    // A registry description can be long; the form sends it back on every save.
    label: label.slice(0, MAX_LABEL_LENGTH),
    type,
    required: f.required === true,
    secret: f.secret === true,
  };
}

/**
 * The posted schema as stored fields, or why it is refused. A key is an
 * environment variable name, or a `{placeholder}` of the command line (those
 * existed before the check and keep working); no key may be reserved.
 */
export function validateStdioConfigSchema(
  raw: readonly unknown[],
  endpoint: string | null,
): McpConfigField[] | StdioSchemaRefusal {
  if (raw.length > STDIO_CONFIG_MAX_FIELDS) {
    return {
      code: 'config_schema_too_many',
      message: `a stdio server has at most ${String(STDIO_CONFIG_MAX_FIELDS)} config fields`,
    };
  }
  const placeholders = commandPlaceholders(endpoint);
  const seen = new Set<string>();
  const out: McpConfigField[] = [];
  for (const item of raw) {
    const field = fieldOf(item);
    if (!field) {
      const key = (item as { key?: unknown } | null)?.key;
      return {
        code: 'config_schema_invalid',
        message: 'a config field could not be read',
        ...(typeof key === 'string' ? { key: key.slice(0, MAX_KEY_LENGTH) } : {}),
      };
    }
    const { key } = field;
    const named = STDIO_ENV_KEY_PATTERN.test(key) || placeholders.has(key);
    const refusal = stdioEnvKeyRefusal(key);
    if (!named || key.length > MAX_KEY_LENGTH || refusal === 'invalid') {
      return {
        code: 'config_key_invalid',
        message: 'a config key is not an environment variable name',
        key: key.slice(0, MAX_KEY_LENGTH),
      };
    }
    if (refusal === 'reserved') {
      return { code: 'config_key_reserved', message: 'this environment variable cannot be set by a server config', key };
    }
    if (seen.has(key)) {
      return { code: 'config_key_duplicate', message: 'a config key is listed twice', key };
    }
    seen.add(key);
    out.push(field);
  }
  return out;
}

/**
 * Secret fields of the stored schema whose Vault value is no longer needed:
 * the field is gone, or it is no longer marked secret.
 */
export function droppedStdioSecretKeys(
  stored: readonly McpConfigField[],
  next: readonly McpConfigField[],
): string[] {
  const nextByKey = new Map(next.map((f) => [f.key, f]));
  return stored.filter((f) => f.secret && nextByKey.get(f.key)?.secret !== true).map((f) => f.key);
}
