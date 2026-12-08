// Builder person suggestions — "Eskalation an Henrike Quast" → who is that?
//
// A human step with `principal.kind === 'user'` needs a routable address (the
// channel binding key). When the operator names a person, the builder agent is
// told to keep the NAME in `ref`; this module then asks the kernel's people
// directory (union over the channel plugins) and returns candidates. It never
// rewrites the graph — choosing a person is the operator's click — and the
// candidates never enter the LLM prompt (resolution runs after the turn).
//
// The same lookup serves the people slots of a proposed template (ADR 0252: the
// builder leaves them unfilled; it only passes on the name the operator wrote).
// A name the directory does not know as written ("Henrike Quasst") is searched
// again per name part, and directory entries that are close to the whole name
// ("Henrike Quast") come back marked `similar` — a question to the operator,
// never a choice made for them.

import type { WorkflowGraph } from '@idaria/conductor-core';

export interface PersonCandidate {
  /** the channel binding key to write into `human.principal.ref`. */
  principalRef: string;
  displayName: string;
  channelType: string;
  email?: string;
  hint?: string;
  /** found only by a part of the name and close to the whole of it — a
   *  "did you mean …?" candidate, never to be applied without the operator. */
  similar?: true;
}

export interface PersonSuggestion {
  stepId: string;
  /** the name as it stands in the draft. */
  query: string;
  candidates: PersonCandidate[];
  /** at least one directory did not answer — an empty `candidates` proves nothing then. */
  partial: boolean;
}

export type ConductorPeopleSearch = (
  query: string,
  opts: { limit: number; channelType?: string },
) => Promise<{
  people: readonly { principalRef: string; displayName: string; channelType: string; email?: string; hint?: string }[];
  partial: boolean;
}>;

/** A name in a proposed template's people slot, with its candidates. */
export interface TemplatePersonSuggestion {
  templateId: string;
  /** the people slot key of the template. */
  slotKey: string;
  /** the name as the operator wrote it. */
  query: string;
  candidates: PersonCandidate[];
  partial: boolean;
}

/** Bounds: distinct names searched per turn, candidates per name. */
const MAX_NAMES_PER_TURN = 5;
const MAX_CANDIDATES = 5;
const MIN_QUERY_CHARS = 2;
/** Similar-name fallback: parts shorter than this are not searched alone, at most
 *  this many similar candidates come back, and below this closeness none do. */
const MIN_PART_CHARS = 3;
const MAX_SIMILAR = 3;
const MIN_SIMILARITY = 0.7;
/** At most this many name parts are searched on their own, each with this limit:
 *  a part ("Henrike") is broad, and the kernel filters the hits by closeness. */
const MAX_PARTS = 3;
const PART_SEARCH_LIMIT = 20;
/** A longer name in a step ref or a template slot is not searched at all. */
const MAX_NAME_CHARS = 120;
/** Parenthesised additions and commas a directory puts into display names. */
const NAME_NOISE = /\([^)]*\)|,/g;

/**
 * The search one builder turn uses: every distinct query is sent once for the
 * whole turn (both attempts share it), and each one the directory is actually
 * asked counts against `allow` — the operator's `/people` rate limit. A denied
 * search answers like a directory that did not respond (`partial`), so nothing
 * is claimed about the name.
 */
export function turnPeopleSearch(search: ConductorPeopleSearch, allow?: () => boolean): ConductorPeopleSearch {
  const cache = new Map<string, ReturnType<ConductorPeopleSearch>>();
  return (query, opts) => {
    const key = `${query.toLowerCase()}\u0000${String(opts.limit)}\u0000${opts.channelType ?? ''}`;
    const hit = cache.get(key);
    if (hit) return hit;
    const answer = allow && !allow() ? Promise.resolve({ people: [], partial: true }) : search(query, opts);
    cache.set(key, answer);
    return answer;
  };
}

/**
 * A `user` ref is "resolved" (or dynamic) and must NOT be looked up as a name when it is an
 * address (`@`), a channel-native id (any token carrying digits — Slack `U0…` member ids,
 * AAD object ids, numeric Telegram ids), or a run-context expression — `{{steps.x.owner}}`
 * or a bare dotted path such as `stepResult.employee` (live finding 2026-10-30: the builder
 * emits those for "the affected person"). What is left — letters and spaces — is a NAME.
 */
