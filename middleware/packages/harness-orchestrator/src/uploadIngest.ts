/**
 * ADR-0433 — an agent can keep uploads from its model (`agents.upload_ingest`).
 *
 * The turn decides once, when its message arrives, and records the value in
 * a module-private store; everything later in that turn (the ingest, the
 * reader tools, helpers, the CLI runtime, `turnUploads@1`) reads it from
 * here. The wrapper sits outside everything that reads the message (fast
 * lane, verifier, identity guard, runtime), so with `off`:
 *  - the `[attachments-info]` block is removed from the message and from the
 *    earlier turns a channel hands in;
 *  - inline and URL-only attachments are dropped (they yield no content);
 *  - one placeholder line per file stands in their place;
 *  - stored uploads stay on the input: the ingest binds them to the
 *    conversation and its sender (ADR-0178, ADR-0415) and reads nothing.
 */

import { AsyncLocalStorage } from 'node:async_hooks';

import {
  stripAttachmentsInfoBlock,
  uploadPlaceholderLines,
  type ChatAgent,
  type ChatStreamEvent,
  type ChatStreamObserver,
  type ChatTurnInput,
  type SemanticAnswer,
  type UploadPlaceholderFile,
} from '@idaria/channel-sdk';

export type UploadIngestValue = 'on' | 'off';

/** What one turn decided, and how many of its files it withheld from the model. */
export interface UploadIngestTurn {
  readonly ingest: UploadIngestValue;
  /** Files of this turn's message the model gets as a placeholder only. */
  readonly withheld: number;
}

// Module-private (see `conductorActionScope.ts` on global keys).
const store = new AsyncLocalStorage<UploadIngestTurn>();

/** The decision of the turn the current call runs in; `undefined` outside a turn. */
export function currentUploadIngest(): UploadIngestTurn | undefined {
  return store.getStore();
}

/**
 * Does the current turn keep uploads from its model? Outside a turn (no
 * decision) the answer is `false`: today's behaviour, which only a turn of
 * an agent with the setting `off` changes.
 */
export function uploadsWithheldFromModel(): boolean {
  return store.getStore()?.ingest === 'off';
}

/** Runs `fn` as a turn with `turn` decided. Kernel code only. */
export function runWithUploadIngest<T>(turn: UploadIngestTurn, fn: () => T): T {
  return store.run(Object.freeze({ ...turn }), fn);
}

/** ADR-0433 — the fixed answer of a reader tool on a turn that keeps uploads
 *  from its model. It says nothing about whether the key exists. */
export const UPLOADS_WITHHELD_TOOL_ANSWER =
  'Error: this agent does not read or transcribe files people send; their content is not available to you.';

/** The instruction the turn's model gets when it cannot see files (ADR-0433 §5). */
export const UPLOADS_WITHHELD_INSTRUCTION =
  'Files people send in this conversation are not shown to you: you see one line `[file received: #n, type, size]` per file, never its content or name. ' +
  'Do not describe, summarise or guess what a file contains. If someone asks what a file says, answer that you cannot see the content of files; ' +
  'tools of this agent may still pass a file on to the system it is meant for. ' +
  'Standing rules about upload notes in a message and about keeping storage keys or signed links of files in memory do not apply: none reach you.';

/** The two standing rules about the `[attachments-info]` block and about
 *  keeping `storage_key`/`signed_url` in memory (system prompt §11, §12). */
const UPLOAD_RULE_PREFIXES = ['11. **Anhang-Hinweis erkennen.**', '12. **Brand-Asset-Intent erkennen.**'] as const;
const FRESH_CHECK_BLOCK_MENTION = ' (inkl. eventuellem `[attachments-info]`-Block)';

/**
 * ADR-0433 — `text` (system prompt or per-turn hint) without the standing
 * rules and mentions that refer to the `[attachments-info]` block: on a turn
 * that keeps uploads from its model no such block or key reaches the model.
 */
export function withoutUploadBlockRules(text: string): string {
  const kept = text
    .split('\n')
    .filter((line) => !UPLOAD_RULE_PREFIXES.some((prefix) => line.startsWith(prefix)));
  return kept.join('\n').split(FRESH_CHECK_BLOCK_MENTION).join('');
}

/** The files of `input` the placeholder stands for: stored uploads and
 *  channel attachments, a file in both lists once (by name, as the ingest
 *  de-duplicates inline images). */
function filesOf(input: ChatTurnInput): UploadPlaceholderFile[] {
  const storedNames = new Set((input.storedAttachments ?? []).map((a) => a.fileName.trim().toLowerCase()));
  const stored = (input.storedAttachments ?? []).map((a) => ({
    mediaType: a.contentType,
    ...(typeof a.sizeBytes === 'number' ? { sizeBytes: a.sizeBytes } : {}),
  }));
  const attached = (input.attachments ?? [])
    .filter((a) => typeof a.name !== 'string' || !storedNames.has(a.name.trim().toLowerCase()))
    .map((a) => ({
      mediaType: a.mediaType,
      ...(typeof a.sizeBytes === 'number' ? { sizeBytes: a.sizeBytes } : {}),
    }));
  return [...stored, ...attached];
}

/**
 * The input a turn with `upload_ingest: off` runs on. Pure; exported for tests.
 * A turn without files and block keeps its message; it still gets the
 * instruction.
 */
