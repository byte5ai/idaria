import { loadCommonPasswords, type CommonPasswords } from './commonPasswords.js';
import {
  createPasswordPolicy,
  instanceHostOf,
  resolvePasswordPolicyMode,
  type PasswordPolicy,
  type PasswordPolicyMode,
} from './passwordPolicy.js';

/**
 * Resolve the password policy of this process at boot and say which one it
 * is (ADR 0396).
 *
 * Strict loads the shipped common-password list; a missing or malformed
 * list throws, and the boot stops there. Relaxed is announced as a warning
 * on every boot: it is meant for development stacks, and a deployment that
 * ended up in it (a compose file that still pins `NODE_ENV=development`)
 * must not do so silently. The same fact is on the authenticated
 * `GET /api/v1/admin/auth/password-policy`, where the admin UI reads it.
 */
export function createBootPasswordPolicy(input: {
  /** `AUTH_PASSWORD_POLICY`, when set. */
  configured?: PasswordPolicyMode | undefined;
  nodeEnv?: string | undefined;
  /** `PUBLIC_BASE_URL`: its host name is a context word. */
  publicBaseUrl?: string | undefined;
  log: (msg: string) => void;
  warn: (msg: string) => void;
  /** Tests inject a list; production reads the shipped file. */
  loadList?: () => CommonPasswords;
}): PasswordPolicy {
  const { mode, source } = resolvePasswordPolicyMode({
    configured: input.configured,
    nodeEnv: input.nodeEnv,
  });
  const why =
    source === 'setting'
      ? `AUTH_PASSWORD_POLICY=${mode}`
      : `NODE_ENV=${input.nodeEnv ?? '(unset)'}, AUTH_PASSWORD_POLICY unset`;

  if (mode === 'relaxed') {
    const policy = createPasswordPolicy({ mode, modeSource: source });
    input.warn(
      `[auth] WARNING: password policy is RELAXED (${why}): local passwords need only ${String(policy.minLength)} characters and are not compared with the common-password list. This is meant for development stacks. For a deployment set AUTH_PASSWORD_POLICY=strict or run with NODE_ENV=production.`,
    );
    return policy;
  }

  const commonPasswords = (input.loadList ?? loadCommonPasswords)();
  const policy = createPasswordPolicy({
    mode,
    modeSource: source,
    commonPasswords,
    instanceHost: instanceHostOf(input.publicBaseUrl),
  });
  input.log(
    `[auth] password policy: strict (${why}): at least ${String(policy.minLength)} characters, ${String(commonPasswords.size)} common passwords refused`,
  );
  if (commonPasswords.size === 0) {
    // A header-only file is a valid way to switch the list off, and must not
    // pass for the shipped one.
    input.warn(
      '[auth] WARNING: the common-password list is empty: the strict password policy checks length, repetition and context words only. Restore src/auth/password-lists/common-passwords.sha256-64.txt (scripts/build-common-passwords.mjs).',
    );
  }
  return policy;
}
