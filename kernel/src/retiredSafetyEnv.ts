/**
 * Environment variables of the two safety functions that carried their former
 * names (glossary rename of 2026-12-11: Privacy Shield, fact check), and that
 * are gone.
 *
 * The kernel does not read them and does not alias them. Ignoring one would
 * switch protection off without a sign: a deployment that clamps every plugin
 * to the shielded mode would run without the clamp, and one that enforces the
 * fact check on a fresh install would deliver unchecked answers. So boot is
 * refused with a message naming the variable to set instead.
 *
 * This is the single place in the kernel the retired names are spelled.
 */

/** Retired environment variable → the variable that replaces it. */
export const RETIRED_SAFETY_ENV: ReadonlyMap<string, string> = new Map([
  ['IDARIA_PRIVACY_FORCE_GUARDED', 'IDARIA_PRIVACY_FORCE_SHIELDED'],
  ['VERIFIER_ENABLED', 'FACT_CHECK_ENABLED'],
  ['VERIFIER_MODE', 'FACT_CHECK_MODE'],
  ['VERIFIER_MODEL', 'FACT_CHECK_MODEL'],
  ['VERIFIER_MAX_CLAIMS', 'FACT_CHECK_MAX_CLAIMS'],
  ['VERIFIER_AMOUNT_TOLERANCE', 'FACT_CHECK_AMOUNT_TOLERANCE'],
  ['VERIFIER_MAX_RETRIES', 'FACT_CHECK_MAX_RETRIES'],
  ['VERIFIER_RESAMPLE_ON_BORDERLINE', 'FACT_CHECK_RESAMPLE_ON_BORDERLINE'],
]);

/**
 * One line per retired variable that is still set (`  - OLD: renamed to NEW …`),
 * in the format of the other configuration issues. Empty when none is set. A
 * variable set to the empty string counts as set: it is still in the
 * deployment's configuration and has to be removed there.
 */
export function retiredSafetyEnvIssues(env: Readonly<Record<string, string | undefined>>): string[] {
  const issues: string[] = [];
  for (const [retired, successor] of RETIRED_SAFETY_ENV) {
    if (env[retired] !== undefined) {
      issues.push(
        `  - ${retired}: renamed to ${successor} (see docs/upgrading.md). Set ${successor} and remove ${retired}`,
      );
    }
  }
  return issues;
}
