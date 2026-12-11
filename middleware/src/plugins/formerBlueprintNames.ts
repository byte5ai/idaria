/**
 * ADR 0456, ADR 0457 — the names a blueprint and the moderator had before the
 * code took the product words, spelled in this one place.
 *
 * The cut was hard: the kernel reads none of them as its successor. They are
 * kept only to REFUSE them by name, so the person who has to change a
 * manifest or a client is told what to write instead of "unknown field":
 *
 *   manifest block `archetype:`            -> `blueprint:`   (`blueprintManifest.ts`)
 *   template key `agent_templates[].archetype` -> `blueprint` (`agentTemplateManifest.ts`)
 *   body field `archetype` of `POST /agents`   -> `blueprint` (`routes/operatorAgents.ts`)
 *   blueprint id `facilitator`             -> `moderator`    (all three)
 *
 * The former manifest KIND is a row of `retiredPluginKinds.ts`, with the
 * other retired kinds.
 */

/** The word a manifest block, a template key and an HTTP body field carried. */
export const FORMER_BLUEPRINT_KEY = 'archetype';

/** The decision that renamed {@link FORMER_BLUEPRINT_KEY}. */
export const BLUEPRINT_RENAME_ADR = 'ADR 0457';

/** Former blueprint id → the id the kernel seeds now. */
export const FORMER_BLUEPRINT_IDS: Readonly<Record<string, string>> = Object.freeze({
  facilitator: 'moderator',
});

/** The decision that renamed the ids of {@link FORMER_BLUEPRINT_IDS}. */
export const MODERATOR_RENAME_ADR = 'ADR 0456';

/** The id `raw` is called now, when it is a former blueprint id. */
export function currentBlueprintIdOf(raw: unknown): string | undefined {
  return typeof raw === 'string' && Object.hasOwn(FORMER_BLUEPRINT_IDS, raw) ? FORMER_BLUEPRINT_IDS[raw] : undefined;
}
