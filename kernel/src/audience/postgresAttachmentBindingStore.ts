/**
 * #575 — durable handle→room bindings (migration 0036).
 *
 * The contract lives in `harness-agent-runtime/src/attachmentBinding.ts`; this
 * is the Postgres side, built the same way as `PostgresGrantStore` and for the
 * same reasons:
 *
 *  - **It does not own the pool.** Injected, never closed. Issue #665 was one
 *    subsystem calling `close()` on a pool ~40 others shared.
 *  - **It is allowed to throw.** The caller turns a failure into a refusal.
 *    Swallowing a database error and reporting "no binding" would silently
 *    unbind every handle in the deployment, and the failure would be
 *    indistinguishable from the ordinary un-bound case — the same trap the
 *    grant store's header describes.
 *
 * ## `bindIfAbsent` must not overwrite
 *
 * The write is `ON CONFLICT DO NOTHING`, and that single clause is the security
 * property. An `UPSERT` would let a wider room re-bind a handle to itself and
 * then read it — the exact leak the binding exists to prevent, reintroduced by
 * a one-word change. It is also what makes a concurrent first sighting safe:
 * two turns racing on the same key leave exactly one row, and the loser's room
 * is compared against the winner's rather than replacing it.
 */

import type { Transaction } from '../platform/transaction.js';
import type { Pool } from 'pg';

import { PLUGIN_READ_RETENTION_DAYS } from '../turnUploads/service.js';

import type {
  AttachmentBindingStore,
  AttachmentScopeBinding,
  AttachmentUploadFacts,
} from '@idaria/orchestrator';

/**
 * ADR-0415 — `chat_upload_retention_days` as the kernel reads it (1–365), or
 * `null` when unset. Asked on every `get` (the kernel caches the setting for
 * a minute), so a binding past a retention is unreadable without waiting for
 * the next sweep.
 */
export type ChatUploadRetention = () => Promise<number | null>;

/**
 * A binding store whose rows can be deleted. Kernel-only: an upload that is
 * deleted with its chat or its person takes its binding with it.
 */
export interface RemovableAttachmentBindings {
  /** Deletes the binding of `storageKey`; a key without one is not an error. */
  remove(storageKey: string): Promise<void>;
}

export class PostgresAttachmentBindingStore implements AttachmentBindingStore, RemovableAttachmentBindings {
  constructor(
    private readonly pool: Pool,
    private readonly chatRetentionDays: ChatUploadRetention = () => Promise.resolve(null),
  ) {}

  async get(storageKey: string): Promise<AttachmentScopeBinding | undefined> {
    // Released, or past a retention the sweep has not reached yet:
    // `PLUGIN_READ_RETENTION_DAYS` after a plugin's first read, and `chat_upload_retention_days` after
    // the binding (ADR-0415). ADR-0433 — and the mark "withheld from models".
    const result = await this.pool.query<{ scope_kind: string; scope_ref: string; released: boolean; withheld_from_models: boolean }>(
      `SELECT scope_kind, scope_ref, withheld_from_models,
              (released_at IS NOT NULL
               OR (first_plugin_read_at IS NOT NULL AND first_plugin_read_at <= now() - make_interval(days => $3::int))
               OR ($2::int IS NOT NULL AND bound_at <= now() - make_interval(days => $2::int))) AS released
         FROM attachment_scope_bindings WHERE storage_key = $1`,
      [storageKey, await this.chatRetentionDays(), PLUGIN_READ_RETENTION_DAYS],
    );
    const row = result.rows[0];
    if (!row) return undefined;
    return {
      scopeKind: row.scope_kind,
      scopeRef: row.scope_ref,
      ...(row.released ? { released: true } : {}),
      ...(row.withheld_from_models === true ? { withheldFromModels: true as const } : {}),
    };
  }

  /** The same liveness as {@link get}, for any key of the room. */
  async hasReadableBinding(room: AttachmentScopeBinding): Promise<boolean> {
    const result = await this.pool.query(
      `SELECT 1
         FROM attachment_scope_bindings
        WHERE scope_kind = $1 AND scope_ref = $2
          AND released_at IS NULL
          AND withheld_from_models = FALSE
          AND (first_plugin_read_at IS NULL OR first_plugin_read_at > now() - make_interval(days => $4::int))
          AND ($3::int IS NULL OR bound_at > now() - make_interval(days => $3::int))
        LIMIT 1`,
      [room.scopeKind, room.scopeRef, await this.chatRetentionDays(), PLUGIN_READ_RETENTION_DAYS],
    );
    return result.rows.length > 0;
  }