export function isUnresolvedUserRef(ref: string): boolean {
  const t = ref.trim();
  if (t.length < MIN_QUERY_CHARS || t.includes('@') || /\d/.test(t)) return false;
  if (t.includes('{{') || t.includes('}}')) return false;
  if (t.includes('.') && !/\s/.test(t)) return false; // dotted path, not a name ("Dr. Quast" keeps its space)
  return true;
}

export async function collectPersonSuggestions(graph: WorkflowGraph, search: ConductorPeopleSearch): Promise<PersonSuggestion[]> {
  const steps = Array.isArray(graph.steps) ? graph.steps : [];
  // One lookup per distinct name (case-insensitive) — several steps may name the same person.
  const byName = new Map<string, { query: string; stepIds: string[] }>();
  for (const step of steps) {
    if (step.kind !== 'human' || step.human?.principal.kind !== 'user') continue;
    const ref = step.human.principal.ref;
    if (typeof ref !== 'string' || ref.trim().length > MAX_NAME_CHARS || !isUnresolvedUserRef(ref)) continue;
    const key = ref.trim().toLowerCase();
    const entry = byName.get(key);
    if (entry) entry.stepIds.push(step.id);
    else if (byName.size < MAX_NAMES_PER_TURN) byName.set(key, { query: ref.trim(), stepIds: [step.id] });
  }
  if (byName.size === 0) return [];

  const out: PersonSuggestion[] = [];
  for (const { query, stepIds } of byName.values()) {
    const { candidates, partial } = await lookupName(query, search);
    for (const stepId of stepIds) out.push({ stepId, query, candidates, partial });
  }
  return out;
}

/**
 * Candidates for the names the builder put into the people slots of its template
 * proposals (`personNames`). Same lookup and bounds as for human steps; the slot
 * itself stays unmapped (ADR 0252).
 */
export async function collectTemplatePersonSuggestions(
  proposals: readonly { templateId: string; personNames?: Readonly<Record<string, string>> }[],
  search: ConductorPeopleSearch,
): Promise<TemplatePersonSuggestion[]> {
  const out: TemplatePersonSuggestion[] = [];
  const cache = new Map<string, { candidates: PersonCandidate[]; partial: boolean }>();
  for (const proposal of proposals) {
    for (const [slotKey, name] of Object.entries(proposal.personNames ?? {})) {
      const key = name.trim().toLowerCase();
      let found = cache.get(key);
      if (!found) {
        if (cache.size >= MAX_NAMES_PER_TURN) continue;
        found = await lookupName(name.trim(), search);
        cache.set(key, found);
      }
      out.push({ templateId: proposal.templateId, slotKey, query: name.trim(), ...found });
    }
  }
  return out;
}

function toCandidate(p: Awaited<ReturnType<ConductorPeopleSearch>>['people'][number]): PersonCandidate {
  return {
    principalRef: p.principalRef,
    displayName: p.displayName,
    channelType: p.channelType,
    ...(p.email ? { email: p.email } : {}),
    ...(p.hint ? { hint: p.hint } : {}),
  };
}

/**
 * The directory's answer for a name. The whole name first; when that finds
 * nobody, each name part on its own (at most three; a one-word name by its first
 * letters), and of those hits only the ones close to the whole name, closest
 * first, marked `similar`.
 */
async function lookupName(
  query: string,
  search: ConductorPeopleSearch,
): Promise<{ candidates: PersonCandidate[]; partial: boolean }> {
  const whole = await search(query, { limit: MAX_CANDIDATES });
  if (whole.people.length > 0) {
    return { candidates: whole.people.slice(0, MAX_CANDIDATES).map(toCandidate), partial: whole.partial };
  }
  const words = [...new Set(nameWords(query).filter((word) => word.length >= MIN_PART_CHARS))];
  // A one-word name is searched by its first letters ("Quasst" → "Qua").
  const parts = (words.length === 1 ? [words[0]!.slice(0, MIN_PART_CHARS)] : words).slice(0, MAX_PARTS);
  if (parts.length === 0) return { candidates: [], partial: whole.partial };
  let partial = whole.partial;
  const byRef = new Map<string, { candidate: PersonCandidate; score: number }>();
  for (const part of parts) {
    const hits = await search(part, { limit: PART_SEARCH_LIMIT });
    partial ||= hits.partial;
    for (const hit of hits.people) {
      const score = nameSimilarity(query, hit.displayName);
      const key = `${hit.channelType}\u0000${hit.principalRef}`;
      if (score < MIN_SIMILARITY || (byRef.get(key)?.score ?? -1) >= score) continue;
      byRef.set(key, { candidate: { ...toCandidate(hit), similar: true }, score });
    }
  }
  const candidates = [...byRef.values()]
    .sort((a, b) => b.score - a.score)
    .slice(0, MAX_SIMILAR)
    .map((entry) => entry.candidate);
  return { candidates, partial };
}

