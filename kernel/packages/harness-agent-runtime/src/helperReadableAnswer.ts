/**
 * A helper's prose answer on its way to the agent's model, under a Privacy
 * Shield, when the helper interned no dataset and ran no bypassed tool.
 *
 * The helper's model ran behind the same turn's shield as the agent's: every
 * result it fetched was interned, so its answer never held a value the shield
 * kept from that model, and any placeholder in it is one of this turn's own.
 * The answer is read the way a team member's answer is read by its lead: the
 * shield's free-text detectors replace every hit irreversibly with
 * `[masked:<type>]`, and the agent's model reads the rest as written — so it
 * learns what the helper did and could not do.
 *
 * Interned whole instead (`undefined`) whenever the shield cannot vouch for the
 * text (see `redactReadableContribution`), and for text that is not prose: a
 * kernel directive (`"_pending…`), which belongs on the server side, and
 * connect-prompt markup, which only the prompt the MCP manager minted in this
 * dispatch may carry to the model.
 */

import { MCP_AUTH_PROMPT_PREFIX } from '@idaria/plugin-api';

import { redactReadableContribution } from './consultation/readableContribution.js';
import type { PrivacyTurnHandle } from './privacyHandle.js';

const CONNECT_BLOCK_MARKER = '<mcp-auth-required';

export async function redactReadableHelperAnswer(
  privacy: Pick<PrivacyTurnHandle, 'redactToolErrorText'>,
  toolName: string,
  text: string,
): Promise<string | undefined> {
  if (text.includes('"_pending')) return undefined;
  if (text.startsWith(MCP_AUTH_PROMPT_PREFIX) || text.includes(CONNECT_BLOCK_MARKER)) return undefined;
  return redactReadableContribution(privacy, toolName, text);
}
