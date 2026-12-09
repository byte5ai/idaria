/**
 * #2611 / ADR-0428 — a plan step's `resultSummary` under the agent's automatic
 * memory switch.
 *
 * The plan runner records per step the first 200 characters of the tool
 * result that completed it (`<tool>: <result text>`), stored with the plan in
 * the graph. That is tool content in long-term storage, written without anyone
 * asking — what the switch governs. The kernel holds the switch at the bounded
 * `knowledgeGraph@1` a plugin writes plans through: with the turn's agent's
 * switch off (or unreadable, or outside an agent turn) a summary keeps only
 * its label — the tool name before the first colon — and never the result
 * text. The plugin contract stays as it is.
 */
import { PLAN_STEP_ANSWER_EVIDENCE } from '@idaria/plugin-api';
import { kernelGraphReadView } from '@idaria/orchestrator';

/** Live read of an agent's switch by slug; `undefined` = not readable. */
export type PlanAutoMemoryReader = (agentSlug: string) => Promise<boolean | undefined>;

/** What a step keeps when its label is not a tool name. */
export const PLAN_STEP_RESULT_WITHHELD = 'result not kept: automatic memory is off';

/** A tool name as the plan runner labels a summary with (`<tool>: …`). */
const TOOL_LABEL = /^[A-Za-z0-9_.-]{1,128}$/;

/**
 * A summary without result text: `<tool>:` when it has the labelled form
 * `<tool>:` / `<tool>: …` with a tool name as label (the bookkeeping-tool
 * check of `isEvidencedPlanStepDone` keeps working), the kernel's answer
 * evidence unchanged, anything else — also a bare word, which may be result
 * text — replaced.
 */
export function withoutResultText(summary: string): string {
  if (summary === PLAN_STEP_ANSWER_EVIDENCE) return summary;
  const colon = summary.indexOf(':');
  if (colon === -1) return PLAN_STEP_RESULT_WITHHELD;
  const rest = summary.slice(colon + 1);
  if (rest.length > 0 && !rest.startsWith(' ')) return PLAN_STEP_RESULT_WITHHELD;
  const label = summary.slice(0, colon);
  return TOOL_LABEL.test(label) ? `${label}:` : PLAN_STEP_RESULT_WITHHELD;
}

/**
 * Whether the current turn's agent keeps result text, read live. Fail closed:
 * only an explicit `true` keeps it; no reader, no agent turn, an unreadable
 * switch and a failing read all strip it.
 */
export async function turnAgentKeepsResultText(
  reader: PlanAutoMemoryReader | undefined,
  log: (msg: string) => void = (msg) => {
    console.warn(msg);
  },
): Promise<boolean> {
  const agentSlug = kernelGraphReadView()?.identity?.agentSlug;
  if (reader === undefined || agentSlug === undefined) return false;
  try {
    const enabled = await reader(agentSlug);
    if (enabled === undefined) {
      log(`[auto-memory] switch of agent ${agentSlug} not readable: plan step keeps no result text (fail closed)`);
    }
    return enabled === true;
  } catch (err) {
    log(
      `[auto-memory] reading the switch of agent ${agentSlug} failed: plan step keeps no result text (fail closed): ${
        err instanceof Error ? err.message : String(err)
      }`,
    );
    return false;
  }
}

/** `summary` as the turn's agent's switch lets it be stored. */
export async function planStepSummaryFor(
  reader: PlanAutoMemoryReader | undefined,
  summary: string | undefined,
): Promise<string | undefined> {
  if (summary === undefined) return undefined;
  if (withoutResultText(summary) === summary) return summary;
  return (await turnAgentKeepsResultText(reader)) ? summary : withoutResultText(summary);
}
