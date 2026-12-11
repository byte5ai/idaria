import { isIP } from 'node:net';

import { loadCommonPasswords, type CommonPasswords } from './commonPasswords.js';

/**
 * The one rule for local passwords (ADR 0396). Every place that sets a
 * password applies it: the first-run wizard, the admin create and reset
 * routes (a reset of your own row included) and the environment bootstrap of
 * the first admin. Sign-in applies only the maximum and never refuses a
 * stored password for being weak; it reports one (see
 * `LocalPasswordProvider`).
 *
 * Two modes:
 *
 *   - `relaxed`: 8 characters or more. For development stacks.
 *   - `strict`: 15 characters or more, not a known common password, not a
 *     repeating pattern, and long enough without the words that describe the
 *     account or the instance. The default wherever `NODE_ENV` is not
 *     `development`.
 *
 * No composition rules and no expiry in either mode.
 *
 * What is counted and compared is the password's significant text
 * (`significantText`): invisible characters and padding white space add no
 * length in either mode.
 *
 * Units. The MINIMUM counts Unicode code points after NFC, so a letter typed
 * as base plus combining mark counts once (and never more than the code
 * points typed, see `passwordLength`). The MAXIMUM counts UTF-16 code
 * units of the password as sent, the unit sign-in has always counted in: it
 * bounds the cost of one argon2 run, and a setter that counted differently
 * could store a password sign-in then refuses whatever is typed. A password
 * within the maximum is also within it in code points.
 *
 * The password is hashed as sent. Normalisation is used for counting and
 * comparing only, so hashes stored before this rule keep verifying.
 *
 * Setters check BEFORE they hash or write, so a refused password changes
 * neither the stored hash nor the session version.
 */

/** Shortest password the relaxed mode accepts. */
export const RELAXED_MIN_PASSWORD_LENGTH = 8;

/**
 * Shortest password the strict mode accepts: local accounts have no second
 * factor (owner decision of 2026-12-07, ADR 0396).
 */
export const STRICT_MIN_PASSWORD_LENGTH = 15;

/**
 * Longest password anyone may set or sign in with, in UTF-16 code units.
 * argon2's pre-hash is linear in the input and the JSON body limit is 10 MB,
 * so an unbounded password would be an unbounded cost per sign-in attempt.
 */
export const MAX_PASSWORD_LENGTH = 1024;

/**
 * A context word shorter than this is ignored: it would match by accident
 * (a display name `Ann Lee` must not take `lee` out of `leeway`).
 */
export const MIN_CONTEXT_WORD_LENGTH = 4;

/**
 * Bounds on what one check reads from the account: the display name is free
 * text of any length, and every word costs one pass over the password.
 */
const MAX_SUBJECT_TEXT_LENGTH = 320;
const MAX_CONTEXT_WORDS = 32;

/** The product name is a context word on every instance. */
const PRODUCT_WORDS: readonly string[] = ['idaria'];

export type PasswordPolicyMode = 'strict' | 'relaxed';

/** Whether the mode was set (`AUTH_PASSWORD_POLICY`) or follows `NODE_ENV`. */
export type PasswordPolicyModeSource = 'setting' | 'node_env';

export type PasswordPolicyViolation =
  | 'too_short'
  | 'too_long'
  | 'common'
  | 'contains_identifier';

/** The account a password is for. Its words do not count towards the length. */
export interface PasswordSubject {
  email?: string;
  displayName?: string;
}

export interface PasswordPolicy {
  readonly mode: PasswordPolicyMode;
  readonly modeSource: PasswordPolicyModeSource;
  /** Code points after NFC. */
  readonly minLength: number;
  /** UTF-16 code units. */
  readonly maxLength: number;
  /** Entries of the common-password list this policy compares with; 0 in relaxed mode. */
  readonly commonPasswordCount: number;
  /** Why `password` is refused for `subject`, or `null` when a setter may store it. */
  check(password: string, subject?: PasswordSubject): PasswordPolicyViolation | null;
}

/**
 * The mode of this process. An explicit setting wins. Without one, only
 * `NODE_ENV=development` is relaxed: an unset or unknown `NODE_ENV` is not a
 * development stack.
 */
export function resolvePasswordPolicyMode(input: {
  configured?: PasswordPolicyMode | undefined;
  nodeEnv?: string | undefined;
}): { mode: PasswordPolicyMode; source: PasswordPolicyModeSource } {
  if (input.configured !== undefined) return { mode: input.configured, source: 'setting' };
  return { mode: input.nodeEnv === 'development' ? 'relaxed' : 'strict', source: 'node_env' };
}

/**
 * The part of a password that counts. Padding nobody has to guess adds no
 * strength, so it is taken out before anything is counted or compared:
 *
 *   - lone surrogates: ill-formed text, and the hash sees every one of them
 *     as the same replacement character;
 *   - default-ignorable code points: zero-width characters, variation
 *     selectors and the like, which cannot be seen;
 *   - white space: a run counts as one space, and none at either end.
 *
 * A passphrase keeps its single spaces. The password itself is stored and
 * verified exactly as sent; this form exists for the checks only.
 */
