/**
 * Concrete {@link AttachmentReader} factory (#268 sub-problem 2).
 *
 * Builds the byte source the agent runtime uses for attachment auto-ingest +
 * the `read_attachment` tool, over the shared S3/Tigris bucket. The store is
 * duck-typed to just the `getStream` shape so this package never has to
 * import `@aws-sdk` or depend on `@idaria/diagrams` at type level — the
 * kernel passes whatever `tigrisStore` service it has.
 *
 * `readByStorageKey` drains the store's Readable into a Buffer.
 * `readByUrl` uses global `fetch`. Both return `undefined` (never throw) on
 * a missing store or any I/O failure, so the feature is inert when the
 * bucket env is unconfigured.
 */

import { uploadsWithheldFromModel } from './uploadIngest.js';
import type { Readable } from 'node:stream';

import type { AttachmentReader } from './tools/readAttachmentTool.js';
import { guardAttachmentRead } from './audienceFloorGuard.js';
import { randomUUID } from 'node:crypto';

import {
  bindingForRawScope,
  bindingsEqual,
  cleanUploadFileName,
  normaliseMediaType,
  type AttachmentBindingStore,
  type AttachmentScopeBinding,
  type AttachmentUploadFacts,
  type StatedUpload,
} from './attachmentBinding.js';
import { kernelGraphReadView } from './kernelTurnIdentity.js';
import { currentAgentTurn, turnContext } from './turnContext.js';

/** Minimal structural view of the kernel's `tigrisStore` service. */
export interface AttachmentByteStore {
  getStream(key: string): Promise<{
    stream: Readable;
    contentType: string | undefined;
    contentLength: number | undefined;
  }>;
}

async function drainToBuffer(stream: Readable): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array));
  }
  return Buffer.concat(chunks);
}

/** Last path segment of a storage key, used as a best-effort fileName. */
function fileNameFromKey(key: string): string | undefined {
  const seg = key.split('/').pop();
  return seg && seg.length > 0 ? seg : undefined;
}

/**
 * #575 — wrap a reader so every handle redemption passes the audience floor.
 *
 * The check rides with the handle rather than sitting at each call site, which
 * is the point spec §5.2 makes: a storage key outlives the turn that minted it,
 * and a resolution site added later would otherwise silently escape the guard.
 * Wrapping the reader covers `read_attachment`, the agent runtime's own
 * `ingestAttachments`, and anything added next, by construction.
 *
 * A refusal returns `undefined` — the reader's existing "unavailable" contract —
 * rather than throwing, so no caller needs new error handling. That does mean a
 * denial is indistinguishable from "unknown key" *to the model*, and that is
 * deliberate rather than sloppy: a message confirming that the key exists but
 * is off-limits would leak the document's existence to a room that may not know
 * it. The real reason goes to the administrator log, where it is actionable and not
 * a side channel.
 *
 * Inert when no audience source is installed, like every other guard here.
 *
 * ## The second check: the room that MINTED the handle
 *
 * The floor check above answers "may this room redeem a storage handle at all".
 * With a `bindings` store it is joined by "and was this handle minted here" —
 * closing the gap `audienceFloorGuard`'s own header names, where a key issued
 * in a private chat stays redeemable in any room holding `attachment:read`.
 *
 * The binding rides with the handle for the same reason the floor check does:
 * a storage key outlives its turn, so a check placed at a call site holds only
 * until somebody adds the next one.
 *
 * Order matters. The floor is evaluated FIRST, so a room that may not read
 * attachments at all is refused without this ever touching the database — and
 * without a row being written that would bind the handle to a room that was
 * never allowed to see it.
 *
 * `readByUrl` carries no binding: a URL is not a storage key. It only refuses a
 * URL of the instance's own store, at the start and on every redirect hop
 * (ADR-0415), so a link cannot read an upload past its binding.
 */
/** Kernel service naming the URLs of the instance's own object store. */
export const ATTACHMENT_STORE_URLS_SERVICE = 'attachmentStoreUrls';

export interface AttachmentStoreUrls {
  isOwnStoreUrl(url: string): boolean;
  /**
   * ADR-0415 — `true` for a redirect target `readByUrl` must not follow: the
   * own store, or an internal host (the SSRF predicate of the kernel). Absent
   * = only {@link isOwnStoreUrl} is checked on each hop.
   */
  refusesRedirectTo?(url: string): boolean;
}

export interface GuardedReaderOptions {
  /**
   * ADR-0178 / ADR-0415 — `true` for a URL that addresses this instance's own
   * object store (the bucket endpoint). Such a URL reaches an upload past its
   * binding, so `readByUrl` refuses it; the instance's own files are read by
   * storage key, through the binding. Absent = no URL is the store's.
   */
  readonly isOwnStoreUrl?: (url: string) => boolean;
}