/** The words of a name: no diacritics, lower case, without parenthesised
 *  additions and commas — "Quäst, Henrike (Example)" → ["quast", "henrike"]. */
function nameWords(name: string): string[] {
  return name
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replace(NAME_NOISE, ' ')
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);
}

/**
 * Closeness of a searched name to a directory name, 0–1, independent of word
 * order: each word of the searched name is matched with its closest word of the
 * other name, weighted by length. "Henrike Quasst" ≈ "Quast, Henrike (Example)".
 */
export function nameSimilarity(searched: string, found: string): number {
  const query = nameWords(searched);
  const other = nameWords(found);
  if (query.length === 0 || other.length === 0) return 0;
  let weighted = 0;
  let total = 0;
  for (const word of query) {
    const best = Math.max(...other.map((candidate) => wordSimilarity(word, candidate)));
    weighted += best * word.length;
    total += word.length;
  }
  return weighted / total;
}

/** One minus the edit distance over the longer length. */
function wordSimilarity(x: string, y: string): number {
  const longest = Math.max(x.length, y.length);
  if (longest === 0) return 0;
  let previous = Array.from({ length: y.length + 1 }, (_, j) => j);
  for (let i = 1; i <= x.length; i += 1) {
    const current = [i];
    for (let j = 1; j <= y.length; j += 1) {
      const cost = x[i - 1] === y[j - 1] ? 0 : 1;
      current[j] = Math.min(previous[j]! + 1, current[j - 1]! + 1, previous[j - 1]! + cost);
    }
    previous = current;
  }
  return 1 - previous[y.length]! / longest;
}

/** A question about a looked-up name, for the operator UI only. */
export interface PersonQuestion {
  query: string;
  /** directory names close to `query`; empty = nobody found. */
  similar: string[];
  /** the question as a sentence in the operator's language. */
  text: string;
}

/**
 * The names whose lookup found only similar candidates ("did you mean …?") or
 * nobody at all in a directory that answered fully. Each name once.
 */
export function personQuestions(
  suggestions: readonly { query: string; candidates: readonly PersonCandidate[]; partial: boolean }[],
  language: 'de' | 'en',
): PersonQuestion[] {
  const out = new Map<string, PersonQuestion>();
  for (const s of suggestions) {
    const key = s.query.toLowerCase();
    if (out.has(key)) continue;
    const exact = s.candidates.some((c) => c.similar !== true);
    if (exact) continue;
    const similar = [...new Set(s.candidates.map((c) => c.displayName))];
    if (similar.length === 0 && s.partial) continue; // a directory did not answer: nothing proven
    out.set(key, { query: s.query, similar, text: personQuestionText(s.query, similar, language) });
  }
  return [...out.values()];
}

/**
 * One question as a sentence, German or English. It is shown by the operator UI
 * and never put into the builder's reply: the reply goes back to the model with
 * the chat history, and directory names must not reach it (ADR 0056).
 */
export function personQuestionText(query: string, similar: readonly string[], language: 'de' | 'en'): string {
  if (similar.length === 0) {
    return language === 'de'
      ? `„${query}“ finde ich nicht im Verzeichnis. Wie heißt die Person dort?`
      : `I cannot find "${query}" in the directory. What is the person's name there?`;
  }
  const names = similar.map((n) => (language === 'de' ? `„${n}“` : `"${n}"`));
  const list = names.length === 1 ? names[0]! : `${names.slice(0, -1).join(', ')} ${language === 'de' ? 'oder' : 'or'} ${names.at(-1)!}`;
  return language === 'de'
    ? `„${query}“ steht so nicht im Verzeichnis. Meinst du ${list}?`
    : `"${query}" is not in the directory as written. Did you mean ${list}?`;
}
