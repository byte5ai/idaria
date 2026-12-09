/**
 * ADR 0442 rules 12 and 14 — one-time handles for the writers of kernel state.
 *
 * A module that keeps kernel state hands its writer out through an installer
 * instead of exporting it. Each named consumer takes its handle once, when its
 * module loads; a second take of the same slot throws. The package's own
 * consumers load with the package index, the kernel's slot is taken by the
 * kernel at boot, both before any plugin is loaded, so a later caller that
 * reaches the installer through a module path gets an error, not the writer.
 *
 * No state lives here: every installer keeps its own slots.
 */

/** The installer of a writer with one consumer: returns it once, then throws. */
export function oneTimeHandle<W>(what: string, writer: W): () => W {
  let taken = false;
  return () => {
    if (taken) throw new Error(`the ${what} handle is already taken`);
    taken = true;
    return writer;
  };
}

/**
 * The installer of a writer with several consumers: each slot in `consumers`
 * returns the writer once; another name, or a second take, throws.
 */
export function consumerHandles<K extends string, W>(
  what: string,
  consumers: readonly K[],
  writer: W,
): (consumer: K) => W {
  const taken = new Set<string>();
  return (consumer) => {
    if (!consumers.includes(consumer)) {
      throw new Error(`the ${what} handle has no slot "${String(consumer)}"`);
    }
    if (taken.has(consumer)) {
      throw new Error(`the ${what} handle for "${consumer}" is already taken`);
    }
    taken.add(consumer);
    return writer;
  };
}
