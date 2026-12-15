// Issue #437 — administrator-facing webhook admin routes, registered by createConductorRouter
// BEFORE its '/:slug' catch-all (split out of routes.ts purely for file size, same
// convention as templateRoutes.ts). Covers both inbound endpoints (the
// `/api/hooks/:endpointId` unauthenticated route reads them) and outbound
// subscriptions (the run-lifecycle dispatcher reads them). A created/rotated secret
// is returned to the caller EXACTLY ONCE — never again, and never in a list/get
// response — mirroring the GitHub App secret UX this store is modeled on.
//
// Issue #1707 added three things to every mutation here:
//   - an `admin_audit` row (`deps.auditWebhookChange`). Creating, rotating, disabling
//     and deleting these objects decides what may start a workflow run and where run
//     data goes; none of it was recorded before. ADR 0482: the row commits in the
//     same transaction as the change it describes, so an audit-write failure rolls
//     the change back and the request fails. Vault keys are no part of that
//     transaction: a new secret is written before the step and removed again when
//     the step fails; a deleted object's keys are removed after the commit.
//   - `GET /webhooks/posture` — the kill switch and the hardening windows, so the
//     admin UI can SHOW that inbound webhooks are off instead of leaving the admin
//     to infer it from senders that silently see success.
//   - the subscription payload scope (`includeContext`), the opt-in that decides
//     whether a delivery carries the run's step results at all.
//
// #1706 — every id-bearing route here answers 404 for an id with no row behind
// it, including the status/delete writes that used to report 204 for an endpoint
// that does not exist. The subscription param is named ':subscriptionId' (not
// ':id') so `createConductorRouter`'s uuid guard can cover it without also
// catching the slug-shaped ':id' of the template routes on the same router.

import type { Request, Response, Router } from 'express';

import type { JsonObject } from '@idaria/conductor-core';
import { auditActorFromRequest } from '../auth/adminAuditLog.js';
import type { WebhookAuditChange } from '../auth/adminAuditLog.js';
import { signedInEmail, signedInSub } from '../auth/signedInUser.js';
import type { ConductorRouterDeps } from './routes.js';
import { runConductorStep } from './governanceAudit.js';
import type { Transaction } from '../platform/transaction.js';
import { WebhookSecretRestoreFailedError, type ConductorWebhookEndpoint } from './webhookEndpointStore.js';
import { CONDUCTOR_WEBHOOK_EVENTS, isConductorWebhookEvent } from './webhookEvents.js';

/**
 * #1707 — the administrator-visible state of the webhook surface, served verbatim by
 * `GET /webhooks/posture`. A real type rather than a bag of JSON (review finding):
 * `wireConductor` builds the literal and the admin UI mirrors the same shape, and an
 * untyped `JsonObject` in between let the two drift silently.
 *
 * `configured: false` means this server has no Conductor wiring at all (no Postgres),
 * which is also "webhooks are off" — for a different reason than the kill switch.
 */
export interface ConductorWebhookPosture {
  configured: boolean;
  inboundEnabled: boolean;
  requireTimestamp?: boolean;
  timestampToleranceSeconds?: number;
  secretGraceSeconds?: number;
  maxInboundDeliveriesPerMinute?: number;
  payloadRetentionDays?: number;
  deliveryRetentionDays?: number;
  contextOptIn?: boolean;
}

function errMsg(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function asObject(v: unknown): JsonObject {
  return typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as JsonObject) : {};
}

function paramStr(v: string | string[] | undefined): string {
  if (typeof v === 'string') return v;
  if (Array.isArray(v)) return v[0] ?? '';
  return '';
}

/**
 * Load the row a mutation targets, answering 404 when it is gone. `undefined` means
 * this helper has already answered and the caller must just return.
 *
 * Used by the two rotate routes. The routes that change a row read it inside their
 * step instead (ADR 0482), under a lock, and answer the same 404. Deliberately NOT a
 * load-mutate-audit wrapper: what each route reads, writes and records differs, and
 * flattening that into one generic helper hides the part worth reading.
 *
 * No `.catch` anywhere near it: a failed read must surface as a 500 before anything
 * is mutated, never degrade into "the row does not exist".
 */
async function loadOr404<T>(res: Response, load: () => Promise<T | null>, missing: string): Promise<T | undefined> {
  const row = await load();
  if (row) return row;
  res.status(404).json({ code: 'conductor.not_found', message: missing });
  return undefined;
}

