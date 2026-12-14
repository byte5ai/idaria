/**
 * ADR 0446 — the typed refusal of a caller-bound kernel service.
 *
 * A kernel service a plugin resolves acts only on what belongs to the caller
 * (its key space, the channel types it holds). A write outside that is refused
 * with this error; a read outside it answers as for something that does not
 * exist. A service whose facts are one plugin kind's (rule 4 of ADR 0446) also
 * refuses its resolution to another kind with it.
 */

/** The `code` of {@link PluginServiceRefusedError}. */
export const PLUGIN_SERVICE_REFUSED_CODE = 'plugin_service.refused';

export class PluginServiceRefusedError extends Error {
  readonly code = PLUGIN_SERVICE_REFUSED_CODE;
  constructor(
    /** The service key, e.g. `tigrisStore`. */
    readonly service: string,
    /** The member that was refused; `resolve` for a refused resolution. */
    readonly member: string,
    /** The calling plugin, as the kernel knows it. */
    readonly pluginId: string,
  ) {
    super(`'${service}.${member}' is refused to plugin '${pluginId}': it acts only on what the plugin owns (ADR 0446)`);
    this.name = 'PluginServiceRefusedError';
  }
}

/** Whether `err` is a {@link PluginServiceRefusedError}, also across package copies. */
export function isPluginServiceRefusal(err: unknown): err is PluginServiceRefusedError {
  return typeof err === 'object' && err !== null && (err as { code?: unknown }).code === PLUGIN_SERVICE_REFUSED_CODE;
}
