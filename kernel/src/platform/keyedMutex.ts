/**
 * In-process exclusion per key: calls with the same key run one after the
 * other, in arrival order; calls with different keys do not wait on each
 * other. A rejected call does not block the next one.
 *
 * For read-modify-write sequences that span more than the database (a vault
 * key, a registry file, an in-memory registry), where a row lock ends at the
 * commit and the compensation after it would otherwise race the next writer.
 * It holds for one kernel process only.
 */
export type KeyedMutex = <T>(key: string, fn: () => Promise<T>) => Promise<T>;

export function createKeyedMutex(): KeyedMutex {
  const tails = new Map<string, Promise<unknown>>();
  return async <T>(key: string, fn: () => Promise<T>): Promise<T> => {
    const previous = tails.get(key) ?? Promise.resolve();
    const run = previous.then(fn, fn);
    const tail = run.catch(() => undefined);
    tails.set(key, tail);
    try {
      return await run;
    } finally {
      if (tails.get(key) === tail) tails.delete(key);
    }
  };
}
