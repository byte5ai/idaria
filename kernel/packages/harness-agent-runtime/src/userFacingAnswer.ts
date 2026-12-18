/**
 * #1956 — the persisted answer carries notes written for the next turn's
 * model, not for the user: the render provenance (`<!-- agent-runtime:
 * rendered_table … -->`, #1543) in front and the attachment digest
 * (`<!-- agent-runtime:rendered_attachments … -->`) behind. The session log
 * keeps them (recall needs them); everything a person reads — the web-chat
 * mirror, and the turn hits of `query_knowledge_graph`, which an answer may
 * show — gets the answer without them.
 */
/**
 * The note is recognised by its shape (`<!-- <writer>:rendered_table|
 * rendered_attachments … -->`), not by the writer's name: answers stored
 * before the writer was renamed keep their old prefix, are never rewritten,
 * and must still not reach a person.
 */
const RUNTIME_NOTE_RE =
  /\n?<!-- [a-z][a-z-]*:rendered_(?:table|attachments)\n[\s\S]*?-->\n?/g;

export function stripRuntimeNotes(answer: string): string {
  if (!answer.includes(':rendered_')) return answer;
  return answer.replace(RUNTIME_NOTE_RE, '\n').trim();
}