  async remove(storageKey: string): Promise<void> {
    await this.pool.query(`DELETE FROM attachment_scope_bindings WHERE storage_key = $1`, [storageKey]);
  }

  /** ADR-0433 — only ever sets the mark. */
  async markWithheldFromModels(storageKey: string): Promise<void> {
    await this.pool.query(
      `UPDATE attachment_scope_bindings SET withheld_from_models = TRUE
        WHERE storage_key = $1 AND withheld_from_models = FALSE`,
      [storageKey],
    );
  }

  async bindIfAbsent(
    storageKey: string,
    binding: AttachmentScopeBinding,
    upload?: AttachmentUploadFacts,
    tx?: Transaction,
  ): Promise<void> {
    // ADR-0415 — the upload facts go in with the row or not at all: a second
    // sighting (a quoted file, a re-entry) neither re-binds nor re-attributes.
    // ADR 0482 — with `tx` the row joins the caller's step.
    await (tx?.db ?? this.pool).query(
      `INSERT INTO attachment_scope_bindings
         (storage_key, scope_kind, scope_ref, upload_id, sender_principal, turn_key,
          message_id, reply_to_message_id, channel_chat_id, file_name, media_type, size_bytes,
          withheld_from_models)
       VALUES ($1, $2, $3, $4::uuid, $5, $6, $7, $8, $9, $10, $11, $12, $13)
       ON CONFLICT (storage_key) DO NOTHING`,
      [
        storageKey,
        binding.scopeKind,
        binding.scopeRef,
        upload?.uploadId ?? null,
        upload?.senderPrincipal ?? null,
        upload?.turnKey ?? null,
        upload?.messageId ?? null,
        upload?.replyToMessageId ?? null,
        upload?.channelChatId ?? null,
        upload?.fileName ?? null,
        upload?.mediaType ?? null,
        upload?.sizeBytes ?? null,
        binding.withheldFromModels === true,
      ],
    );
  }
}

/**
 * #1960 (ADR-0178) — the same pins without Postgres (dev, single-instance
 * desktop). Lives for the process lifetime: after a restart no upload is
 * readable again until a channel states it anew, which is the safe side.
 * ADR-0415: it keeps no upload facts; `turnUploads@1` answers `unavailable`
 * without Postgres.
 */
export class InMemoryAttachmentBindingStore implements AttachmentBindingStore, RemovableAttachmentBindings {
  readonly #bindings = new Map<string, AttachmentScopeBinding>();

  get(storageKey: string): Promise<AttachmentScopeBinding | undefined> {
    return Promise.resolve(this.#bindings.get(storageKey));
  }

  bindIfAbsent(storageKey: string, binding: AttachmentScopeBinding): Promise<void> {
    if (!this.#bindings.has(storageKey)) {
      this.#bindings.set(storageKey, {
        scopeKind: binding.scopeKind,
        scopeRef: binding.scopeRef,
        // ADR-0433 — the mark is written with the binding, as in Postgres.
        ...(binding.withheldFromModels === true ? { withheldFromModels: true as const } : {}),
      });
    }
    return Promise.resolve();
  }

  hasReadableBinding(room: AttachmentScopeBinding): Promise<boolean> {
    for (const binding of this.#bindings.values()) {
      if (
        binding.scopeKind === room.scopeKind &&
        binding.scopeRef === room.scopeRef &&
        binding.released !== true &&
        binding.withheldFromModels !== true
      ) {
        return Promise.resolve(true);
      }
    }
    return Promise.resolve(false);
  }

  remove(storageKey: string): Promise<void> {
    this.#bindings.delete(storageKey);
    return Promise.resolve();
  }

  /** ADR-0433 — only ever sets the mark. */
  markWithheldFromModels(storageKey: string): Promise<void> {
    const current = this.#bindings.get(storageKey);
    if (current !== undefined) this.#bindings.set(storageKey, { ...current, withheldFromModels: true });
    return Promise.resolve();
  }
}
