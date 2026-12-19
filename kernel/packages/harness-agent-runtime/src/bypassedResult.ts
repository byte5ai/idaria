import type { ToolPIIField } from '@idaria/plugin-api';

import type { PrivacyTurnHandle } from './privacyHandle.js';

/** What the kernel knows about a tool whose result passed the shield raw. */
export interface BypassedResultSource {
  /** The tool's name, for the kernel's field classification. */
  readonly tool?: string;
  /** The tool of an MCP server: it cannot declare anything about its result. */
  readonly mcpServer?: boolean;
  /** The `piiFields` of every registration that serves the tool. */
  readonly piiFields?: readonly (readonly ToolPIIField[] | undefined)[];
  /** The tool's registration declares `publicResults`. */
  readonly publicResults?: boolean;
}

/**
 * Whether the kernel's field classification clears a tool: it has seen the
 * tool's fields under the shield and passes every one of them unmasked
 * (confirmed by an administrator or auto-approved).
 */
export type ClearedFieldsLookup = (toolName: string) => boolean;

let clearedFields: ClearedFieldsLookup | undefined;

/** Wired once by the kernel; without it no tool is cleared by its fields. */
export function setClearedFieldsLookup(lookup: ClearedFieldsLookup | undefined): void {
  clearedFields = lookup;
}

/**
 * Does a result that passed the shield raw count as personal data? It does,
 * unless the kernel has a reason to say otherwise, and it never reads the
 * result to decide:
 *
 * - a tool of an MCP server, or one that declares personal fields
 *   (`piiFields`), returns personal data;
 * - a tool whose registration declares `publicResults` (a web search) does
 *   not;
 * - neither does a tool whose every known field the shield would pass
 *   unmasked;
 * - every other tool does (fail closed): a plugin that says nothing about its
 *   result may be reading people's records.
 *
 * A detector over the text is no alternative: the shield's patterns are built
 * to over-match (a postal code with a city, any long digit run), so nearly
 * every public result would count as personal.
 */
export function bypassedResultIsPersonal(source: BypassedResultSource): boolean {
  if (source.mcpServer === true) return true;
  if ((source.piiFields ?? []).some((fields) => fields !== undefined && fields.length > 0)) return true;
  if (source.publicResults === true) return false;
  if (source.tool === undefined || clearedFields === undefined) return true;
  try {
    return !clearedFields(source.tool);
  } catch {
    return true;
  }
}

/** Tell the turn's handle what kind of result a bypass let through. */
export function noteBypassedResult(privacy: PrivacyTurnHandle, source: BypassedResultSource): void {
  privacy.noteBypassedResult?.({ personal: bypassedResultIsPersonal(source) });
}
