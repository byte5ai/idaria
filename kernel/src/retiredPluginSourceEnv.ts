/**
 * Environment variables that named a plugin source by its former word, and
 * that are gone (glossary rename of 2026-12-11).
 *
 * The kernel does not read them and does not alias them. A deployment that
 * still sets the first-boot seed under its old name would silently get the
 * public default source instead of its private one (or a source where it had
 * asked for none), so boot is refused with a message naming the variable to
 * set instead.
 *
 * This is the single place the retired names are spelled.
 */

/** Retired environment variable → the variable that replaces it. */
export const RETIRED_PLUGIN_SOURCE_ENV: ReadonlyMap<string, string> = new Map([
  ['REGISTRY_URLS', 'PLUGIN_SOURCES'],
  ['REGISTRY_FETCH_TIMEOUT_MS', 'PLUGIN_SOURCE_FETCH_TIMEOUT_MS'],
]);

/**
 * One line per retired variable that is still set, in the format of the other
 * configuration issues. Empty when none is set. A variable set to the empty
 * string counts as set: it is still in the deployment's configuration and has
 * to be removed there.
 */
export function retiredPluginSourceEnvIssues(env: Readonly<Record<string, string | undefined>>): string[] {
  const issues: string[] = [];
  for (const [retired, successor] of RETIRED_PLUGIN_SOURCE_ENV) {
    if (env[retired] !== undefined) {
      issues.push(`  - ${retired}: renamed to ${successor} (a plugin registry is called a plugin source). Set ${successor} and remove ${retired}`);
    }
  }
  return issues;
}