export function significantText(password: string): string {
  return password
    .replace(/[\uD800-\uDFFF]/gu, '')
    .replace(/\p{Default_Ignorable_Code_Point}/gu, '')
    .replace(/\s+/gu, ' ')
    .trim();
}

/**
 * The form passwords and words are compared in: the significant text, in
 * NFC, case-folded (upper then lower case, so `ß` and `SS` meet), NFC again.
 * The same NFC the length is counted in.
 * `scripts/build-common-passwords.mjs` folds the list the same way.
 */
export function foldPassword(value: string): string {
  return significantText(value).normalize('NFC').toUpperCase().toLowerCase().normalize('NFC');
}

/**
 * The length the minimum is compared with: the Unicode code points of the
 * significant text after NFC, or before NFC when that is fewer. NFC usually
 * shortens (base plus combining mark becomes one character), but a few
 * characters are excluded from composition and NFC splits them in two
 * (U+0958 and its neighbours, some Hebrew presentation forms). Normalising
 * must never make a password count as longer than what was typed.
 */
export function passwordLength(password: string): number {
  const text = significantText(password);
  return Math.min(codePoints(text), codePoints(text.normalize('NFC')));
}

function codePoints(value: string): number {
  let count = 0;
  for (const _ of value) count += 1;
  return count;
}

/** True when `value` is one shorter unit written two or more times. */
export function isRepeatedUnit(value: string): boolean {
  if (value.length < 2) return false;
  return (value + value).indexOf(value, 1) < value.length;
}

/** How many characters before or after a repetition still leave it one. */
const MAX_REPETITION_AFFIX = 2;

/**
 * True when `folded` is a repeated unit, alone or with up to two characters
 * in front or behind: `aaaaaaaaaaaaaab` and `passwordpassword1` pad a short
 * secret to the minimum just as `passwordpassword` does.
 */
export function isRepetitive(folded: string): boolean {
  const chars = [...folded];
  for (let affix = 0; affix <= MAX_REPETITION_AFFIX; affix += 1) {
    if (isRepeatedUnit(chars.slice(0, chars.length - affix).join(''))) return true;
    if (affix > 0 && isRepeatedUnit(chars.slice(affix).join(''))) return true;
  }
  return false;
}

/** Words of a host name: the name itself and its labels, without the last one. */
function hostWords(host: string): string[] {
  const name = host.replace(/^\[|\]$/g, '');
  if (name.length === 0) return [];
  if (isIP(name) !== 0) return [name];
  const labels = name.split('.').filter((label) => label.length > 0);
  // The last label of a dotted name is its top-level domain ("com", "net"):
  // a word of the public internet, not of this account or instance.
  return [name, ...(labels.length > 1 ? labels.slice(0, -1) : [])];
}

function emailWords(email: string): string[] {
  const at = email.lastIndexOf('@');
  if (at < 0) return [email];
  const local = email.slice(0, at);
  return [email, local, ...local.split(/[._+-]+/), ...hostWords(email.slice(at + 1))];
}

/** The host name of a base URL, or `undefined` when it is not a URL. */
export function instanceHostOf(publicBaseUrl: string | undefined): string | undefined {
  if (publicBaseUrl === undefined) return undefined;
  try {
    const host = new URL(publicBaseUrl).hostname;
    return host.length > 0 ? host : undefined;
  } catch {
    return undefined;
  }
}

/** Fold, drop the short ones, longest first so a whole address goes before its parts. */
function usableWords(words: readonly string[]): string[] {
  const folded = new Set<string>();
  for (const word of words) {
    const value = foldPassword(word.trim());
    if (codePoints(value) >= MIN_CONTEXT_WORD_LENGTH) folded.add(value);
    if (folded.size >= MAX_CONTEXT_WORDS) break;
  }
  return [...folded].sort((a, b) => b.length - a.length);
}

function subjectWords(subject: PasswordSubject | undefined): string[] {
  // NFC before splitting, and marks stay inside words: a name typed with
  // combining accents, or in a script that writes vowels as marks, is one
  // word and not a row of fragments.
  const email = (subject?.email?.slice(0, MAX_SUBJECT_TEXT_LENGTH) ?? '').normalize('NFC');
  const displayName = (subject?.displayName?.slice(0, MAX_SUBJECT_TEXT_LENGTH) ?? '').normalize(
    'NFC',
  );
  return [
    ...(email.length > 0 ? emailWords(email) : []),
    ...(displayName.length > 0 ? displayName.split(/[^\p{L}\p{M}\p{N}]+/u) : []),
  ];
}

/** `folded` with every occurrence of every word removed, until none is left. */
function withoutWords(folded: string, words: readonly string[]): string {
  let rest = folded;
  for (;;) {
    let next = rest;
    for (const word of words) next = next.split(word).join('');
    if (next === rest) return rest;
    rest = next;
  }
}

