/**
 * #1956 — the persisted answer carries notes written for the next turn's
 * model, not for the user: the render provenance (`<!-- agent-runtime:
 * rendered_table … -->`, #1543) in front and the attachment digest
 * (`<!-- agent-runtime:rendered_attachments … -->`) behind. The session log
 * keeps them (recall needs them); everything a person reads — the web-chat
 * mirror — gets the answer without them.
 */
const RUNTIME_NOTE_RE =
  /\n?<!-- agent-runtime:rendered_(?:table|attachments)\n[\s\S]*?-->\n?/g;

export function stripRuntimeNotes(answer: string): string {
  if (!answer.includes('<!-- agent-runtime:rendered_')) return answer;
  return answer.replace(RUNTIME_NOTE_RE, '\n').trim();
}
