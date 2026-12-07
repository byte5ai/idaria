import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * The common-password list of the strict password policy (ADR 0396).
 *
 * The list ships as one file of truncated SHA-256 digests, written by
 * `scripts/build-common-passwords.mjs` from a public list of breached
 * passwords. It holds no password text. A candidate is folded by the policy,
 * hashed the same way and looked up; nothing leaves the process.
 *
 * The file is replaceable as a whole: a different source means running the
 * script again. A file with a header and no entries switches the list off. A
 * missing or malformed file is a build fault and stops the boot in strict
 * mode, so a packaging mistake cannot silently remove the check.
 */

/** Bytes of the SHA-256 the list keeps per entry (`format: sha256-64`). */
const DIGEST_BYTES = 8;
const DIGEST_HEX = /^[0-9a-f]{16}$/;
const SUPPORTED_FORMAT = 'sha256-64';

export const COMMON_PASSWORDS_FILE = join(
  dirname(fileURLToPath(import.meta.url)),
  // Not `data/`: middleware/.gitignore ignores that name, and a list that is
  // on disk but not in the commit passes locally and is missing everywhere else.
  'password-lists',
  'common-passwords.sha256-64.txt',
);

export interface CommonPasswords {
  /**
   * Shortest entry the list holds, in code points. A policy whose minimum is
   * lower would have a gap between its minimum and this floor.
   */
  readonly floor: number;
  readonly size: number;
  /** `folded` is the password as `foldPassword` returns it. */
  has(folded: string): boolean;
}

/** A list that knows no password. Tests and the relaxed mode use it. */
export const NO_COMMON_PASSWORDS: CommonPasswords = {
  floor: 0,
  size: 0,
  has: () => false,
};

function digestOf(folded: string): string {
  return createHash('sha256')
    .update(folded, 'utf8')
    .digest()
    .subarray(0, DIGEST_BYTES)
    .toString('hex');
}

/** Build a list from already-folded entries. For tests. */
export function commonPasswordsOf(foldedEntries: readonly string[], floor = 0): CommonPasswords {
  const digests = new Set(foldedEntries.map(digestOf));
  return { floor, size: digests.size, has: (folded) => digests.has(digestOf(folded)) };
}

/** Parse the text of a list file. Throws on anything it does not understand. */
export function parseCommonPasswords(text: string): CommonPasswords {
  const header = new Map<string, string>();
  const digests = new Set<string>();
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (line.length === 0) continue;
    if (line.startsWith('#')) {
      const match = /^#\s*([a-z0-9-]+):\s*(.+)$/.exec(line);
      if (match?.[1] !== undefined && match[2] !== undefined) {
        // A key given twice would let the later line overrule the first.
        if (header.has(match[1])) {
          throw new Error(`common-password list: the header names "${match[1]}" twice`);
        }
        header.set(match[1], match[2]);
      }
      continue;
    }
    if (!DIGEST_HEX.test(line)) {
      throw new Error('common-password list: a line is not a 16-digit lower-case hex digest');
    }
    digests.add(line);
  }
  if (header.get('format') !== SUPPORTED_FORMAT) {
    throw new Error(`common-password list: format must be ${SUPPORTED_FORMAT}`);
  }
  const floor = Number(header.get('floor'));
  const entries = Number(header.get('entries'));
  if (!Number.isInteger(floor) || floor < 1) {
    throw new Error('common-password list: the header names no valid floor');
  }
  if (!Number.isInteger(entries) || entries !== digests.size) {
    throw new Error(
      `common-password list: the header announces ${String(header.get('entries'))} entries, the file holds ${String(digests.size)}`,
    );
  }
  return { floor, size: digests.size, has: (folded) => digests.has(digestOf(folded)) };
}

/** Read the shipped list. Synchronous: it runs once, at boot, on 20 KB. */
export function loadCommonPasswords(file: string = COMMON_PASSWORDS_FILE): CommonPasswords {
  let text: string;
  try {
    text = readFileSync(file, 'utf8');
  } catch (err) {
    throw new Error(
      `common-password list not readable at ${file}: ${err instanceof Error ? err.message : String(err)}`,
      { cause: err },
    );
  }
  return parseCommonPasswords(text);
}
