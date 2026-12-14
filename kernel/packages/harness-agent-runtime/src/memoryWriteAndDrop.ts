import type { MemoryStore } from '@idaria/plugin-api';

/**
 * ADR 0481 — a memory store that can overwrite one file and delete another
 * in one transaction. Not part of the `MemoryStore` plugin contract: the
 * Postgres store (`@idaria/memory-postgres`) and the discretion decorator
 * (`LabelledMemoryStore`) implement it, and callers detect it structurally.
 */
export interface WriteAndDropMemoryStore {
  /**
   * Overwrite (or create) `virtualPath` with `content` and delete the FILE
   * `dropVirtualPath` when it exists, both or neither. Resolves `true` when
   * a file was dropped.
   */
  writeFileAndDropFile(virtualPath: string, content: string, dropVirtualPath: string): Promise<boolean>;
}

export function canWriteAndDrop(store: MemoryStore): store is MemoryStore & WriteAndDropMemoryStore {
  return typeof (store as Partial<WriteAndDropMemoryStore>).writeFileAndDropFile === 'function';
}

/**
 * Overwrite `virtualPath` and drop the file `dropVirtualPath`: in one
 * transaction where the store can, else as the two writes every caller made
 * before (write, then delete when present).
 */
export async function writeFileAndDropFile(
  store: MemoryStore,
  virtualPath: string,
  content: string,
  dropVirtualPath: string,
): Promise<boolean> {
  if (canWriteAndDrop(store)) {
    return store.writeFileAndDropFile(virtualPath, content, dropVirtualPath);
  }
  await store.writeFile(virtualPath, content);
  if (!(await store.fileExists(dropVirtualPath))) return false;
  await store.delete(dropVirtualPath);
  return true;
}
