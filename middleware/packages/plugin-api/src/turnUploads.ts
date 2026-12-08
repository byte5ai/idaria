/**
 * ADR 0415 — `turnUploads@1`: a tool of a plugin reads the bytes of a file a
 * person handed the agent in the conversation of the current turn (a receipt,
 * a signed form), to pass it on to the system the plugin connects.
 *
 * What is readable: uploads a channel adapter stated (ADR 0178) that are bound
 * to the conversation of the turn the tool runs in and were sent by the person
 * that turn answers. Everything else (another conversation, another sender, an
 * expired or released upload, a call outside a turn) is `not_found`, with no
 * hint which of them it was.
 *
 * The bytes are for the plugin's own outbound call. They do not belong in a
 * tool result, a log line, a run context or a memory: nothing a model or an
 * operator view reads. The plugin never sees a storage key.
 *
 * The kernel publishes the service; no plugin provides it. Declare it as
 * `optional_requires` and ask for it with `permissions.turn_uploads` in the
 * manifest (media types, largest size).
 */

/** Service name of the turn uploads (`turnUploads@1`). */
export const TURN_UPLOADS_SERVICE_NAME = 'turnUploads';

/** Largest upload the kernel hands to a plugin, whatever a manifest asks for. */
export const TURN_UPLOAD_MAX_BYTES = 25 * 1024 * 1024;

/** One readable upload. Safe to show to a model: it carries no bytes, no
 *  storage key and no link. */
export interface TurnUpload {
  /** Opaque handle, valid only in this conversation and for this sender. */
  readonly uploadId: string;
  /** The file name the channel stated, without any path part. */
  readonly fileName: string;
  /** The media type the kernel found in the leading bytes; the channel's
   *  statement where the kernel knows no signature for it. */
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

export type TurnUploadReadFailure =
  /** Unknown, foreign, expired, released, or not inside a turn. */
  | 'not_found'
  /** Larger than the manifest's `max_bytes` or {@link TURN_UPLOAD_MAX_BYTES}. */
  | 'too_large'
  /** The media type is not one the manifest declares. */
  | 'media_type_not_declared'
  /** The leading bytes contradict the stated media type. */
  | 'media_type_mismatch'
  /** The plugin's manifest does not declare `permissions.turn_uploads`, or
   *  the turn's agent does not hold the plugin. */
  | 'not_permitted'
  /** The store failed or the instance has none. */
  | 'unavailable';

export type TurnUploadReadResult =
  | {
      readonly ok: true;
      readonly upload: TurnUpload;
      readonly bytes: Uint8Array;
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
  | { readonly ok: false; readonly reason: 'not_found' | 'not_permitted' | 'unavailable' };

export interface TurnUploadsService {
  /** The uploads the current turn's tool may read, newest first. Empty
   *  outside a turn and for a plugin without the declaration. */
  list(): Promise<readonly TurnUpload[]>;
  /** The bytes of one upload. Never throws for a named failure. */
  read(uploadId: string): Promise<TurnUploadReadResult>;
  /**
   * End the instance's copy of an upload. Call it after the file reached its
   * system (`delivered`). An upload that was read and never released ends 14
   * days after the first read. Only for an upload the same turn could read.
   */
  release(uploadId: string, reason: TurnUploadReleaseReason): Promise<TurnUploadReleaseResult>;
}
