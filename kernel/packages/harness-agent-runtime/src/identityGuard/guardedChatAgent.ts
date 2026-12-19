/**
 * #2046 — the identity guard on an agent's answers (spec 2042 INV-3, §5.5,
 * ADR-0013). Mandatory, fail-closed, independent of the fact fact check.
 *
 * Streaming: text is released in complete sentences, each checked together
 * with all text released so far ({@link SentenceGate}). Once a check fails or
 * cannot decide, nothing more is released and the `done` event carries an
 * honest `system` notice instead of the rest. Non-streaming: the whole answer
 * is checked before it is returned.
 *
 * Either way the verdict reaches the turn's record ({@link AnswerRecordGate}):
 * the rows the agent wrote get the verdict, a withheld answer's rows lose
 * their text and no facts are learned from it, so no later turn recalls it.
 * An answer the fact check withheld is withheld from the record the same way:
 * the guard sees only its notice, and the draft behind it was never said.
 *
 * Only model prose is checked. A management-layer notice (`system`), the
 * fact check's withheld notice and the server-rendered data of the privacy
 * shield are not the agent's prose; for a privacy-rendered answer the model
 * layer sees the text with the restored values masked again.
 */

import { withoutFoldedAiDisclosure, type ChatAgent, type ChatStreamEvent, type SemanticAnswer } from '@idaria/channel-sdk';
import {
  SYSTEM_SPEAKER,
  type AgentSpeaker,
  type SystemNotice,
  type TurnIdentityGuardVerdict,
} from '@idaria/plugin-api';

import type { AgentAnswerEmitter } from '../management/answerEmitter.js';
import { buildSystemNotice } from '../management/systemNotices.js';

import { AnswerRecordGate, installAnswerRecordGates } from './answerRecordGate.js';
import type { KernelBuiltMarker } from '../kernelBuilt.js';
import { SentenceGate, usedModelLayer, type IdentityGuardResult } from './guard.js';
import type { IdentityRewriteCause } from './identityRewrite.js';

/** #2716 / ADR 0442 — the guard's slot of the record-gate opener, taken when this module loads. */
/** ADR 0447 rule 3 — writes only for an identity guard the kernel built. */
const recordGatesFor = installAnswerRecordGates('guard');

/** Masks values the privacy shield restored server-side (the model never saw them). */
export function maskRestoredValues(text: string, values: readonly string[] | undefined): string {
  if (!values || values.length === 0) return text;
  let masked = text;
  for (const value of [...values].sort((a, b) => b.length - a.length)) {
    if (value.length > 0) masked = masked.split(value).join('‹masked›');
  }
  return masked;
}

/**
 * #2085 — what the guard checks of an answer: its prose without the
 * side-channel rows (`textWithoutData`), plus the column labels of its
 * tables (a fast-lane planner writes those). Rows are system data straight
 * from a tool, never the agent's words: a customer named like a colleague
 * must not block an invoice list.
 */
export function proseToCheck(answer: {
  readonly text?: string;
  readonly answer?: string;
  readonly textWithoutData?: string;
  readonly data?: readonly { readonly columns: readonly string[] }[];
}): string {
  const prose = answer.textWithoutData ?? answer.text ?? answer.answer ?? '';
  const labels = (answer.data ?? []).flatMap((d) => d.columns);
  return labels.length > 0 ? `${prose}\n${labels.join(' · ')}` : prose;
}

function isAgentProse(answer: {
  readonly answerSource?: string;
  readonly degraded?: true;
}): boolean {
  // The fact check's notice is the harness's own text, not the agent's prose.
  if (answer.answerSource === 'fact-check-blocked') return false;
  // ADR-0404 — a degraded turn's notice is the harness's turn-incomplete
  // text, not prose: rewriting or withholding it would drop the truth that a
  // tool already ran. An answer Privacy Shield v4 rendered is still checked.
  return !(answer.degraded === true && answer.answerSource !== 'privacy-render');
}

/**
 * Whether the record keeps the answer of a turn the guard did not check. The
 * fact check's notice stands for a draft the user never got: that draft's row
 * loses its text and nothing is learned from it.
 */
function keptInRecord(answer: { readonly answerSource?: string }): boolean {
  return answer.answerSource !== 'fact-check-blocked';
}

function guardNotice(result: Exclude<IdentityGuardResult, { outcome: 'pass' }>, speaker: AgentSpeaker, locale?: string): SystemNotice {
  return buildSystemNotice(result.outcome === 'blocked' ? 'identity_guard_blocked' : 'identity_guard_unavailable', {
    agent: { slug: speaker.slug, displayName: speaker.displayName, agentId: speaker.agentId },
    ...(locale ? { locale } : {}),
  });
}

