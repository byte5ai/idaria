import { kernelGraphReadView } from './kernelTurnIdentity.js';
import { turnContext } from './turnContext.js';

/**
 * Did the current turn run without the Privacy Shield, or did a tool bypass
 * it (#1507)? Its text can then hold values no shield masked. Read inside the
 * turn's dispatch; no turn context counts as unprotected (fail closed).
 */
export function isCurrentTurnUnprotected(): boolean {
  // #2551 / ADR-0409 — inside an agent turn whose memory the kernel bound,
  // the handle the kernel recorded decides; a handle a plugin put into (or
  // took out of) the scope does not. Outside one, the scope as before.
  const view = kernelGraphReadView();
  const privacy = view !== undefined ? view.privacyHandle : turnContext.current()?.privacyHandle;
  return privacy === undefined || privacy.hasBypassed?.() === true;
}

/**
 * Does the current turn run with a privacy handle, i.e. does the shield mask
 * what reaches its model? A turn without one (no guard, or the subscription
 * CLI, which has no shield) sends everything as it is anyway.
 */
export function currentTurnIsShielded(): boolean {
  // #2551 / ADR-0409 — the kernel's record of the agent turn says whether
  // it is shielded; the scope may add a shield, never lift the turn's.
  return turnContext.current()?.privacyHandle !== undefined || kernelGraphReadView()?.shielded === true;
}
