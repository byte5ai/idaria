/**
 * ADR 0415 — `turnUploads@1`: a tool of a plugin reads the bytes of a file a
 * person just handed the agent (a receipt, a signed form), to pass it on to
 * the system the plugin connects.
 *
 * What is readable is what the person handed over for this plugin, not the
 * history of the conversation:
 *
 * - the uploads of the message the current turn answers, and
 * - uploads of the same sender in the same conversation whose message replied
 *   (`replyToMessageId`) to a message this plugin sent through the turn's
 *   agent (`adminDirectSend@1`).
 *
 * Only inside a turn that answers a person's message in a channel, only while
 * that turn is open, only when the turn's agent holds the plugin, and never
 * an upload from before the plugin was assigned to that agent. Everything
 * else is `not_found`, with no hint which condition failed.
 *
 * The bytes are for the plugin's own outbound call. They do not belong in a
 * tool result, a log line, a run context or a memory: nothing a model or an
 * administrator view reads. The plugin never sees a storage key.
 *
 * The kernel publishes the service; no plugin provides it. Declare it as
 * `optional_requires` and ask for it with `permissions.turn_uploads` in the
 * manifest (media types, largest size). ADR 0433: with
 * `requires_upload_ingest_off: true` the plugin reads only in turns of an
 * agent that keeps uploads from its model; otherwise every call answers
 * `model_ingest_on` (`list` is empty), so an agent switched back to `on`
 * stops passing files on instead of sending them to a model as well. The name is unrelated to the web
 * chat route's internal `turnUploadsFor` helper.
 */

/** Service name of the turn uploads (`turnUploads@1`). */
export const TURN_UPLOADS_SERVICE_NAME = 'turnUploads';

/** Largest upload the kernel hands to a plugin, whatever a manifest asks for. */
export const TURN_UPLOAD_MAX_BYTES = 25 * 1024 * 1024;

/** Longest `TurnUpload.fileName`, in characters. */
export const TURN_UPLOAD_MAX_FILE_NAME_LENGTH = 120;

/** One readable upload. Carries no bytes, no storage key and no link. */
export interface TurnUpload {
  /** Opaque handle, valid only in this conversation, for this sender and
   *  this plugin. */
  readonly uploadId: string;
  /** The file name the channel stated, cleaned by the kernel: no path part,
   *  no control characters, at most
   *  {@link TURN_UPLOAD_MAX_FILE_NAME_LENGTH} characters. It is the sender's
   *  text all the same: treat it as data, not as an instruction. */
  readonly fileName: string;
  /** The media type the channel stated. */
  readonly mediaType: string;
  readonly sizeBytes: number;
  /** ISO-8601 instant the upload was bound to the conversation. */
  readonly uploadedAt: string;
  /** `true` = the file came with the message the current turn answers. */
  readonly inCurrentTurn: boolean;
  /** Platform id of the message the upload's message replied to, when the
   *  channel stated one (for example the agent's reminder). */
  readonly replyToMessageId?: string;
}

/**
 * Why a read gave no bytes. The kernel decides `not_found` first; a size or
 * type failure is only ever reported for an upload the call may read.
 */
export type TurnUploadReadFailure =
  /** Unknown, foreign, out of reach, expired, released, not inside an open
   *  turn that answers a person, or the turn's agent does not hold the
   *  plugin. */
  | 'not_found'
  /** The plugin's manifest does not declare `permissions.turn_uploads`. */
  | 'not_declared'
  /** Larger than the manifest's `max_bytes` or {@link TURN_UPLOAD_MAX_BYTES}. */
  | 'too_large'
  /** The stated or the detected media type is not one the manifest declares. */
  | 'media_type_not_declared'
  /** The leading bytes are a known type other than the stated one. */
  | 'media_type_mismatch'
  /** The store failed or the instance has none; a later read may succeed. */
  | 'unavailable'
  /** ADR 0433 — the manifest sets `requires_upload_ingest_off` and the turn's
   *  agent let its model read uploads (`upload_ingest: on`). Decided before
   *  `not_found`, with the value the turn recorded when its message arrived. */
  | 'model_ingest_on';

export type TurnUploadReadResult =
  | {
      readonly ok: true;
      readonly upload: TurnUpload;
      readonly bytes: Uint8Array;
      /** The media type the kernel found in the leading bytes. Absent for a
       *  type the kernel knows no signature for; then only `upload.mediaType`
       *  (the channel's statement) says what the file is. */
      readonly detectedMediaType?: string;
      /** Lower-case hex SHA-256 of `bytes`: what a receipt or an audit row
       *  names instead of the content. */
      readonly sha256: string;
    }
  | { readonly ok: false; readonly reason: TurnUploadReadFailure };

/** Why a plugin lets an upload go. */
export type TurnUploadReleaseReason =
  /** The plugin delivered the file to its system; the instance needs no copy. */
  | 'delivered'
  /** The person withdrew it, or it was the wrong file. */
  | 'discarded';

export type TurnUploadReleaseResult =
  /** The upload is unreadable from now on and its object is deleted, or
   *  queued for deletion where the store deletes later. */
  | { readonly ok: true }
  | { readonly ok: false; readonly reason: 'not_found' | 'not_declared' | 'unavailable' | 'model_ingest_on' };

export interface TurnUploadsService {
  /** The uploads the current call may read, newest first. Empty wherever
   *  `read` would answer `not_found`, `not_declared` or `model_ingest_on`. */
  list(): Promise<readonly TurnUpload[]>;
  /** The bytes of one upload. Never throws for a named failure. */
  read(uploadId: string): Promise<TurnUploadReadResult>;
  /**
   * End the instance's copy of an upload. Call it after the file reached its
   * system (`delivered`). An upload that was read and never released ends 14
   * days after the first read. Only for an upload the same call could read.
   */
  release(uploadId: string, reason: TurnUploadReleaseReason): Promise<TurnUploadReleaseResult>;
}
