/**
 * Issue #437 — the action id of the `webhook.post` built-in. Its own module so
 * the run executor can name it (ADR 0419: a throw of this action keeps
 * `effect_threw`) without importing the outbound HTTP code in
 * `webhookPostAction.ts`.
 */
export const WEBHOOK_POST_ACTION_ID = 'webhook.post';
