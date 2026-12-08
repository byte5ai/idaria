/**
 * ADR 0426 D1 (owner decision 2) — the kernel declares the person data of the
 * plugin-owned kernel tables itself (`PLUGIN_OWNED_KERNEL_RELATIONS`). The
 * kernel created these tables and knows their columns, and they hold data on
 * instances where the plugin was removed before ADR 0426. A manifest that
 * names one of them is refused (`pluginPersonData.ts`, `kernel_relation`).
 * `test/kernelPersonData.test.ts` keeps this list and
 * `PLUGIN_OWNED_KERNEL_RELATIONS` in step.
 *
 * Which identity forms the columns hold — read from the writers:
 *
 *  - `teams_attachments.user_id`: channel-teams `teamsBot.ts` passes
 *    `from.aadObjectId ?? from.id` to `teamsAttachmentStore.persistTurn`, so
 *    the AAD object id (form `aad_object_id`). The Bot Framework fallback
 *    `29:…` is no idaria identity and is not matched (D3). The files behind
 *    `storage_key` go with the rows (D5).
 *  - `teams_conversation_refs.ref`: the `ConversationReference` of the last
 *    activity, `ref.user` is the sender's `ChannelAccount`; its
 *    `aadObjectId` is matched. A group conversation's reference goes too when
 *    it names the person; the bot learns it again with the next message
 *    (accepted in the ADR's consequences).
 *  - `dev_*` actor columns (`created_by`, `resolved_by`, `principal_ref`,
 *    `granted_by`): dev-platform writes the caller's session `sub` from its
 *    admin routes — the Entra object id for an Entra sign-in
 *    (`aad_object_id`; the purge adds the Entra ids of the person's accounts
 *    to that set) or the lower-cased e-mail for a local sign-in (`email`) —
 *    and the turn's raw user id from chat (`turnContext.userId`: the AAD
 *    object id on Teams, the idaria user id on the web chat, the raw channel
 *    user id elsewhere). Owner decision 3: anonymise, so jobs, gates and
 *    grants stay for the others and lose the person. GitHub logins
 *    (`sender`, `owner_login`, `account_login`) are no idaria identity.
 */

import type { PersonKeyDeclaration, PersonRowDeclaration, SqlTableDeclaration } from '@idaria/plugin-api';

/** A kernel declaration may name a column holding object-store keys. Only the
 *  kernel may: plugins have no key prefix of their own yet (D5). */
export interface KernelTableDeclaration extends SqlTableDeclaration {
  readonly objectKeyColumn?: string;
}

/** Every form a dev-platform actor column can hold (see the header). */
function devActorKeys(column: string): PersonKeyDeclaration[] {
  return [
    { column, form: 'aad_object_id' },
    { column, form: 'email' },
    { column, form: 'idaria_user_id' },
    { column, form: 'channel_user_id' },
  ];
}

function devAnonymize(columns: readonly string[], freeText: readonly string[] = []): PersonRowDeclaration {
  return {
    keys: columns.flatMap(devActorKeys),
    action: 'anonymize',
    set: Object.fromEntries(columns.map((column) => [column, 'pseudonym' as const])),
    ...(freeText.length > 0 ? { free_text: freeText } : {}),
  };
}

/** Per owning plugin, in statement order. */
export const KERNEL_PERSON_DATA_DECLARATIONS: Readonly<Record<string, readonly KernelTableDeclaration[]>> =
  Object.freeze({
    '@idaria/channel-teams': Object.freeze<KernelTableDeclaration[]>([
      {
        name: 'teams_attachments',
        person: { keys: [{ column: 'user_id', form: 'aad_object_id' }], action: 'delete' },
        objectKeyColumn: 'storage_key',
      },
      {
        name: 'teams_conversation_refs',
        person: {
          keys: [{ column: 'ref', json_path: ['user', 'aadObjectId'], form: 'aad_object_id' }],
          action: 'delete',
        },
      },
    ]),
    '@idaria/dev-platform': Object.freeze<KernelTableDeclaration[]>([
      { name: 'dev_job_gates', person: devAnonymize(['principal_ref', 'resolved_by'], ['answers']) },
      { name: 'dev_jobs', person: devAnonymize(['created_by'], ['brief', 'error']) },
      { name: 'dev_repo_plugin_grants', person: devAnonymize(['granted_by']) },
      { name: 'dev_repos', person: devAnonymize(['created_by']) },
      { name: 'dev_github_apps', person: devAnonymize(['created_by']) },
      // No idaria identity in these: job output, events and GitHub logins.
      { name: 'dev_job_events', person: 'none' },
      { name: 'dev_job_artifacts', person: 'none' },
      { name: 'dev_github_app_installations', person: 'none' },
      { name: 'dev_webhook_deliveries', person: 'none' },
    ]),
  });