/**
 * The published text when a guard check failed: what had already passed,
 * then the notice. Without any passed text the answer IS the notice, from
 * `system`.
 */
/** The guard's verdict as the turn's record stores it (spec 2042, tracing). */
export function recordedGuardVerdict(
  result: IdentityGuardResult,
  latencyMs: number = result.latencyMs,
): TurnIdentityGuardVerdict {
  const layer = usedModelLayer(result) ? 'model' : 'deterministic';
  if (result.outcome === 'pass') return { outcome: 'pass', layer, latencyMs };
  if (result.outcome === 'blocked') {
    return { outcome: 'blocked', layer, latencyMs, ...(result.rule ? { reason: result.rule } : {}) };
  }
  return { outcome: 'unavailable', layer, latencyMs, reason: result.cause };
}

/**
 * ADR-0387 — a lead's own text was withheld, its team's messages were not:
 * the notice says so, so nobody takes the turn for empty. Only when a
 * colleague's message did reach the user in this turn.
 */
export function withColleaguesNote(
  notice: SystemNotice,
  recordGate: Pick<AnswerRecordGate, 'colleagueMessages'>,
  contributions: readonly { readonly status: string }[] | undefined,
): SystemNotice {
  const delivered =
    // A message nobody posted (the agent was to pass it on) does not stand in the chat.
    recordGate.colleagueMessages.some((message) => message.carried !== true) ||
    (contributions ?? []).some((c) => c.status === 'delivered');
  if (!delivered || notice.code !== 'identity_guard_blocked') return notice;
  const note = notice.locale.toLowerCase().startsWith('de')
    ? 'Die Beiträge der Kolleginnen und Kollegen in dieser Unterhaltung stehen für sich und sind davon nicht betroffen.'
    : 'The messages of the colleagues in this chat stand on their own and are not affected.';
  return { ...notice, text: `${notice.text} ${note}` };
}

type GuardFailure = Exclude<IdentityGuardResult, { outcome: 'pass' }>;

/** ADR-0391 — why a draft was blocked, as the loop and the record get it. */
function rewriteCause(result: Extract<IdentityGuardResult, { outcome: 'blocked' }>, latencyMs: number): IdentityRewriteCause {
  return { layer: result.layer, ...(result.rule ? { rule: result.rule } : {}), latencyMs };
}

/** ADR-0391 — the verdict of a rewrite names the blocked first draft. */
export function withFirstDraft(
  verdict: TurnIdentityGuardVerdict,
  firstDraft: IdentityRewriteCause | undefined,
): TurnIdentityGuardVerdict {
  if (!firstDraft) return verdict;
  return {
    ...verdict,
    firstDraft: {
      outcome: 'blocked',
      layer: firstDraft.layer,
      latencyMs: firstDraft.latencyMs,
      ...(firstDraft.rule ? { reason: firstDraft.rule } : {}),
    },
  };
}

function logRewrite(speaker: AgentSpeaker, step: string): void {
  console.log(`[identity-guard] agent=${speaker.slug} rewrite=${step}`);
}

function withheld(passed: string, notice: SystemNotice): { answer: string; system: boolean } {
  const kept = passed.trimEnd();
  return kept.length === 0
    ? { answer: notice.text, system: true }
    : { answer: `${kept}\n\n${notice.text}`, system: false };
}

