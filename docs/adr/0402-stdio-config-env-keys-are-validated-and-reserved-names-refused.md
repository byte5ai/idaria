# 0402 — stdio config env keys are validated, reserved names are refused

## Status

Accepted

- **Date:** 2026-12-07
- **Deciders:** idaria maintainers (issue #2414, Sweep 5)
- **Supersedes:** none; refines [ADR-0270](0270-stdio-mcp-servers-run-as-their-own-os-user.md)
  (what "the row's config env" may contain) and
  [ADR-0210](0210-mcp-static-headers-are-vault-backed-templates.md) (stdio schemas are no longer
  stored exactly as declared)

## Context and Problem Statement

The config fields of a stdio MCP server (epic #459) become environment variables of the spawned
process (`McpConfigService.getConfigEnv` → `stdioChildEnv`). ADR-0270 gives the child the SDK's
safe base, the locale variables and "the row's config env, nothing else", and ADR-0210 leaves a
stdio schema "as declared". So far only marketplace imports and `{placeholders}` created fields;
#2414 lets an operator declare them by hand in the operator UI. `PUT …/mcp-servers/:id/config`
stored a stdio schema without any check, and did not delete the Vault secret of a field that was
removed. Which keys may a stdio config set, and where is that checked?

## Decision Drivers

- Validation where the write happens (ADR-0054): the UI's check is a convenience, not the rule.
- A config field must not change how the runtime, the dynamic loader or the shell starts the
  server; it configures the server.
- Existing servers must keep working: the stdio shim honours a row's `npm_config_cache`
  (ADR-0270, ADR-0317), and command placeholders such as `{tenant_id}` are exported as variables.
- The operator who writes the command line is trusted (ADR-0211); this is defence in depth, not a
  sandbox.
- A row saved before the check, or imported from a registry, must fail visibly, not start with a
  refused key and not have it dropped silently.

## Considered Options

- **A — Pattern + denylist, checked at save and before every spawn**
- **B — Allowlist of known variables per server**
- **C — No check (status quo)**
- **D — Like A, but matching reserved names case-insensitively everywhere**

## Decision Outcome

Chosen option: **A**, because it accepts every ordinary variable a server reads, refuses the
names that act on the start of the process, and catches old rows at the one place every stdio
start passes.

- **Key rule:** a portable variable name `[A-Za-z_][A-Za-z0-9_]*` (either case, because tools read
  lower-case names such as `npm_config_cache`), or a `{placeholder}` of the command line (those
  fields existed before the check). At most 50 fields, no duplicates, `type` `string`/`number`,
  booleans for `required`/`secret`; a label is cut to 200 characters (registry descriptions can
  be long and the form sends them back).
- **Reserved:** `MCP_STDIO_RESERVED_ENV_KEYS` (`PATH`, `HOME`, `USER`, `LOGNAME`, `SHELL`, `IFS`,
  `ENV`, `BASH_ENV`, `CDPATH`, `NODE_OPTIONS`, `NODE_PATH`, `PYTHONPATH`, `PYTHONHOME`,
  `PYTHONSTARTUP`, `PYTHONINSPECT`, `PYTHONUSERBASE`, `PERL5LIB`, `PERL5OPT`, `PERLLIB`,
  `RUBYLIB`, `RUBYOPT`, `GCONV_PATH`, `GLIBC_TUNABLES`, `OPENSSL_CONF`, `JAVA_TOOL_OPTIONS`,
  `_JAVA_OPTIONS`, `JDK_JAVA_OPTIONS`) and the prefixes `MCP_STDIO_RESERVED_ENV_PREFIXES`
  (`LD_`, `DYLD_`, `BASH_FUNC_`) in `@idaria/orchestrator`. Matched exactly on POSIX, where names
  are case-sensitive and a lower-case `{path}` placeholder is harmless; ignoring case on Windows.
- **Where:** `PUT …/config` refuses before anything is written: **400
  `invalid_mcp_config_schema`** with `code` (`config_schema_invalid`, `config_schema_too_many`,
  `config_key_invalid`, `config_key_reserved`, `config_key_duplicate`) and `key`.
  `stdioChildEnv` refuses a reserved or malformed key again before every spawn and throws with
  the key named; Discover and tool calls report it.
- **Secrets:** a stdio field that is removed or no longer secret has its Vault secret deleted
  (before the schema is written); secret values are stored only for fields declared secret.

### Consequences

- 🟢 **Good:** The operator UI can offer "add a variable" (#2414) on a validated contract.
- 🟢 **Good:** No orphaned Vault secrets for stdio, as for http/sse since #1912.
- 🔴 **Bad:** A server that really needs a reserved variable (for example `PYTHONPATH`) cannot get
  it through its config; it has to set it in its own launcher. A row that already has such a key
  stops connecting after the update until the field is removed (`docs/upgrading.md`).
- 🔴 **Bad:** The list is best effort; a runtime or package manager can read further variables
  (`npm_config_*`, `UV_*`, `PIP_*` are deliberately allowed). It does not replace ADR-0211's trust
  in the operator.
- ⚪ **Neutral:** Marketplace import and the registry fallback still store registry names
  unchecked; the spawn check names the key, the operator removes it in the UI. Checking them at
  import is a follow-up.
- ⚪ **Neutral:** The MCP server list does not yet show which server fails because of a key; the
  reason appears on Discover and in the tool error.

## Pros and Cons of the Options

### A — Pattern + denylist, at save and spawn

- 🟢 Every ordinary variable works; old rows fail with a clear reason.
- 🔴 A denylist is never complete.

### B — Allowlist per server

- 🟢 Closed by construction.
- 🔴 Needs a list per server; manual servers (the case of #2414) have none.

### C — No check

- 🟢 Nothing to maintain.
- 🔴 Any name reaches the process, malformed names fail late, orphaned secrets stay.

### D — Case-insensitive everywhere

- 🟢 One rule on every platform.
- 🔴 Breaks existing POSIX servers with placeholders like `{path}`, `{env}` or `{home}`, whose
  endpoint cannot be edited; they would have to be deleted and recreated.

## More Information

- Code: `middleware/src/services/mcpStdioConfigSchema.ts`, `stdioEnvKeyRefusal` /
  `stdioChildEnv` in `middleware/packages/harness-orchestrator/src/mcp/stdioIsolation.ts`, the
  `PUT …/config` handler in `middleware/src/routes/agentBuilder.ts`.
- Tests: `middleware/test/mcpStdioConfigSchema.test.ts`.
- Related: [ADR-0054](0054-setup-fields-typed-secrets-in-per-plugin-vault-validated-server-side.md),
  [ADR-0139](0139-mcp-operator-targets-outbound-host-rule-and-stdio-switch.md),
  [ADR-0210](0210-mcp-static-headers-are-vault-backed-templates.md),
  [ADR-0211](0211-stdio-mcp-servers-share-the-middleware-trust-domain.md),
  [ADR-0270](0270-stdio-mcp-servers-run-as-their-own-os-user.md),
  [ADR-0317](0317-the-stdio-shim-supervises-the-server-under-the-run-as-user.md).
