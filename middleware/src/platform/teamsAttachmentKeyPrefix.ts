/**
 * ADR 0446 — the attachment key prefix of `@idaria/channel-teams`, from one
 * source for every reader: the key space of its `tigrisStore@1` facade and the
 * object deletion of ADR-0425/0426.
 *
 * The plugin's setup field `teams_attachment_key_prefix` (the instance's
 * configuration of the installed plugin), else `TEAMS_ATTACHMENT_KEY_PREFIX`
 * (default `teams-attachments`). Read per call: an operator may change the
 * field. After an uninstall the field is gone and the environment answers.
 */

/** The Teams channel plugin's id. */
export const TEAMS_CHANNEL_PLUGIN_ID = '@idaria/channel-teams';

/** The setup field that names the prefix. */
export const TEAMS_ATTACHMENT_KEY_PREFIX_FIELD = 'teams_attachment_key_prefix';

/** What the reader needs of the installed registry. */
export interface InstalledConfigSource {
  get(pluginId: string): { readonly config: Readonly<Record<string, unknown>> } | undefined;
}

/** A reader of the current prefix; `envPrefix` is `TEAMS_ATTACHMENT_KEY_PREFIX`. */
export function teamsAttachmentKeyPrefixReader(installed: InstalledConfigSource, envPrefix: string): () => string {
  return () => {
    const configured = installed.get(TEAMS_CHANNEL_PLUGIN_ID)?.config[TEAMS_ATTACHMENT_KEY_PREFIX_FIELD];
    return typeof configured === 'string' && configured.trim() !== '' ? configured.trim() : envPrefix;
  };
}

/** A prefix given as a value or as a reader, read now. */
export function currentKeyPrefix(prefix: string | (() => string)): string {
  return typeof prefix === 'function' ? prefix() : prefix;
}
