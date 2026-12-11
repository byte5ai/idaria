/**
 * The key a plugin tool put into its result before the hard cut to
 * `_pendingClarifyingQuestion`, to ask the person a clarifying question with
 * buttons. The kernel reads no alias: a result that still carries the old
 * key raises no card and goes to the model as plain data. That alone would be
 * silent, so the agent runtime names it once per result in the log.
 *
 * The model-facing tool `ask_user_choice` keeps its name; only the key of
 * the in-band payload changed.
 */
export const RETIRED_CLARIFYING_QUESTION_KEY = '_pendingUserChoice';
export const CLARIFYING_QUESTION_KEY = '_pendingClarifyingQuestion';

/** True when a tool result is a JSON object that still carries the retired key. */
export function usesRetiredClarifyingQuestionKey(content: string): boolean {
  if (!content.includes(RETIRED_CLARIFYING_QUESTION_KEY)) return false;
  try {
    const parsed: unknown = JSON.parse(content);
    return typeof parsed === 'object' && parsed !== null && Object.hasOwn(parsed, RETIRED_CLARIFYING_QUESTION_KEY);
  } catch {
    return false;
  }
}

/** What the log says, for the plugin author who has to rename the key. */
export function retiredClarifyingQuestionKeyMessage(): string {
  return (
    `a tool result still carries ${RETIRED_CLARIFYING_QUESTION_KEY}, which is called ${CLARIFYING_QUESTION_KEY}: ` +
    'no card was shown and the result went to the model as data; rename the key in the plugin'
  );
}
