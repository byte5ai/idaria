import type { MemoryStore } from '@idaria/plugin-api';

/**
 * TRN-13 — a memory store that overwrites a file only while it still holds
 * what the caller read (compare-and-swap). Not part of the `MemoryStore`
 * plugin contract: the Postgres store (`@idaria/memory-postgres`) and the
 * discretion decorator (`LabelledMemoryStore`) implement it, and callers
 * detect it structurally. A read-modify-write through it does not lose a
 * write another kernel instance made in between: the swap fails and the
 * caller reads again.
 */
export interface WriteIfUnchangedMemoryStore {
  /**
   * Overwrite the existing FILE `virtualPath` with `content` when its content
   * is exactly `expected`, in one atomic step. Resolves `false`, writing
   * nothing, when the file is missing or holds anything else.
   */
  writeFileIfUnchanged(virtualPath: string, expected: string, content: string): Promise<boolean>;
}

export function canWriteIfUnchanged(store: MemoryStore): store is MemoryStore & WriteIfUnchangedMemoryStore {
  return typeof (store as Partial<WriteIfUnchangedMemoryStore>).writeFileIfUnchanged === 'function';
}
