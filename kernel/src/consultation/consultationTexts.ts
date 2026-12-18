/**
 * The texts of the consultation broker: how the consulted agent is asked
 * (ADR-0379), and the harness's lines about a contribution that failed, ran
 * incomplete (ADR-0404) or arrived in part, each also as B's own message.
 */

import type { AgentSpeaker } from '@idaria/plugin-api';

import { carriedClause, leadClause } from './teamConsultation.js';

/**
 * B's answer is read by the person in A's chat, not by A (ADR-0379).
 * "Write to them" alone let B address A by name ("Karen, deinen Resturlaub …").
 */
export function frameRequest(from: AgentSpeaker, request: string, inTeam: boolean, carried = false): string {
  const delivery = carried
    ? `${carriedClause(from)} Answer as yourself, for the person who asked; `
    : `Your answer is posted there as your own message under your name and is read by that person, ` +
      `not by ${from.displayName}. Answer as yourself and address the person who asked, never ` +
      `${from.displayName}; `;
  return (
    `Your colleague ${from.displayName}${leadClause(inTeam)} asks you for a contribution to a chat with a person. ` +
    `${delivery}do not introduce yourself as consulted.\n\n` +
    `${from.displayName}'s request:\n` +
    request
  );
}

const isGerman = (locale: string | undefined): boolean => locale?.toLowerCase().startsWith('de') === true;

/** The harness's line ABOUT B, shown with A's answer. */
export function failedText(speaker: AgentSpeaker, locale: string | undefined): string {
  return isGerman(locale)
    ? `${speaker.displayName} konnte gerade nicht antworten.`
    : `${speaker.displayName} could not answer right now.`;
}

/** The same fact as B's own message, through B's bot. */
export function ownFailedText(locale: string | undefined): string {
  return isGerman(locale) ? 'Ich konnte gerade nicht antworten.' : 'I could not answer right now.';
}

/**
 * ADR-0404 — B's turn ended degraded: a tool of B committed, then the turn
 * threw. Not "could not answer": what ran stands, and asking again would run
 * it twice (#506). Tool ids only, never inputs or outputs.
 */
export function incompleteText(speaker: AgentSpeaker, locale: string | undefined, tools: readonly string[]): string {
  const list = tools.join(', ');
  return isGerman(locale)
    ? `${speaker.displayName} hat bereits ausgeführt: ${list}. Die Antwort danach ist fehlgeschlagen; nicht erneut anfragen, ohne das zu prüfen.`
    : `${speaker.displayName} already ran: ${list}. The answer after that failed; do not ask again without checking it.`;
}

/** The same fact as B's own message, through B's bot. */
export function ownIncompleteText(locale: string | undefined, tools: readonly string[]): string {
  const list = tools.join(', ');
  return isGerman(locale)
    ? `Bereits ausgeführt: ${list}. Danach ist meine Antwort fehlgeschlagen; bitte vor einer Wiederholung prüfen.`
    : `Already ran: ${list}. My answer failed after that; please check before repeating.`;
}

/** B's long answer was split and a later part did not arrive. */
export function partialText(speaker: AgentSpeaker, locale: string | undefined): string {
  return isGerman(locale)
    ? `Die Antwort von ${speaker.displayName} kam nur teilweise an.`
    : `The answer of ${speaker.displayName} arrived only in part.`;
}
