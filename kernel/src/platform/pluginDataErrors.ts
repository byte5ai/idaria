/**
 * #2574 (ADR 0425) — small error helpers shared by the plugin-data modules.
 * Database text goes to the log only, never into a response.
 */

/** The message of a thrown value, for a log line. */
export function messageOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** The SQLSTATE of a `pg` error, when there is one. */
export function sqlstateOf(err: unknown): string | undefined {
  const code = (err as { code?: unknown } | null)?.code;
  return typeof code === 'string' ? code : undefined;
}
