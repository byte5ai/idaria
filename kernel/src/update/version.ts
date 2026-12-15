import { readFileSync } from 'node:fs';

import { parseVersion } from './semver.js';

/**
 * The running build's identity (#432, slice 1).
 *
 * Source of truth is the `build-version` file the Dockerfile writes into the
 * image from the `IDARIA_VERSION` build argument. The environment variable of
 * the same name is only the fallback where that file does not exist: Compose
 * loads `kernel/.env` into the container, so a line there replaces the image's
 * `ENV` and would name a version that is not the one running.
 *
 * `kernel/package.json` is deliberately NOT a fallback: it has read `0.2.0`
 * since long before the current release series (v0.74.0 at the time of
 * writing), so falling back to it does not degrade to "less precise" — it
 * degrades to *confidently wrong*, which is worse than admitting the build is
 * unstamped. `web-ui/app/_lib/appVersion.ts` had exactly
 * that bug and printed `0.2.0` on the help page of every release.
 *
 * The `source` discriminator is what lets callers behave correctly instead of
 * guessing from the string:
 *   - `release`  — a semver tag; version comparison against GitHub is meaningful
 *   - `floating` — `latest` / `edge` / `sha-<short>`; the container tracks a
 *                  moving tag, so "newer release available" is undecidable
 *   - `unknown`  — unstamped build (local `npm start`, or an image built
 *                  without the build arg)
 */

export type VersionSource = 'release' | 'floating' | 'unknown';

export interface AppVersion {
  /** Raw tag as stamped, e.g. `v0.74.0` / `edge`. `unknown` when unstamped. */
  readonly version: string;
  readonly source: VersionSource;
}

export const UNKNOWN_VERSION = 'unknown';

/** `/app/build-version` in the image; absent in a source checkout. */
const BUILD_VERSION_FILE = new URL('../../build-version', import.meta.url);

/** The stamp baked into the image, or `undefined` when there is no such file.
 *  An image built without the build argument has an empty file. */
export function readBuildStamp(file: URL | string = BUILD_VERSION_FILE): string | undefined {
  try {
    return readFileSync(file, 'utf8');
  } catch {
    return undefined;
  }
}

/** Resolve the running build's version. An existing stamp decides alone, even
 *  an empty one; the environment counts only without it. Both are injectable
 *  so tests never mutate `process.env`. */
export function resolveAppVersion(
  env: Readonly<Record<string, string | undefined>> = process.env,
  buildStamp: string | undefined = readBuildStamp(),
): AppVersion {
  const raw = (buildStamp ?? env['IDARIA_VERSION'])?.trim();
  if (raw === undefined || raw.length === 0) {
    return { version: UNKNOWN_VERSION, source: 'unknown' };
  }
  return {
    version: raw,
    source: parseVersion(raw) === null ? 'floating' : 'release',
  };
}