/** A `?flag=true` query parameter. Only the literal `true` counts — a query value is
 *  caller-controlled and can be an array or a nested object, and none of those shapes
 *  may be read as an opt-in to the immediate (outage-causing) rotation. */
function queryFlag(req: Request, name: string): boolean {
  return req.query[name] === 'true';
}

/** Review finding (issue #437): the admin UI must display the inbound endpoint URL
 *  it can actually reach — computed here from the kernel's own configured base
 *  URL, never from the browser's origin. `baseUrl` absent (no config wired) omits the
 *  field rather than guessing; the admin UI falls back to a relative path in that case. */
function withInboundUrl(endpoint: ConductorWebhookEndpoint, baseUrl: string | undefined): ConductorWebhookEndpoint & { inboundUrl?: string } {
  return baseUrl ? { ...endpoint, inboundUrl: `${baseUrl.replace(/\/+$/, '')}/api/hooks/${endpoint.endpointId}` } : endpoint;
}

export function registerWebhookRoutes(router: Router, deps: ConductorRouterDeps): void {
  /** #1707 — one audit write, inside the step of the change it describes (ADR 0482):
   *  a failed write rolls that change back and the request answers 500.
   *
   *  `actor` reaches the free-text `admin_audit.actor_email`: the e-mail, like
   *  `auditGroupChange` — an Entra `sub` is a guid, unreadable to the administrator who has
   *  to answer "who disabled this?". Handlers read it before they change anything.
   *  `createdBy` stays the SUB: the existing values of that column are subs. */
  const auditInStep = async (
    req: Request,
    actor: string,
    entry: WebhookAuditChange,
    tx: Transaction | undefined,
  ): Promise<void> => {
    if (!deps.auditWebhookChange) return;
    // #775 lesson — the sub is an email under local auth and must never land in the
    // uuid `admin_audit.actor_id`; the uuid rides separately when the session has one.
    const actorUserId = auditActorFromRequest(req).id;
    await deps.auditWebhookChange(
      {
        ...entry,
        actor,
        ...(actorUserId === undefined ? {} : { actorUserId }),
      },
      tx,
    );
  };

  /** The one change here that is not in Postgres: a subscription's secret rotation
   *  writes only the vault. Its audit row follows it and cannot undo it, so a failed
   *  write is logged loudly instead of turning a done rotation into an error. */
  const auditAfterVaultChange = async (req: Request, actor: string, entry: WebhookAuditChange): Promise<void> => {
    try {
      await auditInStep(req, actor, entry, undefined);
    } catch (err) {
      console.error('[conductor] webhook audit write failed:', err);
    }
  };

  /** The 404 of a step that found its row gone (the step returned `null`); same body as `loadOr404`. */
  const notFound = (res: Response, missing: string): void => {
    res.status(404).json({ code: 'conductor.not_found', message: missing });
  };

  // ── posture (issue #1707) ─────────────────────────────────────────────────

  /**
   * The administrator-visible state of the webhook surface: is the inbound route live at
   * all, and which hardening windows are in force. Reported even when the stores are
   * absent — "webhooks are off" is exactly the answer this route exists to give, and
   * a 503 here would be indistinguishable from the kill switch being on.
   */
  router.get('/webhooks/posture', (_req: Request, res: Response): void => {
    res.json({
      posture: deps.webhookPosture ?? { inboundEnabled: false, configured: false },
    });
  });

  // ── inbound endpoints ─────────────────────────────────────────────────────

  router.get('/webhooks/endpoints', async (_req: Request, res: Response): Promise<void> => {
    if (!deps.webhookEndpoints) {
      res.status(503).json({ code: 'conductor.webhooks_unavailable', message: 'webhooks are not wired' });
      return;
    }
    try {
      const endpoints = await deps.webhookEndpoints.list();
      res.json({ endpoints: endpoints.map((ep) => withInboundUrl(ep, deps.webhookInboundBaseUrl)) });
    } catch (err) {
      res.status(500).json({ code: 'conductor.webhook_endpoints_failed', message: errMsg(err) });
    }
  });

  router.post('/webhooks/endpoints', async (req: Request, res: Response): Promise<void> => {
    const actor = signedInEmail(req);
    const creator = signedInSub(req);
    if (!deps.webhookEndpoints) {
      res.status(503).json({ code: 'conductor.webhooks_unavailable', message: 'webhooks are not wired' });
      return;
    }
    const body = asObject(req.body);
    const eventId = typeof body.eventId === 'string' ? body.eventId.trim() : '';
    if (!eventId) {
      res.status(400).json({ code: 'conductor.invalid_input', message: 'eventId is required' });
      return;
    }
    try {
      const { endpoint, secret } = await deps.webhookEndpoints.create(
        {
          eventId,
          description: typeof body.description === 'string' ? body.description : null,
          createdBy: creator,
        },
        // ADR 0482 — the row and its audit row in one step; the store removes the
        // already-written secret again when the step fails.
        (insertRow) =>
          runConductorStep(deps, async (tx) => {
            const created = await insertRow(tx);
            // `after` carries the routing decision (which event this endpoint can emit),
            // never the secret that was just minted.
            await auditInStep(req, actor, { kind: 'endpoint', change: 'create', id: created.endpointId, after: { eventId, enabled: created.enabled } }, tx);
            return created;
          }),
      );
      // secret is returned ONCE — the administrator must copy it now.
      res.status(201).json({ endpoint: withInboundUrl(endpoint, deps.webhookInboundBaseUrl), secret });
    } catch (err) {
      res.status(500).json({ code: 'conductor.webhook_endpoint_create_failed', message: errMsg(err) });
    }
  });

  /**
   * Rotate with a grace window (issue #1707). `deps.webhookSecretGraceMs` keeps the
   * superseded secret valid for that long, so the sender can be reconfigured without
   * an outage — before this, the old secret 401'd on the very next request.
   *
   * `?immediate=true` opts out and cuts over instantly, which is the right answer for
   * the one case that needs it: rotating BECAUSE the secret leaked. The store then
   * deletes the old key rather than storing it, so a leaked secret is not parked in
   * the vault for the length of the grace.
   */
  router.post('/webhooks/endpoints/:endpointId/rotate-secret', async (req: Request, res: Response): Promise<void> => {
    const actor = signedInEmail(req);
    if (!deps.webhookEndpoints) {
      res.status(503).json({ code: 'conductor.webhooks_unavailable', message: 'webhooks are not wired' });
      return;
    }
    const endpointId = paramStr(req.params.endpointId);
    const graceMs = queryFlag(req, 'immediate') ? 0 : (deps.webhookSecretGraceMs ?? 0);
    try {
      if (!(await loadOr404(res, () => deps.webhookEndpoints!.get(endpointId), 'endpoint not found'))) return;
      // ADR 0482 — the audit row is written inside the rotation's lock transaction,
      // before the current secret is swapped: a failed write leaves the old secret
      // in place and the deadline unchanged.
      const secret = await deps.webhookEndpoints.rotateSecret(endpointId, graceMs, (tx, previousSecretValidUntil) =>
        auditInStep(req, actor, {
          kind: 'endpoint',
          change: 'rotate_secret',
          id: endpointId,
          after: { graceSeconds: Math.round(graceMs / 1000), previousSecretValidUntil },
        }, tx),
      );
      const updated = await deps.webhookEndpoints.get(endpointId).catch(() => null);
      res.json({ secret, previousSecretValidUntil: updated?.secretPreviousUntil ?? null });
    } catch (err) {
      // Not a plain failed rotation: the old secret may be gone although nothing was
      // rotated, and only another rotation gives the sender a secret that verifies.
      const code = err instanceof WebhookSecretRestoreFailedError
        ? 'conductor.webhook_rotate_restore_failed'
        : 'conductor.webhook_rotate_failed';
      res.status(500).json({ code, message: errMsg(err) });
    }
  });

  router.post('/webhooks/endpoints/:endpointId/status', async (req: Request, res: Response): Promise<void> => {
    const actor = signedInEmail(req);
    if (!deps.webhookEndpoints) {
      res.status(503).json({ code: 'conductor.webhooks_unavailable', message: 'webhooks are not wired' });
      return;
    }
    const enabled = asObject(req.body).enabled;
    if (typeof enabled !== 'boolean') {
      res.status(400).json({ code: 'conductor.invalid_input', message: 'enabled must be a boolean' });
      return;
    }
    const endpointId = paramStr(req.params.endpointId);
    try {
      // Read before the write (#1707 review finding): an unknown id used to answer
      // 204 and still write an audit row, so the trail claimed a state change that
      // never happened.
      // ADR 0482 — read (locked), change and audit row in one step.
      const store = deps.webhookEndpoints;
      const before = await runConductorStep(deps, async (tx) => {
        const row = await store.get(endpointId, tx);
        if (!row) return null;
        await store.setEnabled(endpointId, enabled, tx);
        await auditInStep(req, actor, {
          kind: 'endpoint',
          change: 'status',
          id: endpointId,
          before: { enabled: row.enabled },
          after: { enabled },
        }, tx);
        return row;
      });
      if (!before) {
        notFound(res, 'endpoint not found');
        return;
      }
      res.status(204).end();
    } catch (err) {
      res.status(500).json({ code: 'conductor.webhook_status_failed', message: errMsg(err) });
    }
  });

  router.delete('/webhooks/endpoints/:endpointId', async (req: Request, res: Response): Promise<void> => {
    const actor = signedInEmail(req);
    if (!deps.webhookEndpoints) {
      res.status(503).json({ code: 'conductor.webhooks_unavailable', message: 'webhooks are not wired' });
      return;
    }
    const endpointId = paramStr(req.params.endpointId);
    try {
      // #1706 — an unknown id is a 404, not a 204 for an endpoint that is not there.
      // Read before the DELETE (#1707): afterwards there is nothing left to describe
      // what the trail entry is about.
      // ADR 0482 — the row and its audit row in one step; the vault keys after the commit.
      const store = deps.webhookEndpoints;
      const before = await runConductorStep(deps, async (tx) => {
        const row = await store.get(endpointId, tx);
        if (!row) return null;
        await store.delete(endpointId, tx);
        await auditInStep(req, actor, {
          kind: 'endpoint',
          change: 'delete',
          id: endpointId,
          before: { eventId: row.eventId, enabled: row.enabled },
        }, tx);
        return row;
      });
      if (!before) {
        notFound(res, 'endpoint not found');
        return;
      }
      // Without a transaction `delete` already removed the keys. With one, a failure
      // here leaves keys of a deleted endpoint: inert (verification reads the row
      // first), logged, and not worth failing a delete that has committed.
      if (deps.transaction) {
        await store.deleteSecrets(endpointId).catch((err: unknown) => {
          console.error(`[conductor] webhook endpoint ${endpointId} deleted, removing its secrets failed: ${errMsg(err)}`);
        });
      }
      res.status(204).end();
    } catch (err) {
      res.status(500).json({ code: 'conductor.webhook_delete_failed', message: errMsg(err) });
    }
  });

  router.get('/webhooks/endpoints/:endpointId/deliveries', async (req: Request, res: Response): Promise<void> => {
    if (!deps.webhookEndpoints) {
      res.status(503).json({ code: 'conductor.webhooks_unavailable', message: 'webhooks are not wired' });
      return;
    }
    const endpointId = paramStr(req.params.endpointId);
    try {
      // An unknown endpoint answered `{deliveries: []}`, which reads as "this
      // endpoint has received nothing yet" rather than "there is no such endpoint".
      if (!(await deps.webhookEndpoints.get(endpointId))) {
        res.status(404).json({ code: 'conductor.not_found', message: 'endpoint not found' });
        return;
      }
      res.json({ deliveries: await deps.webhookEndpoints.listDeliveries(endpointId) });
    } catch (err) {
      res.status(500).json({ code: 'conductor.webhook_deliveries_failed', message: errMsg(err) });
    }
  });

  // ── outbound subscriptions ────────────────────────────────────────────────

  router.get('/webhooks/subscriptions', async (_req: Request, res: Response): Promise<void> => {
    if (!deps.webhookSubscriptions) {
      res.status(503).json({ code: 'conductor.webhooks_unavailable', message: 'webhooks are not wired' });
      return;
    }
    try {
      res.json({ subscriptions: await deps.webhookSubscriptions.list() });
    } catch (err) {
      res.status(500).json({ code: 'conductor.webhook_subscriptions_failed', message: errMsg(err) });
    }
  });

  router.post('/webhooks/subscriptions', async (req: Request, res: Response): Promise<void> => {
    const actor = signedInEmail(req);
    const creator = signedInSub(req);
    if (!deps.webhookSubscriptions) {
      res.status(503).json({ code: 'conductor.webhooks_unavailable', message: 'webhooks are not wired' });
      return;
    }
    const body = asObject(req.body);
    const url = typeof body.url === 'string' ? body.url.trim() : '';
    const event = typeof body.event === 'string' ? body.event.trim() : '';
    if (!url || !event) {
      res.status(400).json({ code: 'conductor.invalid_input', message: 'url and event are required' });
      return;
    }
    // #1705 — a subscription to an event that never fires used to be accepted with a
    // 201 and then stay silent forever (the column is free text). Refuse it here
    // instead: the vocabulary is `CONDUCTOR_WEBHOOK_EVENTS`, and the message names it
    // so the administrator can correct the request.
    if (!isConductorWebhookEvent(event)) {
      res.status(400).json({
        code: 'conductor.invalid_input',
        message: `unknown event '${event}' — must be one of: ${CONDUCTOR_WEBHOOK_EVENTS.join(', ')}`,
      });
      return;
    }
    // #1707 — absent or non-boolean means NO context. The opt-in has to be explicit:
    // a typo'd field must not quietly send step results to an external receiver.
    const includeContext = body.includeContext === true;
    try {
      deps.assertOutboundUrlAllowed?.(url);
    } catch (err) {
      res.status(400).json({ code: 'conductor.webhook_url_forbidden', message: errMsg(err) });
      return;
    }
    try {
      const { subscription, secret } = await deps.webhookSubscriptions.create(
        {
          url,
          event,
          description: typeof body.description === 'string' ? body.description : null,
          createdBy: creator,
          includeContext,
        },
        // ADR 0482 — the row and its audit row in one step; the store removes the
        // already-written secret again when the step fails.
        (insertRow) =>
          runConductorStep(deps, async (tx) => {
            const created = await insertRow(tx);
            await auditInStep(req, actor, {
              kind: 'subscription',
              change: 'create',
              id: created.id,
              after: { url, event, enabled: created.enabled, includeContext: created.includeContext },
            }, tx);
            return created;
          }),
      );
      // secret is returned ONCE — the receiver must be configured with it now.
      res.status(201).json({ subscription, secret });
    } catch (err) {
      res.status(500).json({ code: 'conductor.webhook_subscription_create_failed', message: errMsg(err) });
    }
  });

  /** No grace window here, unlike the inbound endpoint: WE are the sender for an
   *  outbound delivery, so only one secret is ever used to sign. Overlapping validity
   *  is the receiver's side of the contract — it has to accept both secrets while it
   *  is being reconfigured. The audit row is what tells the administrator when to expect
   *  that receiver's verification to start failing. */
  router.post('/webhooks/subscriptions/:subscriptionId/rotate-secret', async (req: Request, res: Response): Promise<void> => {
    const actor = signedInEmail(req);
    if (!deps.webhookSubscriptions) {
      res.status(503).json({ code: 'conductor.webhooks_unavailable', message: 'webhooks are not wired' });
      return;
    }
    const id = paramStr(req.params.subscriptionId);
    try {
      const existing = await loadOr404(res, () => deps.webhookSubscriptions!.get(id), 'subscription not found');
      if (!existing) return;
      const secret = await deps.webhookSubscriptions.rotateSecret(id);
      await auditAfterVaultChange(req, actor, { kind: 'subscription', change: 'rotate_secret', id, after: { url: existing.url } });
      res.json({ secret });
    } catch (err) {
      res.status(500).json({ code: 'conductor.webhook_rotate_failed', message: errMsg(err) });
    }
  });

  router.post('/webhooks/subscriptions/:subscriptionId/status', async (req: Request, res: Response): Promise<void> => {
    const actor = signedInEmail(req);
    if (!deps.webhookSubscriptions) {
      res.status(503).json({ code: 'conductor.webhooks_unavailable', message: 'webhooks are not wired' });
      return;
    }
    const enabled = asObject(req.body).enabled;
    if (typeof enabled !== 'boolean') {
      res.status(400).json({ code: 'conductor.invalid_input', message: 'enabled must be a boolean' });
      return;
    }
    const id = paramStr(req.params.subscriptionId);
    try {
      // Same as the endpoint status route: 404 an unknown id instead of auditing a
      // state change that never happened.
      const store = deps.webhookSubscriptions;
      const before = await runConductorStep(deps, async (tx) => {
        const row = await store.get(id, tx);
        if (!row) return null;
        await store.setEnabled(id, enabled, tx);
        await auditInStep(req, actor, {
          kind: 'subscription',
          change: 'status',
          id,
          before: { enabled: row.enabled },
          after: { enabled },
        }, tx);
        return row;
      });
      if (!before) {
        notFound(res, 'subscription not found');
        return;
      }
      res.status(204).end();
    } catch (err) {
      res.status(500).json({ code: 'conductor.webhook_status_failed', message: errMsg(err) });
    }
  });

  /**
   * #1707 — the run-context opt-in. Its own route, and its own audit action, because
   * switching it ON is the decision that sends every step result — including the free
   * text a human typed into an approval — to an external receiver. Takes effect on the
   * next delivery; payloads already stored are left to the retention sweep.
   */
  router.post('/webhooks/subscriptions/:subscriptionId/payload-scope', async (req: Request, res: Response): Promise<void> => {
    const actor = signedInEmail(req);
    if (!deps.webhookSubscriptions) {
      res.status(503).json({ code: 'conductor.webhooks_unavailable', message: 'webhooks are not wired' });
      return;
    }
    const includeContext = asObject(req.body).includeContext;
    if (typeof includeContext !== 'boolean') {
      res.status(400).json({ code: 'conductor.invalid_input', message: 'includeContext must be a boolean' });
      return;
    }
    const id = paramStr(req.params.subscriptionId);
    try {
      const store = deps.webhookSubscriptions;
      const before = await runConductorStep(deps, async (tx) => {
        const row = await store.get(id, tx);
        if (!row) return null;
        await store.setIncludeContext(id, includeContext, tx);
        await auditInStep(req, actor, {
          kind: 'subscription',
          change: 'payload_scope',
          id,
          before: { includeContext: row.includeContext },
          after: { includeContext },
        }, tx);
        return row;
      });
      if (!before) {
        notFound(res, 'subscription not found');
        return;
      }
      res.status(204).end();
    } catch (err) {
      res.status(500).json({ code: 'conductor.webhook_payload_scope_failed', message: errMsg(err) });
    }
  });

  router.delete('/webhooks/subscriptions/:subscriptionId', async (req: Request, res: Response): Promise<void> => {
    const actor = signedInEmail(req);
    if (!deps.webhookSubscriptions) {
      res.status(503).json({ code: 'conductor.webhooks_unavailable', message: 'webhooks are not wired' });
      return;
    }
    const id = paramStr(req.params.subscriptionId);
    try {
      // #1706 — 404 an unknown id; read before the DELETE for the audit row (#1707).
      // ADR 0482 — the row and its audit row in one step; the vault key after the commit.
      const store = deps.webhookSubscriptions;
      const before = await runConductorStep(deps, async (tx) => {
        const row = await store.get(id, tx);
        if (!row) return null;
        await store.delete(id, tx);
        await auditInStep(req, actor, {
          kind: 'subscription',
          change: 'delete',
          id,
          before: { url: row.url, event: row.event, enabled: row.enabled },
        }, tx);
        return row;
      });
      if (!before) {
        notFound(res, 'subscription not found');
        return;
      }
      if (deps.transaction) {
        await store.deleteSecret(id).catch((err: unknown) => {
          console.error(`[conductor] webhook subscription ${id} deleted, removing its secret failed: ${errMsg(err)}`);
        });
      }
      res.status(204).end();
    } catch (err) {
      res.status(500).json({ code: 'conductor.webhook_delete_failed', message: errMsg(err) });
    }
  });

  router.get('/webhooks/subscriptions/:subscriptionId/deliveries', async (req: Request, res: Response): Promise<void> => {
    if (!deps.webhookSubscriptions) {
      res.status(503).json({ code: 'conductor.webhooks_unavailable', message: 'webhooks are not wired' });
      return;
    }
    const id = paramStr(req.params.subscriptionId);
    try {
      if (!(await deps.webhookSubscriptions.get(id))) {
        res.status(404).json({ code: 'conductor.not_found', message: 'subscription not found' });
        return;
      }
      res.json({ deliveries: await deps.webhookSubscriptions.listForSubscription(id) });
    } catch (err) {
      res.status(500).json({ code: 'conductor.webhook_deliveries_failed', message: errMsg(err) });
    }
  });
}
