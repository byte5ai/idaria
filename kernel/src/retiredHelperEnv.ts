/**
 * ADR 0462 — environment variables that named a helper by its former word,
 * and that are gone.
 *
 * The kernel does not read them and does not alias them. A deployment that
 * still sets one would silently run its helpers on the defaults (a deployment
 * that pinned a cheaper helper model would get the frontier class), so boot is
 * refused with a message naming the variable to set instead.
 *
 * This is the single place the retired names are spelled.
 */

/** Retired environment variable → the variable that replaces it. */
export const RETIRED_HELPER_ENV: ReadonlyMap<string, string> = new Map([
  ['SUB_AGENT_MODEL', 'HELPER_MODEL'],
  ['SUB_AGENT_MAX_TOKENS', 'HELPER_MAX_TOKENS'],
  ['SUB_AGENT_MAX_ITERATIONS', 'HELPER_MAX_ITERATIONS'],
  ['SUB_AGENT_EFFORT', 'HELPER_EFFORT'],
  ['LONG_RUNNING_SUBAGENT_TOOLS', 'LONG_RUNNING_HELPER_TOOLS'],
]);

/**
 * One line per retired variable that is still set (`  - OLD: renamed to NEW …`),
 * in the format of the other configuration issues. Empty when none is set. A
 * variable set to the empty string counts as set: it is still in the
 * deployment's configuration and has to be removed there.
 */
export function retiredHelperEnvIssues(env: Readonly<Record<string, string | undefined>>): string[] {
  const issues: string[] = [];
  for (const [retired, successor] of RETIRED_HELPER_ENV) {
    if (env[retired] !== undefined) {
      issues.push(`  - ${retired}: renamed to ${successor} (ADR 0462). Set ${successor} and remove ${retired}`);
    }
  }
  return issues;
}
