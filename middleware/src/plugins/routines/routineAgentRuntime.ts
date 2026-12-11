// The agent runtime a routine runs on (#1598): the agent's own, with its
// plugin grants, emitter and speaker (#2045 / #2046), so a routine's answer
// passes the same identity guard and carries the same speaker.

import type { ChatTurnInput } from '@idaria/channel-sdk';
import {
  emitterOf,
  liveTurnStartOf,
  speakerOf,
  trackLiveTurn,
  uploadIngestDeciderOrClosed,
  type ChatAgentBundle,
} from '@idaria/orchestrator';

import type { AgentRuntimeLike } from './routineRunner.js';

import { installUploadIngest } from '@idaria/orchestrator/dist/uploadIngest.js';

/** #2716 / ADR 0442 — the routine runner's slot of the upload-ingest runners, taken when this module loads. */
const runTurnWithUploadIngest = installUploadIngest('routines').runTurn;

/** The slug a routine's turn is listed under when it names no agent. */
const STANDARD_AGENT_SLUG = 'default';

/**
 * The routine's view of an agent bundle; `undefined` when there is none.
 *
 * ADR 0368 / ADR 0376: `runTurn` goes to the agent runtime directly, past the
 * agent's chat agent and with it the wrapper that lists every agent turn, so
 * the call is listed here. On the subscription CLI (#1763) the tool loop is
 * the CLI's and the run goes through the chat agent, which lists itself.
 * For the same reason the agent's `upload_ingest` (ADR-0433) is decided
 * here: a routine of an agent that keeps uploads from its model runs with the
 * instruction, without the upload rules of the prompt and with every reader
 * of uploads refusing, as the agent's own turns do.
 */
export function routineAgentRuntimeOf(
  bundle: ChatAgentBundle | undefined,
  agentSlug: string | null,
): AgentRuntimeLike | undefined {
  const raw = bundle?.raw;
  if (!bundle || !raw) return undefined;
  const emitter = emitterOf(bundle.agent);
  const speaker = speakerOf(bundle.agent);
  const listedSlug = speaker?.slug ?? agentSlug ?? STANDARD_AGENT_SLUG;
  const decideUploadIngest = uploadIngestDeciderOrClosed(bundle.agent, `routine of '${listedSlug}'`);
  return {
    // `trackLiveTurn` (operator UI list) and `expandDegraded` (reads the
    // locale) get the routine's own input; neither reaches a model. Only
    // `raw.runTurn` does, and it gets the withheld input of an `off` turn.
    runTurn: (input) =>
      trackLiveTurn(liveTurnStartOf(listedSlug, input), () =>
        runTurnWithUploadIngest(decideUploadIngest, input, (turnInput) => raw.runTurn(turnInput)),
      ),
    // ADR-0404 — the degraded marker becomes the notice, as in `chat()`.
    expandDegraded: (result, input) => raw.expandDegradedResult(result, input),
    ...(bundle.externalToolLoop ? { chat: (input: ChatTurnInput) => bundle.agent.chat(input) } : {}),
    ...(emitter ? { emitter } : {}),
    ...(speaker ? { speaker } : {}),
  };
}
