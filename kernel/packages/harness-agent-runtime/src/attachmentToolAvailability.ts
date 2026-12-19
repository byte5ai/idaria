import { turnContext } from './turnContext.js';

/**
 * Can this turn read a stored upload? `read_attachment` and
 * `transcribe_recording` read uploads by storage key, and a key is readable
 * only when it is bound to the turn's chat (ADR-0178). So they are offered on
 * a turn that states its own uploads, and on a turn whose chat already holds
 * a readable upload (an earlier file can be read again). A channel that never
 * hands the kernel a stored file is never offered them: a tool the turn
 * cannot use made the model ask for a re-upload or name file types the
 * channel does not read. Constant for the turn, as `isAvailable` requires;
 * outside a turn it is `false`.
 */
export function turnMayCarryUploads(): boolean {
  const turn = turnContext.current();
  return (turn?.turnUploadKeys?.size ?? 0) > 0 || turn?.chatHasStoredUpload === true;
}