export function audienceGuardedAttachmentReader(
  inner: AttachmentReader,
  bindings?: AttachmentBindingStore,
  options: GuardedReaderOptions = {},
): AttachmentReader {
  return {
    async readByStorageKey(storageKey) {
      // ADR-0433 — a turn that keeps uploads from its model reads none, by
      // any key; the refusal is the reader's ordinary "unavailable".
      if (uploadsWithheldFromModel()) {
        console.warn('[harness-agent-runtime] attachment read refused: this turn keeps uploads from its model (ADR-0433)');
        return undefined;
      }
      const refusal = await guardAttachmentRead();
      if (refusal !== undefined) {
        console.warn(`[harness-agent-runtime] attachment read refused by audience floor: ${refusal}`);
        return undefined;
      }
      const bindingRefusal = await enforceScopeBinding(bindings, storageKey);
      if (bindingRefusal !== undefined) {
        console.warn(
          `[harness-agent-runtime] attachment read refused by handle binding: ${bindingRefusal}`,
        );
        return undefined;
      }
      return inner.readByStorageKey(storageKey);
    },
    async readByUrl(url) {
      // ADR-0433 — likewise for a link: on such a turn the reader fetches nothing.
      if (uploadsWithheldFromModel()) {
        console.warn('[harness-agent-runtime] attachment fetch refused: this turn keeps uploads from its model (ADR-0433)');
        return undefined;
      }
      const refusal = await guardAttachmentRead();
      if (refusal !== undefined) {
        console.warn(`[harness-agent-runtime] attachment fetch refused by audience floor: ${refusal}`);
        return undefined;
      }
      if (!isFetchableUrl(url) || options.isOwnStoreUrl?.(url) === true) {
        // A link into the instance's own store would read an upload without
        // its binding (ADR-0178); a non-http URL is nothing a channel hands over.
        console.warn('[harness-agent-runtime] attachment fetch refused: not a channel URL (own object store or not http)');
        return undefined;
      }
      return inner.readByUrl(url);
    },
    ...(bindings
      ? {
          async bindToCurrentChat(storageKey: string, stated?: StatedUpload): Promise<void> {
            // Floor first, as for reads: a room that may not read attachments
            // gets no binding row either.
            const refusal = await guardAttachmentRead();
            if (refusal !== undefined) return;
            const current = bindingForRawScope(turnContext.current()?.sessionScope);
            // No addressable room ⇒ nothing to bind to; the key then stays
            // unreadable, which is the safe side (#1960).
            if (!current) return;
            const upload = stated !== undefined ? uploadFactsForCurrentTurn(current, stated) : undefined;
            // ADR-0433 — the binding stays (plugins read the file through
            // `turnUploads@1`), marked so no model reader takes it: written
            // with the row (no window), and set on a row that existed.
            const withheld = uploadsWithheldFromModel();
            await bindings.bindIfAbsent(storageKey, withheld ? { ...current, withheldFromModels: true } : current, upload);
            if (withheld) await bindings.markWithheldFromModels?.(storageKey);
          },
          async chatHasReadableUpload(sessionScope: string | undefined): Promise<boolean> {
            const room = bindingForRawScope(sessionScope);
            if (!room) return false;
            try {
              return (await bindings.hasReadableBinding?.(room)) ?? false;
            } catch (err) {
              // A store that cannot answer refuses every read by key, so the
              // tools would have nothing to return either.
              console.warn(
                `[harness-agent-runtime] attachment binding lookup failed: ${err instanceof Error ? err.message : String(err)}`,
              );
              return false;
            }
          },
        }
      : {}),
  };
}

/** Kernel service: may the current turn read this storage key (ADR-0178)? */
export const ATTACHMENT_KEY_CHECK_SERVICE = 'attachmentKeyCheck';

export interface AttachmentKeyCheck {
  /**
   * `true` only inside an open agent turn whose kernel-recorded chat
   * is the current scope's, when the audience floor lets this room read
   * attachments and the key is a live upload bound to that chat, and
   * never on a turn that keeps uploads from its model (ADR-0433). For kernel tools that read the
   * object store by a key a model names (`render_diagram`'s brand asset).
   */
  isReadableHere(storageKey: string): Promise<boolean>;
  /**
   * ADR-0433 — `true` on a turn that keeps uploads from its model. A tool
   * whose upload read was refused asks this to tell "withheld" from "not
   * bound here" (no point in asking the user to send the file again).
   */
  uploadsWithheld(): boolean;
}

