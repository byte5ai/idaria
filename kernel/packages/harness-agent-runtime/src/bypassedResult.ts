import type { ToolPIIField } from '@idaria/plugin-api';

import type { PrivacyTurnHandle } from './privacyHandle.js';

/** What the kernel knows about a tool whose result passed the shield raw. */
export interface BypassedResultSource {
  /** The tool of an MCP server: it cannot declare its personal fields. */
  readonly mcpServer?: boolean;
  /** The `piiFields` of every registration that serves the tool. */
  readonly piiFields?: readonly (readonly ToolPIIField[] | undefined)[];
}

/**
 * Does a result that passed the shield raw count as personal data? Decided by
 * what the tool declares, never by reading the result:
 *
 * - a tool that declares personal fields (`piiFields`) returns personal data;
 * - a tool of an MCP server has no such declaration, so its result counts as
 *   personal (fail closed);
 * - a plugin tool that declares none does not: a web search under bypass
 *   returns public hits, and labelling them personal locks the chat out of
 *   every egress that does not accept that classification.
 *
 * A detector over the text is no alternative: the shield's patterns are built
 * to over-match (a postal code with a city, any long digit run), so nearly
 * every public result would count as personal again.
 */
export function bypassedResultIsPersonal(source: BypassedResultSource): boolean {
  if (source.mcpServer === true) return true;
  return (source.piiFields ?? []).some((fields) => fields !== undefined && fields.length > 0);
}

/** Tell the turn's handle what kind of result a bypass let through. */
export function noteBypassedResult(privacy: PrivacyTurnHandle, source: BypassedResultSource): void {
  privacy.noteBypassedResult?.({ personal: bypassedResultIsPersonal(source) });
}