export interface PasswordPolicyOptions {
  mode: PasswordPolicyMode;
  modeSource?: PasswordPolicyModeSource;
  /** The common-password list. Required in strict mode so it cannot be forgotten. */
  commonPasswords?: CommonPasswords;
  /** Host name the instance is reached under (from `PUBLIC_BASE_URL`). */
  instanceHost?: string | undefined;
}

export function createPasswordPolicy(options: PasswordPolicyOptions): PasswordPolicy {
  const { mode } = options;
  const modeSource = options.modeSource ?? 'setting';
  if (mode === 'relaxed') {
    return {
      mode,
      modeSource,
      minLength: RELAXED_MIN_PASSWORD_LENGTH,
      maxLength: MAX_PASSWORD_LENGTH,
      commonPasswordCount: 0,
      check: (password) => lengthViolation(password, RELAXED_MIN_PASSWORD_LENGTH),
    };
  }

  const common = options.commonPasswords;
  if (common === undefined) {
    throw new Error('the strict password policy needs the common-password list');
  }
  const minLength = STRICT_MIN_PASSWORD_LENGTH;
  if (common.floor > minLength) {
    // Entries between the minimum and the floor would be missing unnoticed.
    throw new Error(
      `the common-password list starts at ${String(common.floor)} characters, above the minimum of ${String(minLength)}; rebuild it with scripts/build-common-passwords.mjs`,
    );
  }
  const instanceWords = [...PRODUCT_WORDS, ...hostWords(options.instanceHost ?? '')];

  return {
    mode,
    modeSource,
    minLength,
    maxLength: MAX_PASSWORD_LENGTH,
    commonPasswordCount: common.size,
    check(password, subject) {
      const length = lengthViolation(password, minLength);
      if (length !== null) return length;
      const folded = foldPassword(password);
      if (common.has(folded) || isRepetitive(folded)) return 'common';
      const words = usableWords([...instanceWords, ...subjectWords(subject)]);
      // Words anyone can guess from the account or the instance add no
      // strength: what is left without them has to carry the minimum.
      // Counted as the length rule counts: the password's length less what
      // the words took, so folding cannot make the rest look longer.
      const removed = codePoints(folded) - codePoints(withoutWords(folded, words));
      if (passwordLength(password) - removed < minLength) return 'contains_identifier';
      return null;
    },
  };
}

/** The maximum first: nothing normalises or scans a password that is over it. */
function lengthViolation(password: string, minLength: number): PasswordPolicyViolation | null {
  if (password.length > MAX_PASSWORD_LENGTH) return 'too_long';
  if (passwordLength(password) < minLength) return 'too_short';
  return null;
}

/** The relaxed policy. For tests and development wiring. */
export function relaxedPasswordPolicy(): PasswordPolicy {
  return createPasswordPolicy({ mode: 'relaxed' });
}

let strictDefault: PasswordPolicy | undefined;

/**
 * What a router uses when no policy is wired: strict, with the shipped
 * list and no instance host. A forgotten wiring is therefore never weaker
 * than production.
 */
export function defaultPasswordPolicy(): PasswordPolicy {
  strictDefault ??= createPasswordPolicy({
    mode: 'strict',
    modeSource: 'node_env',
    commonPasswords: loadCommonPasswords(),
  });
  return strictDefault;
}

/** What an authenticated administrator may read about the active policy. */
export interface PasswordPolicyDescription {
  mode: PasswordPolicyMode;
  mode_source: PasswordPolicyModeSource;
  min_length: number;
  max_length: number;
  /**
   * Entries of the common-password list in use. 0 in relaxed mode, and 0 in
   * strict mode means the list was shipped empty: "strict" then promises
   * less than it reads.
   */
  common_passwords: number;
}

export function describePasswordPolicy(policy: PasswordPolicy): PasswordPolicyDescription {
  return {
    mode: policy.mode,
    mode_source: policy.modeSource,
    min_length: policy.minLength,
    max_length: policy.maxLength,
    common_passwords: policy.commonPasswordCount,
  };
}

/** What a form needs before anyone is signed in: the two lengths, not the mode. */
export interface PasswordLengthLimits {
  min_length: number;
  max_length: number;
}

export function passwordLengthLimits(policy: PasswordPolicy): PasswordLengthLimits {
  return { min_length: policy.minLength, max_length: policy.maxLength };
}

/** One administrator-readable sentence per violation, for logs and API messages. */
export function describePasswordViolation(
  violation: PasswordPolicyViolation,
  policy: Pick<PasswordPolicy, 'minLength' | 'maxLength'>,
): string {
  switch (violation) {
    case 'too_short':
      return `the password must be at least ${String(policy.minLength)} characters long`;
    case 'too_long':
      return `the password may be at most ${String(policy.maxLength)} characters long`;
    case 'common':
      return 'the password is a commonly used password or a repeating pattern';
    case 'contains_identifier':
      return `the password is too short without the e-mail address, the name and the product or host name: those parts do not count towards the ${String(policy.minLength)} characters`;
  }
}