/** The check of {@link audienceGuardedAttachmentReader}, without the read. */
export function createAttachmentKeyCheck(bindings: AttachmentBindingStore | undefined): AttachmentKeyCheck {
  return {
    uploadsWithheld: () => uploadsWithheldFromModel(),
    async isReadableHere(storageKey) {
      if (typeof storageKey !== 'string' || storageKey === '') return false;
      // ADR-0433 — a turn that keeps uploads from its model reads no upload
      // by key (`render_diagram`'s brand asset included), whatever the
      // binding says: also not one sent while the agent read files.
      if (uploadsWithheldFromModel()) return false;
      // Without a binding store nothing is bound, so nothing is readable here.
      if (!bindings) return false;
      // ADR-0409 — the room is the one the kernel recorded for the open agent
      // turn; a scope a plugin runs code under (`turnContext.run` with another
      // chat) must name the same room, or nothing is read.
      const kernelRoom = bindingForRawScope(
        kernelGraphReadView()?.sessionScope ?? currentAgentTurn()?.identity?.uploadTurn?.sessionScope,
      );
      const scopeRoom = bindingForRawScope(turnContext.current()?.sessionScope);
      if (kernelRoom === undefined || scopeRoom === undefined || !bindingsEqual(kernelRoom, scopeRoom)) return false;
      if ((await guardAttachmentRead()) !== undefined) return false;
      return (await enforceScopeBinding(bindings, storageKey)) === undefined;
    },
  };
}

/**
 * Compare this turn's room against the one the handle was minted in.
 *
 * #1960 (ADR-0178): a binding is written only at minting — when a channel
 * adapter states the upload in the turn it arrived in
 * (`bindToCurrentChat`). A read no longer binds an unbound key to the
 * reader's room: that let the first chat to read a foreign key (an Office
 * report, a diagram, another chat's upload) claim it. An unbound key, or a
 * turn without an addressable room, is refused.
 *
 * @returns an administrator-readable reason to refuse, or `undefined` to allow.
 */
async function enforceScopeBinding(
  bindings: AttachmentBindingStore | undefined,
  storageKey: string,
): Promise<string | undefined> {
  // No store ⇒ not enforced, exactly like an absent audience provider. A
  // deployment that has not opted in must behave as it did before.
  if (!bindings) return undefined;

  // A non-addressable scope identifies no room — `'http-default'` is shared by
  // every unscoped HTTP caller (#445), `teams-unknown` by every Teams activity
  // missing a chat id. No handle is ever bound to one, so nothing is
  // readable from it (#1960; before, the check stood down here).
  const current = bindingForRawScope(turnContext.current()?.sessionScope);
  if (!current) return 'turn has no addressable room to hold attachment bindings';

  try {
    const minted = await bindings.get(storageKey);
    if (!minted) return 'handle was never bound to a chat (not an upload stated by a channel adapter)';
    // ADR-0415 — a released upload (delivered, discarded, past its retention) is gone for every reader.
    if (minted.released === true) return 'upload was released (delivered, discarded or past its retention)';
    // ADR-0433 — sent on a turn of an agent that keeps uploads from its
    // model: no model reader takes it, whichever agent asks.
    if (minted.withheldFromModels === true) return 'upload is withheld from models (ADR-0433)';
    if (bindingsEqual(minted, current)) return undefined;
    // The reason names both rooms for the administrator log. The caller turns this
    // into the reader's ordinary "unavailable", so the model learns nothing
    // about the handle's existence — see the wrapper's header.
    return `handle was minted for ${minted.scopeKind}:${minted.scopeRef}, redeemed from ${current.scopeKind}:${current.scopeRef}`;
  } catch (err) {
    // A store that cannot answer must not read as "unbound". Same asymmetry as
    // the grant store: degrading to "allowed" would execute a read nobody
    // authorised, while degrading to "refused" only withholds one.
    return `binding store unavailable (${err instanceof Error ? err.message : String(err)})`;
  }
}

/**
 * ADR-0415 — the upload facts for a binding written now: only inside a turn
 * the kernel opened for a person in a channel (`AgentTurnIdentity.uploadTurn`)
 * and only when that turn's chat is the room being bound. Anything
 * else binds the room alone, and the upload is not readable through
 * `turnUploads@1`.
 */
function uploadFactsForCurrentTurn(
  room: AttachmentScopeBinding,
  stated: StatedUpload,
): AttachmentUploadFacts | undefined {
  const facts = currentAgentTurn()?.identity?.uploadTurn;
  if (facts === undefined) return undefined;
  const turnRoom = bindingForRawScope(facts.sessionScope);
  if (turnRoom === undefined || !bindingsEqual(turnRoom, room)) return undefined;
  const size = stated.sizeBytes;
  return {
    uploadId: randomUUID(),
    senderPrincipal: facts.senderPrincipal,
    turnKey: facts.turnKey,
    ...(facts.messageId !== undefined ? { messageId: facts.messageId } : {}),
    ...(facts.replyToMessageId !== undefined ? { replyToMessageId: facts.replyToMessageId } : {}),
    ...(facts.channelChatId !== undefined ? { channelChatId: facts.channelChatId } : {}),
    fileName: cleanUploadFileName(stated.fileName),
    mediaType: normaliseMediaType(stated.contentType),
    ...(typeof size === 'number' && Number.isSafeInteger(size) && size >= 0 ? { sizeBytes: size } : {}),
  };
}