export function withIdentityGuard<A extends ChatAgent>(
  inner: A,
  emitter: AgentAnswerEmitter,
  /** ADR 0447 rule 2 — the kernel's marker; without it the guard is unmarked and records nothing (rule 4). */
  markKernelBuilt?: KernelBuiltMarker,
): A {
  const speaker = emitter.speaker;

  const chat = async (input: Parameters<ChatAgent['chat']>[0]): Promise<SemanticAnswer> => {
    const recordGate = new AnswerRecordGate();
    // ADR-0391 — the loop asks before it ends the turn; a blocked draft is
    // rewritten once. The draft's verdict is reused when the answer is that
    // very text, so a kept draft is not judged twice.
    let firstDraft: IdentityRewriteCause | undefined;
    let prechecked: { readonly text: string; readonly result: IdentityGuardResult } | undefined;
    recordGate.offerIdentityRewrite(async (draft) => {
      const result = await emitter
        .guardFor()
        .check(draft, undefined, recordGate.consulted, recordGate.colleagueMessages, recordGate.teamKnowledge);
      if (result.outcome !== 'blocked') {
        prechecked = { text: draft, result };
        return undefined;
      }
      emitter.reportGuardResult(result);
      firstDraft = rewriteCause(result, result.latencyMs);
      logRewrite(speaker, `asked layer=${result.layer}${result.rule ? ` rule=${result.rule}` : ''}`);
      return firstDraft;
    });
    const answer = await recordGatesFor(guarded).run(recordGate, () => inner.chat(input));
    if (answer.speaker?.kind === 'system' || !isAgentProse(answer)) {
      void recordGate.resolve({ kept: keptInRecord(answer) });
      return answer;
    }
    const text = proseToCheck(answer);
    const reusable =
      prechecked !== undefined && prechecked.text === text && (answer.maskedValues ?? []).length === 0
        ? prechecked.result
        : undefined;
    const result =
      reusable ??
      (await emitter
        .guardFor(answer.maskedValues)
        .check(text, undefined, recordGate.consulted, recordGate.colleagueMessages, recordGate.teamKnowledge));
    const outcome = await emitter.emit(
      {
        type: 'prose',
        speaker,
        text,
        ...(answer.maskedValues ? { restoredValues: answer.maskedValues } : {}),
      },
      result,
    );
    if (firstDraft) logRewrite(speaker, outcome.published ? 'kept' : 'withheld');
    if (outcome.published) {
      void recordGate.resolve({ kept: true, guard: withFirstDraft(recordedGuardVerdict(result), firstDraft) });
      return answer;
    }
    // The sender's language, when the turn names it, outranks the agent's.
    const notice = input.locale
      ? buildSystemNotice(outcome.replacement.notice.code, {
          ...(outcome.replacement.notice.agent ? { agent: outcome.replacement.notice.agent } : {}),
          locale: input.locale,
        })
      : outcome.replacement.notice;
    void recordGate.resolve({ kept: false, guard: withFirstDraft(recordedGuardVerdict(result), firstDraft) });
    const told = withColleaguesNote(notice, recordGate, answer.contributions);
    return {
      text: told.text,
      speaker: SYSTEM_SPEAKER,
      systemNotice: told,
      ...(answer.aiDisclosure ? { aiDisclosure: answer.aiDisclosure } : {}),
      // INV-5: colleagues' delivered blocks are theirs, not A's prose; A
      // being withheld must not suppress them.
      ...(answer.contributions ? { contributions: answer.contributions } : {}),
    };
  };

  async function* chatStream(
    input: Parameters<ChatAgent['chatStream']>[0],
    observer?: Parameters<ChatAgent['chatStream']>[1],
  ): AsyncGenerator<ChatStreamEvent> {
    const recordGate = new AnswerRecordGate();
    const newGate = (): SentenceGate =>
      new SentenceGate(
        emitter.guardFor(),
        () => recordGate.consulted,
        () => recordGate.colleagueMessages,
        () => recordGate.teamKnowledge,
      );
    let gate = newGate();
    let failure: GuardFailure | undefined;
    let judged = false;
    let doneLatency = 0;
    let firstDraft: IdentityRewriteCause | undefined;
    /** Events the rewrite check produced between two events of the inner stream. */
    let pending: ChatStreamEvent[] = [];
    const note = (step: Awaited<ReturnType<SentenceGate['push']>>): ChatStreamEvent | undefined => {
      if (step.kind === 'release') return { type: 'text_delta', text: step.text };
      if (step.kind === 'blocked') {
        failure = step.result;
        emitter.reportGuardResult(step.result);
      }
      return undefined;
    };
    const latency = (): number => gate.latencyMs.reduce((sum, ms) => sum + ms, 0) + doneLatency;
    // ADR-0391 — the draft is withdrawn from the preview, the gate starts over
    // for the rewrite.
    const startRewrite = (result: Extract<IdentityGuardResult, { outcome: 'blocked' }>, extraMs: number): IdentityRewriteCause => {
      firstDraft = rewriteCause(result, latency() + extraMs);
      const shown = gate.releasedText.length;
      if (shown > 0) pending = [...pending, { type: 'text_retract', chars: shown }];
      gate = newGate();
      failure = undefined;
      judged = false;
      doneLatency = 0;
      logRewrite(speaker, `asked layer=${result.layer}${result.rule ? ` rule=${result.rule}` : ''}`);
      return firstDraft;
    };
    recordGate.offerIdentityRewrite(async (draft) => {
      if (!failure) {
        const out = note(await gate.finish());
        if (out) pending = [...pending, out];
      }
      if (failure) return failure.outcome === 'blocked' ? startRewrite(failure, 0) : undefined;
      if (gate.releasedText.length > 0) return undefined;
      // Nothing streamed through the gate (a fact check holds the preview until
      // the end): the draft is checked whole. A pass is not kept: `done`
      // checks what is delivered.
      const result = await emitter
        .guardFor()
        .check(draft, undefined, recordGate.consulted, recordGate.colleagueMessages, recordGate.teamKnowledge);
      if (result.outcome !== 'blocked') return undefined;
      emitter.reportGuardResult(result);
      return startRewrite(result, result.latencyMs);
    });
    const flush = (): ChatStreamEvent[] => {
      const out = pending;
      pending = [];
      return out;
    };
    const stream = recordGatesFor(guarded).runGenerator(recordGate, () => inner.chatStream(input, observer));
    for await (const event of stream) {
      yield* flush();
      if (event.type === 'text_delta') {
        if (failure) continue;
        const out = note(await gate.push(event.text));
        if (out) yield out;
        continue;
      }
      if (event.type === 'text_retract') {
        const dropReleased = gate.retract(event.chars);
        if (dropReleased > 0) yield { type: 'text_retract', chars: dropReleased };
        continue;
      }
      if (event.type !== 'done') {
        yield event;
        continue;
      }
      if (event.speaker?.kind === 'system' || !isAgentProse(event)) {
        // A draft the gate already stopped stays withheld from the record.
        void recordGate.resolve(
          failure
            ? { kept: false, guard: withFirstDraft(recordedGuardVerdict(failure, latency()), firstDraft) }
            : { kept: keptInRecord(event) },
        );
        yield event;
        continue;
      }
      if (!failure) {
        const out = note(await gate.finish());
        if (out) yield out;
      }
      if (!failure) {
        // `done.answer` is authoritative and may differ from the preview
        // (privacy render, folded disclosure): check what was not checked.
        const released = gate.releasedText;
        // The folded AI disclosure is the harness's sentence, not prose.
        const checked = withoutFoldedAiDisclosure(proseToCheck(event), event.aiDisclosure);
        const segment = checked.startsWith(released.trimEnd()) ? checked.slice(released.trimEnd().length) : undefined;
        const result = await emitter.guardFor(event.maskedValues).check(
          checked,
          segment !== undefined && released.length > 0 ? segment : undefined,
          recordGate.consulted,
          recordGate.colleagueMessages,
          recordGate.teamKnowledge,
        );
        emitter.reportGuardResult(result);
        doneLatency = result.latencyMs;
        judged = usedModelLayer(result);
        if (result.outcome !== 'pass') failure = result;
      }
      if (firstDraft) logRewrite(speaker, failure ? 'withheld' : 'kept');
      if (!failure) {
        void recordGate.resolve({
          kept: true,
          guard: withFirstDraft(
            {
              outcome: 'pass',
              layer: gate.usedModelLayer || judged ? 'model' : 'deterministic',
              latencyMs: latency(),
            },
            firstDraft,
          ),
        });
        yield event;
        continue;
      }
      const notice = withColleaguesNote(
        guardNotice(failure, speaker, input.locale ?? emitter.noticeLocale()),
        recordGate,
        event.contributions,
      );
      const { answer, system } = withheld(gate.releasedText, notice);
      void recordGate.resolve({ kept: false, guard: withFirstDraft(recordedGuardVerdict(failure, latency()), firstDraft) });
      yield {
        type: 'done',
        answer,
        toolCalls: event.toolCalls,
        iterations: event.iterations,
        ...(event.turnId ? { turnId: event.turnId } : {}),
        ...(event.aiDisclosure ? { aiDisclosure: event.aiDisclosure } : {}),
        ...(event.contributions ? { contributions: event.contributions } : {}),
        ...(system ? { speaker: SYSTEM_SPEAKER } : {}),
        systemNotice: notice,
        // A stopped turn stays marked stopped when its text is withheld.
        ...(event.stopped === true ? { stopped: true as const } : {}),
      };
    }
    yield* flush();
  }

  const guarded = new Proxy(inner, {
    get(target, prop, receiver) {
      if (prop === 'chat') return chat;
      if (prop === 'chatStream') return chatStream;
      const value: unknown = Reflect.get(target, prop, receiver);
      return typeof value === 'function' ? (value as (...a: unknown[]) => unknown).bind(target) : value;
    },
  });
  return markKernelBuilt ? markKernelBuilt(guarded) : guarded;
}