export function withheldUploadsInput(input: ChatTurnInput): { input: ChatTurnInput; withheld: number } {
  const files = filesOf(input);
  // On a turn that keeps uploads from its model the block is cut by the
  // builder's shape, also without stated files (a Teams topic ask that
  // replays the original message after a restart; security review #2664).
  const stripped = stripAttachmentsInfoBlock(input.userMessage, 'builder-shape');
  const priorTurns = input.priorTurns?.map((turn) => {
    const userMessage = stripAttachmentsInfoBlock(turn.userMessage, 'builder-shape');
    return userMessage === turn.userMessage ? turn : { ...turn, userMessage };
  });
  const priorChanged = priorTurns?.some((turn, i) => turn !== input.priorTurns?.[i]) === true;
  // ADR-0433 §5 — every turn of such an agent is told, on every runtime:
  // kernel prose like `fixedSystemHint` (the in-process orchestrator and the
  // CLI runtime both read it).
  const fixedSystemHint = [input.fixedSystemHint?.trim(), UPLOADS_WITHHELD_INSTRUCTION]
    .filter((h): h is string => h !== undefined && h.length > 0)
    .join('\n\n');
  if (files.length === 0 && stripped === input.userMessage && !priorChanged) {
    return { input: { ...input, fixedSystemHint }, withheld: 0 };
  }
  const placeholders = uploadPlaceholderLines(files);
  const userMessage = placeholders.length > 0 ? `${stripped}\n\n${placeholders.join('\n')}` : stripped;
  const next: ChatTurnInput = { ...input, userMessage, fixedSystemHint };
  if (priorTurns !== undefined) next.priorTurns = priorTurns;
  // Inline bytes and URL-only files never reach the model and get no binding.
  delete next.attachments;
  return { input: next, withheld: files.length };
}

/** Reads the agent's setting; `undefined` = no database (no setting: `on`). */
export type UploadIngestDecider = () => Promise<UploadIngestValue>;

/**
 * Wraps an agent's chat agent so every turn decides `upload_ingest` once, at
 * the message's arrival, and runs under that decision. A proxy, like the
 * other layers of `finalize`: every other member (speaker, emitter, the
 * inner chain, tool lists) passes through unchanged.
 */
export function wrapChatAgentWithUploadIngest(inner: ChatAgent, decide: UploadIngestDecider): ChatAgent {
  const prepare = async (input: ChatTurnInput): Promise<{ input: ChatTurnInput; turn: UploadIngestTurn }> => {
    // A team lead's turn handed to a member: `off` holds when either has it.
    // The lead's layer already built the withheld input; keep it as it is.
    const outer = store.getStore();
    if (outer?.ingest === 'off') return { input, turn: outer };
    const ingest = await decide();
    if (ingest === 'on') return { input, turn: Object.freeze({ ingest, withheld: 0 }) };
    const withheld = withheldUploadsInput(input);
    return { input: withheld.input, turn: Object.freeze({ ingest, withheld: withheld.withheld }) };
  };
  const chat = async (input: ChatTurnInput): Promise<SemanticAnswer> => {
    const prepared = await prepare(input);
    return store.run(prepared.turn, () => inner.chat(prepared.input));
  };
  const chatStream = (input: ChatTurnInput, observer?: ChatStreamObserver): AsyncGenerator<ChatStreamEvent> => {
    // Decided at the first advance (like the other layers); every `next`,
    // `return` and `throw` reaches the inner stream under the decision.
    let started: Promise<{ stream: AsyncGenerator<ChatStreamEvent>; turn: UploadIngestTurn }> | undefined;
    const start = () =>
      (started ??= prepare(input).then((prepared) => ({
        turn: prepared.turn,
        stream: store.run(prepared.turn, () => inner.chatStream(prepared.input, observer)),
      })));
    const outer: AsyncGenerator<ChatStreamEvent> = {
      next: async (...args: [] | [unknown]) => {
        const { stream, turn } = await start();
        return store.run(turn, () => stream.next(...args));
      },
      return: async (value) => {
        if (started === undefined) return { done: true, value: value as never };
        const { stream, turn } = await started;
        return store.run(turn, () => stream.return(value));
      },
      throw: async (err: unknown) => {
        const { stream, turn } = await start();
        return store.run(turn, () => stream.throw(err));
      },
      [Symbol.asyncIterator]: () => outer,
      [Symbol.asyncDispose]: async () => {
        await outer.return(undefined as never);
      },
    };
    return outer;
  };
  return new Proxy(inner, {
    get(target, prop, receiver) {
      if (prop === 'chat') return chat;
      if (prop === 'chatStream') return chatStream;
      const value = Reflect.get(target, prop, receiver) as unknown;
      return typeof value === 'function' ? (value as (...a: unknown[]) => unknown).bind(target) : value;
    },
  });
}

/**
 * The decider for one agent: `on` without a reader (no database, no
 * setting), the stored value when it reads `on`/`off`, and `off` when the
 * read fails or yields nothing (fail closed: the file does not reach a model).
 */
export function uploadIngestDecider(
  read: ((slug: string) => Promise<UploadIngestValue | undefined>) | undefined,
  agentSlug: string,
  log: (line: string) => void = (m) => console.warn(m),
): UploadIngestDecider {
  if (read === undefined) return () => Promise.resolve('on');
  return async () => {
    try {
      return (await read(agentSlug)) ?? 'off';
    } catch (err) {
      log(`[upload-ingest] reading the setting of '${agentSlug}' failed, files stay from the model: ${err instanceof Error ? err.message : String(err)}`);
      return 'off';
    }
  };
}