/** Only http(s) URLs are fetched. */
function isFetchableUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

/**
 * ADR-0178 — a matcher for URLs that address the object store at `endpoint`
 * (the bucket's S3 endpoint): its host, or a subdomain of it (a
 * virtual-hosted bucket URL), on any port and scheme. Signed links of the
 * store are such URLs, so a link copied from one chat cannot be read in
 * another past the binding. `undefined` endpoint (no S3 store) matches nothing.
 */
export function ownStoreUrlMatcher(endpoint: string | undefined): (url: string) => boolean {
  let host: string | undefined;
  try {
    host = endpoint ? new URL(endpoint).hostname.toLowerCase().replace(/\.+$/, '') : undefined;
  } catch {
    host = undefined;
  }
  if (host === undefined || host === '') return () => false;
  const storeHost = host;
  return (url) => {
    try {
      const candidate = new URL(url).hostname.toLowerCase().replace(/\.+$/, '');
      return candidate === storeHost || candidate.endsWith(`.${storeHost}`);
    } catch {
      return false;
    }
  };
}

/**
 * Construct an {@link AttachmentReader}. When `store` is `undefined`
 * (bucket env not set), `readByStorageKey` always resolves to `undefined`
 * and the feature is inert; `readByUrl` still works via `fetch`.
 *
 * Unguarded on its own — `plugin.ts` wraps it in
 * {@link audienceGuardedAttachmentReader} at the single construction site.
 */
export interface AttachmentReaderOptions {
  /**
   * ADR-0415 — `true` for a redirect target that must not be followed. Every
   * redirect is followed by hand and checked here, so a channel URL cannot
   * bounce `readByUrl` into the instance's own store or an internal host.
   */
  readonly refusesRedirectTo?: (url: string) => boolean;
}

/** Most redirects one `readByUrl` follows. */
export const ATTACHMENT_URL_MAX_REDIRECTS = 5;
const REDIRECT_STATUSES: ReadonlySet<number> = new Set([301, 302, 303, 307, 308]);

/**
 * Fetch `url`, following at most {@link ATTACHMENT_URL_MAX_REDIRECTS}
 * redirects by hand; every target must be http(s) and pass `refuses`.
 * `undefined` for a refused hop, a missing `Location` or too many hops.
 */
async function fetchFollowingCheckedRedirects(
  url: string,
  refuses: (url: string) => boolean,
): Promise<Response | undefined> {
  let current = url;
  for (let hop = 0; hop <= ATTACHMENT_URL_MAX_REDIRECTS; hop++) {
    const res = await fetch(current, { redirect: 'manual' });
    if (!REDIRECT_STATUSES.has(res.status)) return res;
    const location = res.headers.get('location');
    if (location === null) return undefined;
    const next = new URL(location, current).toString();
    if (!isFetchableUrl(next) || refuses(next)) {
      console.warn('[harness-agent-runtime] attachment fetch refused: redirect to a refused target (own object store, internal host or not http)');
      return undefined;
    }
    current = next;
  }
  console.warn('[harness-agent-runtime] attachment fetch refused: too many redirects');
  return undefined;
}

export function createAttachmentReader(
  store: AttachmentByteStore | undefined,
  options: AttachmentReaderOptions = {},
): AttachmentReader {
  const refuses = options.refusesRedirectTo ?? (() => false);
  return {
    async readByStorageKey(storageKey) {
      if (!store) return undefined;
      try {
        const { stream, contentType } = await store.getStream(storageKey);
        const bytes = await drainToBuffer(stream);
        const fileName = fileNameFromKey(storageKey);
        return {
          bytes,
          ...(contentType ? { contentType } : {}),
          ...(fileName ? { fileName } : {}),
        };
      } catch (err) {
        // #1978 — a failed read used to leave no trace at all.
        console.warn(
          `[harness-agent-runtime] attachment read failed for ${storageKey} — ${
            err instanceof Error ? err.message : String(err)
          }`,
        );
        return undefined;
      }
    },
    async readByUrl(url) {
      try {
        const res = await fetchFollowingCheckedRedirects(url, refuses);
        if (res === undefined || !res.ok) return undefined;
        const buf = Buffer.from(await res.arrayBuffer());
        const contentType = res.headers.get('content-type') ?? undefined;
        return { bytes: buf, ...(contentType ? { contentType } : {}) };
      } catch {
        return undefined;
      }
    },
  };
}
