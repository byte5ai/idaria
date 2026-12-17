/**
 * #2341 — a replayed answer of this chat reaches the model masked
 * (`maskPriorTurnsForWire`, `CliChatAgent.maskHistory`): persisted answers
 * hold restored real values, so they cross the wire through the turn's map.
 * The names the model itself wrote then come back as pseudonyms, and a model
 * that compares that copy with what it knows "corrects" a correct earlier
 * answer. The note tells it that a placeholder in its own earlier answer is
 * the shield's doing, not its mistake. The same holds for a replayed answer
 * of another agent, framed as that agent's message. Kernel prose, data-free: it names no
 * value and no count, so it is not masked.
 */

export const REPLAYED_ANSWER_MASKED_NOTE = [
  '# Kernel-Hinweis: frühere Antworten in diesem Gespräch',
  'In deinen früheren Antworten in diesem Gespräch, und in früheren Antworten anderer Agenten, die als solche gekennzeichnet sind, sind Namen und andere Werte für dich durch Platzhalter ersetzt (Datenschutz).',
  'Der Nutzer hat diese Antworten so gesehen, wie sie geschrieben wurden, mit den echten Werten.',
  'Ein Platzhalter ist also kein Fehler einer früheren Antwort: korrigiere frühere Antworten deswegen nicht und erwähne die Platzhalter nicht.',
].join('\n');

/** The per-turn system hint with the note appended when a replayed answer was masked. */
export function withReplayedAnswerNote(hint: string | undefined, answersMasked: boolean): string | undefined {
  if (!answersMasked) return hint;
  const existing = hint?.trim();
  return existing ? `${existing}\n\n${REPLAYED_ANSWER_MASKED_NOTE}` : REPLAYED_ANSWER_MASKED_NOTE;
}
