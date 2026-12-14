/**
 * Environment variables that named the agent runtime, or the core migration
 * series, by the former word for the runtime, and that are gone.
 *
 * The kernel does not read them and does not alias them. A deployment that
 * still sets one would silently run on the defaults (a deployment that pinned
 * a cheaper model would get the frontier class; one that switched per-turn
 * model routing off would get it back), so boot is refused with a message
 * naming the variable to set instead.
 *
 * This is the single place the retired names are spelled.
 */

/** Retired environment variable → the variable that replaces it. */
export const RETIRED_AGENT_RUNTIME_ENV: ReadonlyMap<string, string> = new Map([
  ['ORCHESTRATOR_MODEL', 'AGENT_RUNTIME_MODEL'],
  ['ORCHESTRATOR_MAX_TOKENS', 'AGENT_RUNTIME_MAX_TOKENS'],
  ['ORCHESTRATOR_MODEL_ROUTING', 'AGENT_RUNTIME_MODEL_ROUTING'],
  ['MULTI_ORCH_MIGRATIONS_DIR', 'CORE_MIGRATIONS_DIR'],
]);

/**
 * One line per retired variable that is still set (`  - OLD: renamed to NEW …`),
 * in the format of the other configuration issues. Empty when none is set. A
 * variable set to the empty string counts as set: it is still in the
 * deployment's configuration and has to be removed there.
 */
export function retiredAgentRuntimeEnvIssues(env: Readonly<Record<string, string | undefined>>): string[] {
  const issues: string[] = [];
  for (const [retired, successor] of RETIRED_AGENT_RUNTIME_ENV) {
    if (env[retired] !== undefined) {
      issues.push(
        `  - ${retired}: renamed to ${successor} (the agent runtime's names, docs/upgrading.md). Set ${successor} and remove ${retired}`,
      );
    }
  }
  return issues;
}
