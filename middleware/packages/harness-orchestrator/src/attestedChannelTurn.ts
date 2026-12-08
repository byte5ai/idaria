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
 * nothing. A process-wide store, because this package can be loaded twice.
 */

import type { ChatTurnInput } from '@idaria/channel-sdk';

import { processWideStore } from './facilitatorAgent.js';

export interface AttestedChannelTurn {
  readonly sessionScope: string;
  readonly channelKind: string;
  readonly channelUserId: string;
}

const attested = processWideStore<AttestedChannelTurn | null>('idaria.attestedChannelTurn');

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

/** Runs `fn` with `attestation` (`null` clears an inherited one). Kernel code only. */
export function runWithChannelAttestation<T>(attestation: AttestedChannelTurn | null, fn: () => T): T {
  return attested.run(attestation, fn);
}

/** {@link runWithChannelAttestation} around every advance of a generator. */
export async function* runGeneratorWithChannelAttestation<T>(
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
