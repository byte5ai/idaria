import type { LlmAccessor } from '@idaria/plugin-api';

/**
 * #133 (plan-as-data) slice E2 — the materialisation gate.
 *
 * A cheap Haiku classifier that decides whether a turn warrants an explicit
 * plan DAG. Simple Q&A stays latency/cost-neutral (no planning call); only
 * plan-worthy turns proceed to materialisation.
 */

export const GATE_MODEL = 'claude-haiku-4-5';

/**
 * The gate, the planner and the replanner only see the user message, so a
 * numbered list in it reads as a multi-step task. A message that hands over a
 * procedure to keep is one piece of work (storing it); the steps it lists are
 * the content to store; a message that also wants the procedure carried out
 * stays a task. Shared so all three prompts say the same thing.
 */
export const STORED_PROCEDURE_RULE = [
  'A request that only asks to remember, save, store or note a procedure,',
  'process, checklist or set of instructions for later use is ONE unit of',
  'work: storing it. The steps it describes are the content to store, not work',
  'to carry out now. A request that also asks to carry the procedure out now',
  'is a task like any other.',
].join('\n');

const GATE_SYSTEM = [
  'You are a planning gate for an AI assistant. Decide whether answering the',
  "user's request requires an explicit MULTI-STEP plan (several distinct",
  'sub-goals or tool steps that must be sequenced), or whether it can be',
  'answered DIRECTLY in a single step.',
  '',
  STORED_PROCEDURE_RULE,
  'A store-only request is DIRECT, however many steps the procedure has.',
  '',
  'Reply with exactly one word:',
  '  PLAN   — the request needs multiple sequenced sub-goals',
  '  DIRECT — a single-step answer suffices',
  'No other text.',
].join('\n');

/** Returns true when the turn should materialise a plan. Errs toward DIRECT
 *  (no plan) on any ambiguity or failure — a missed plan is cheaper than a
 *  spurious one. */
export async function shouldPlan(
  userMessage: string,
  llm: Pick<LlmAccessor, 'complete'>,
): Promise<boolean> {
  const trimmed = userMessage.trim();
  if (trimmed.length === 0) return false;
  try {
    const res = await llm.complete({
      model: GATE_MODEL,
      system: GATE_SYSTEM,
      messages: [{ role: 'user', content: trimmed }],
      maxTokens: 4,
      temperature: 0,
    });
    return res.text.trim().toUpperCase().startsWith('PLAN');
  } catch {
    return false;
  }
}
