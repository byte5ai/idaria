/**
 * #575 — bind an attachment handle to the room that minted it.
 *
 * Guard 3 (`audienceFloorGuard.guardAttachmentRead`) checks the floor at
 * **redemption**: may this room redeem a storage handle at all. What it could
 * not check was the floor at **minting**, and its own header says so. The gap:
 * a storage key issued in a private chat is just a string, and a string can be
 * pasted into a group chat that happens to hold `attachment:read`.
 *
 * This module closes it. The rule is deliberately simple, because a rule about
 * who may read a document has to be explainable:
 *
 *   **A handle is redeemable only in the room it was minted in.**
 *
 * ## Why the room is a `ScopeId` and never a raw scope string
 *
 * `turnContext.sessionScope` carries its own warning: it is "NOT safe as a key
 * on its own", because `resolveScope` hands every unscoped HTTP turn the
 * literal `'http-default'`. That was the live cross-user hole in #445, and
 * `teams-unknown` was the same hole in a second place.
 *
 * Keying a security binding on that string would not merely fail to restrict —
 * it would declare every unrelated caller to be *the same room*, which is worse
 * than no binding at all because it reads as enforcement. So the scope is
 * parsed into `ScopeId` and only **addressable** scopes are bound. A
 * non-addressable scope disables the check rather than approximating it.
 *
 * ## First sighting is the minting
 *
 * The binding is written the first time a key is resolved, which is the ingest
 * of the turn the file arrived on — the agent runtime resolves storage keys off
 * the inbound turn before anything else can. Writing at first sighting rather
 * than at an explicit "mint" hook means the binding cannot be bypassed by a
 * resolution path somebody adds later, which is the same argument that put the
 * floor check on the reader instead of on its call sites.
 */

import {
  formatSessionScope,
  isAddressableScope,
  parseSessionScope,
  type ScopeId,
} from '@idaria/channel-sdk';

import type { StepTransaction } from './registry/transaction.js';

/** The room a handle belongs to, as stored. */
export interface AttachmentScopeBinding {
  readonly scopeKind: string;
  readonly scopeRef: string;
  /**
   * ADR-0415 — the instance's copy ended (a plugin released it, or a
   * retention swept it). Set only by {@link AttachmentBindingStore.get}; a
   * released handle is unreadable for every reader.
   */
  readonly released?: boolean;
  /** ADR-0433 — arrived on a turn whose agent keeps uploads from its model:
   *  every kernel reader for a model refuses it, for every agent. */
  readonly withheldFromModels?: true;
}

/**
 * ADR-0415 — what the binding records about an upload a channel adapter
 * stated in a turn that answers a person: the opaque handle a plugin sees,
 * who sent it, with which message and in which kernel turn, and what the
 * channel said the file is. Taken from the kernel's record of the turn
 * (`AgentTurnIdentity.uploadTurn`), never from a plugin-visible scope.
 */
export interface AttachmentUploadFacts {
  readonly uploadId: string;
  readonly senderPrincipal: string;
  readonly turnKey: string;
  readonly messageId?: string;
  readonly replyToMessageId?: string;
  /** The channel-native chat id the message came in. */
  readonly channelChatId?: string;
  /** Cleaned by {@link cleanUploadFileName}. */
  readonly fileName: string;
  readonly mediaType: string;
  readonly sizeBytes?: number;
}

/** What a channel adapter stated about an upload (`StoredTurnAttachment`). */
export interface StatedUpload {
  readonly fileName: string;
  readonly contentType: string;
  readonly sizeBytes?: number;
}

/** Longest file name the binding keeps (`TURN_UPLOAD_MAX_FILE_NAME_LENGTH`). */
export const UPLOAD_FILE_NAME_MAX_LENGTH = 120;

/**
 * ADR-0415 — the sender's file name as the kernel keeps it: no path part, no
 * control or format characters (bidi overrides), trimmed, at most
 * {@link UPLOAD_FILE_NAME_MAX_LENGTH} characters. It stays the sender's text.
 */
export function cleanUploadFileName(raw: string): string {
  const lastPart = raw.split(/[/\\]/).pop() ?? '';
  const cleaned = Array.from(lastPart.replace(/[\p{Cc}\p{Cf}]/gu, '').trim())
    .slice(0, UPLOAD_FILE_NAME_MAX_LENGTH)
    .join('')
    .trim();
  return cleaned === '' || cleaned === '.' || cleaned === '..' ? 'upload' : cleaned;
}

/** A media type as the binding keeps it: lower case, without parameters. */
export function normaliseMediaType(raw: string): string {
  const base = raw.split(';')[0]?.trim().toLowerCase() ?? '';
  return /^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+$/.test(base) ? base : 'application/octet-stream';
}

/**
 * Durable storage for handle→room bindings.
 *
 * Like `GrantStore`, an implementation that **cannot answer must throw**: the
 * caller turns that into a refusal. Returning "no binding" on a database error
 * would silently unbind every handle in the deployment, and the failure would
 * look exactly like the ordinary un-bound case.
 */
export interface AttachmentBindingStore {
  /** The room this key was minted in, or `undefined` if never bound. */
  get(storageKey: string): Promise<AttachmentScopeBinding | undefined>;
  /**
   * Record the minting room. MUST NOT overwrite an existing row — the first
   * sighting is the minting, and a later write would let a wider room re-bind a
   * handle to itself and then read it. ADR-0415: `upload` is written with the
   * row and only with it (a quoted file is not bound again). ADR 0482 — with
   * `tx` the row joins the caller's step (the web-chat upload commits it with
   * its ledger row).
   */
  bindIfAbsent(
    storageKey: string,
    binding: AttachmentScopeBinding,
    upload?: AttachmentUploadFacts,
    tx?: StepTransaction,
  ): Promise<void>;
  /**
   * ADR-0433 — mark the key withheld from models. Only ever narrows: the mark
   * is never removed, also when the key was bound earlier on a turn that read
   * it.
   */
  markWithheldFromModels?(storageKey: string): Promise<void>;
  /**
   * `true` when the room holds at least one binding a model reader would be
   * served: not released, not past a retention, not withheld from models.
   * Decides whether a turn is offered the tools that read an upload by key.
   * Absent: the store cannot tell, which counts as "none".
   */
  hasReadableBinding?(room: AttachmentScopeBinding): Promise<boolean>;
}

/**
 * The binding for a scope, or `undefined` when the scope cannot identify a room.
 *
 * Exported for the tests that pin the `unscoped` / `system` exclusions, since
 * those are the cases where a wrong answer is invisible.
 */
export function bindingForScope(scope: ScopeId): AttachmentScopeBinding | undefined {
  if (!isAddressableScope(scope)) return undefined;
  return { scopeKind: scope.kind, scopeRef: formatSessionScope(scope) };
}

/** Same, from the raw turn-context string. */
export function bindingForRawScope(raw: string | undefined): AttachmentScopeBinding | undefined {
  return bindingForScope(parseSessionScope(raw));
}

export function bindingsEqual(
  a: AttachmentScopeBinding,
  b: AttachmentScopeBinding,
): boolean {
  // Kind AND reference: `formatSessionScope` renders a chat scope as
  // its bare chat id, which could itself be the string `personal:x`.
  // Comparing references alone would let two different kinds of room look
  // like one.
  return a.scopeKind === b.scopeKind && a.scopeRef === b.scopeRef;
}
