/**
 * ADR-0415 / ADR-0409 — the kernel's attestation that the turn now starting
 * answers a person in a channel: the room and the channel user, as the
 * kernel accepted them.
 *
 * Only two places attest, both kernel code: the dispatcher (it mints
 * `channelIdentity` from the adapter's authenticated user) and the
 * `chatAgent@1` facade when a CHANNEL plugin states a turn of a channel it
 * holds (the channel is trusted for its own channel, ADR-0302). Every other
 * plugin-stated turn runs with the attestation cleared, so a plugin cannot
 * open a "person turn" of its own making, also not from inside a real one.
 *
 * `uploadTurnFactsOf` records upload facts only when the turn's input matches
 * the attestation; without one there are none and `turnUploads@1` reads
 * nothing. The store is module-private: only the kernel's copy of this
 * module attests or reads an attestation, and only through the boot handle.
 */

import type { ChatTurnInput } from '@idaria/channel-sdk';

import { AsyncLocalStorage } from 'node:async_hooks';

import { consumerHandles } from './bootHandles.js';

export interface AttestedChannelTurn {
  readonly sessionScope: string;
  readonly channelKind: string;
  readonly channelUserId: string;
}

// Module-private on purpose (security review): a store under a global key
// (`Symbol.for`) could be entered by any code in the process, so a plugin
// could attest a person turn of its own making. A second copy of this package
// has its own store, which the kernel's copy never reads (fails closed).
const attested = new AsyncLocalStorage<AttestedChannelTurn | null>();

const nonEmpty = (value: unknown): string | undefined =>
  typeof value === 'string' && value.trim() !== '' ? value : undefined;

/** The attestation `input` would carry: room and channel user, or none. */
export function attestationOf(
  input: Pick<ChatTurnInput, 'sessionScope' | 'channelIdentity'>,
): AttestedChannelTurn | null {
  const sessionScope = nonEmpty(input.sessionScope);
  const channelKind = nonEmpty(input.channelIdentity?.channelKind);
  const channelUserId = nonEmpty(input.channelIdentity?.channelUserId);
  if (sessionScope === undefined || channelKind === undefined || channelUserId === undefined) return null;
  return Object.freeze({ sessionScope, channelKind, channelUserId });
}

/** The attestation of the turn being started around the current call, if any. */
export function currentAttestedChannelTurn(): AttestedChannelTurn | undefined {
  return attested.getStore() ?? undefined;
}

/** Does `input` match the current attestation exactly? */
export function matchesAttestedChannelTurn(
  input: Pick<ChatTurnInput, 'sessionScope' | 'channelIdentity'>,
): boolean {
  const current = currentAttestedChannelTurn();
  const stated = attestationOf(input);
  return (
    current !== undefined &&
    stated !== null &&
    current.sessionScope === stated.sessionScope &&
    current.channelKind === stated.channelKind &&
    current.channelUserId === stated.channelUserId
  );
}

/** Runs work with an attestation (`null` clears an inherited one). */
export interface ChannelAttestationRunners {
  run<T>(attestation: AttestedChannelTurn | null, fn: () => T): T;
  /** {@link ChannelAttestationRunners.run} around every advance of a generator. */
  runGenerator<T>(attestation: AttestedChannelTurn | null, make: () => AsyncGenerator<T>): AsyncGenerator<T>;
}

async function* runGeneratorAttested<T>(
  attestation: AttestedChannelTurn | null,
  make: () => AsyncGenerator<T>,
): AsyncGenerator<T> {
  const inner = attested.run(attestation, make);
  let done = false;
  try {
    for (;;) {
      const step = await attested.run(attestation, () => inner.next());
      if (step.done) {
        done = true;
        return step.value;
      }
      yield step.value;
    }
  } finally {
    if (!done) await attested.run(attestation, () => inner.return(undefined));
  }
}

/**
 * #2716 / ADR 0442 — the attester. Slots: the channel dispatcher
 * (`dispatcher`) and the `chatAgent@1` facade's origin guard (`originGuard`)
 * take theirs when their modules load; `kernel` is the kernel's boot slot,
 * closed at boot. A second take throws. Not in the package index.
 */
export const installChannelAttestation = consumerHandles<
  'dispatcher' | 'kernel' | 'originGuard',
  ChannelAttestationRunners,
  'dispatcher' | 'originGuard'
>(
  'channel attestation',
  ['dispatcher', 'kernel', 'originGuard'],
  {
    run: (attestation, fn) => attested.run(attestation, fn),
    runGenerator: runGeneratorAttested,
  },
  { dispatcher: 'channel dispatcher', originGuard: 'origin guard' },
);
