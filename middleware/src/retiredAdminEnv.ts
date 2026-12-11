/**
 * Environment variables that named the administrator by the former word, and
 * that are gone (the glossary rename: the person who runs an instance is the
 * `admin` in code).
 *
 * The kernel does not read them and does not alias them. A deployment that
 * still sets one would silently run on the default (a deployment that had
 * lowered the daily budget of the admin functions would get the full 20,000
 * model calls a day again), so boot is refused with a message naming the
 * variable to set instead.
 *
 * This is the single place the retired names are spelled.
 */

/** Retired environment variable → the variable that replaces it. */
export const RETIRED_ADMIN_ENV: ReadonlyMap<string, string> = new Map([
  ['OPERATOR_TOOLS_DAILY_MODEL_CALLS', 'ADMIN_TOOLS_DAILY_MODEL_CALLS'],
]);

/**
 * One line per retired variable that is still set (`  - OLD: renamed to NEW …`),
 * in the format of the other configuration issues. Empty when none is set. A
 * variable set to the empty string counts as set: it is still in the
 * deployment's configuration and has to be removed there.
 */
export function retiredAdminEnvIssues(env: Readonly<Record<string, string | undefined>>): string[] {
  const issues: string[] = [];
  for (const [retired, successor] of RETIRED_ADMIN_ENV) {
    if (env[retired] !== undefined) {
      issues.push(`  - ${retired}: renamed to ${successor}. Set ${successor} and remove ${retired}`);
    }
  }
  return issues;
}
