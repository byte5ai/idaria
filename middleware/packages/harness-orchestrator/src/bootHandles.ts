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

import { fixedSet, hasOwn } from './fixedBuiltins.js';
import { assertKernelBuilt } from './kernelBuilt.js';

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
 * ADR 0447 rule 3 — the writer of a holder slot: it hands out the writer only
 * for a holder the kernel built, and refuses any other (rule 4).
 */
export type HeldWriter<W> = (holder: object) => W;

/** What a slot returns: the writer, or for a holder slot its {@link HeldWriter}. */
export type SlotWriter<C extends string, H extends string, W> = [C] extends [H] ? HeldWriter<W> : W;

/**
 * The installer of a writer with several consumers: each slot in `consumers`
 * returns the writer once; another name, or a second take, throws.
 *
 * ADR 0447 rule 3 — a slot named in `holders` belongs to an exported class or
 * factory (the holder kind is the value). It returns a {@link HeldWriter}: the
 * holder passes itself on every write, and the writer is handed out only when
 * the kernel built that holder; otherwise it throws `NotKernelBuiltError` and
 * nothing is written.
 */
export function consumerHandles<K extends string, W, H extends K = never>(
  what: string,
  consumers: readonly K[],
  writer: W,
  holders?: { readonly [S in H]: string },
): <C extends K>(consumer: C) => SlotWriter<C, H, W> {
  // Fixed here: a later take gets the same answer whatever happened meanwhile.
  const slots = fixedSet<string>(consumers);
  const taken = fixedSet<string>();
  const holderKinds: Readonly<Record<string, string>> = holders ?? {};
  return <C extends K>(consumer: C): SlotWriter<C, H, W> => {
    if (!slots.has(consumer)) {
      throw new Error(`the ${what} handle has no slot "${String(consumer)}"`);
    }
    if (taken.has(consumer)) {
      throw new Error(`the ${what} handle for "${consumer}" is already taken`);
    }
    taken.add(consumer);
    const holderKind = hasOwn(holderKinds, consumer) ? holderKinds[consumer] : undefined;
    if (holderKind === undefined) return writer as SlotWriter<C, H, W>;
    const held: HeldWriter<W> = (holder) => {
      assertKernelBuilt(holder, holderKind);
      return writer;
    };
    return held as SlotWriter<C, H, W>;
  };
}
