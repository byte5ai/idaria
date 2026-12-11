/**
 * Top-level folders of a memory seed directory that are gone.
 *
 * A seed directory is copied into the memory store under `/memories/<folder>/…`.
 * The per-agent private tree was a folder named after the former word for the
 * agent runtime; it is `private` now. A seed directory that still has the old
 * folder would write its files to a tree no agent reads, without a word, so
 * seeding is refused with a message naming the folder to rename.
 *
 * This is the single place in the package the retired folder is spelled.
 */

/** Retired top-level seed folder → the folder that replaces it. */
export const RETIRED_SEED_TREES: ReadonlyMap<string, string> = new Map([['orchestrators', 'private']]);

/** Thrown when a seed directory still has a retired top-level folder. */
export class RetiredSeedTreeError extends Error {
  constructor(
    public readonly seedDir: string,
    public readonly retiredTree: string,
    public readonly successorTree: string,
  ) {
    super(
      `memory seed directory '${seedDir}' still has the folder '${retiredTree}/': the per-agent tree was renamed to ` +
        `'${successorTree}/' (the agent runtime's names, docs/upgrading.md). Rename the folder to '${successorTree}' and boot again`,
    );
    this.name = 'RetiredSeedTreeError';
  }
}

/** Throws {@link RetiredSeedTreeError} for the first retired folder among `topLevelDirectories`. */
export function assertNoRetiredSeedTree(seedDir: string, topLevelDirectories: readonly string[]): void {
  for (const [retired, successor] of RETIRED_SEED_TREES) {
    if (topLevelDirectories.includes(retired)) throw new RetiredSeedTreeError(seedDir, retired, successor);
  }
}
