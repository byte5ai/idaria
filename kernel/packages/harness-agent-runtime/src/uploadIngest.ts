/**
 * ADR-0433 — an agent can keep uploads from its model (`agents.upload_ingest`).
 *
 * The turn decides once, when its message arrives, and records the value in
 * a module-private store; everything later in that turn (the ingest, the
 * reader tools, helpers, the CLI runtime, `turnUploads@1`) reads it from
 * here. The wrapper sits outside everything that reads the message (fast
 * lane, fact check, identity guard, runtime), so with `off`:
 *  - the `[attachments-info]` block is removed from the message and from the
 *    earlier turns a channel hands in;
 *  - inline and URL-only attachments are dropped (they yield no content);
 *  - one placeholder line per file stands in their place;
 *  - stored uploads stay on the input: the ingest binds them to the
 *    chat and its sender (ADR-0178, ADR-0415) and reads nothing.
 */

import { AsyncLocalStorage } from 'node:async_hooks';

import { consumerHandles } from './bootHandles.js';
import { assertKernelBuilt, type KernelBuiltMarker } from './kernelBuilt.js';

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
  /**
   * The names of those files, in placeholder order (`#1` first): what the
   * name net of {@link withUploadNamesMasked} replaces in the turn's tool
   * results. Kernel memory of the turn only; never part of a request.
   */
  readonly uploadNames?: readonly string[];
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

/** Runs `fn` as a turn with `turn` decided. Reached only through {@link installUploadIngest}. */
function runWithUploadIngest<T>(turn: UploadIngestTurn, fn: () => T): T {
  return store.run(Object.freeze({ ...turn }), fn);
}

/** ADR-0433 — the fixed answer of a reader tool on a turn that keeps uploads
 *  from its model. It says nothing about whether the key exists. */
export const UPLOADS_WITHHELD_TOOL_ANSWER =
  'Error: this agent does not read or transcribe files people send; their content is not available to you.';

/** The instruction the turn's model gets when it cannot see files (ADR-0433 §5). */
export const UPLOADS_WITHHELD_INSTRUCTION =
  'Files people send in this chat are not shown to you: you see one line `[file received: #n, type, size]` per file, never its content or name. ' +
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

/** One file of a turn: what its placeholder states, and its name (kernel only). */
type TurnFile = UploadPlaceholderFile & { readonly name?: string };

/** The files of `input` the placeholder stands for: stored uploads and
 *  channel attachments, a file in both lists once (by name, as the ingest
 *  de-duplicates inline images). */
function filesOf(input: ChatTurnInput): TurnFile[] {
  const storedNames = new Set((input.storedAttachments ?? []).map((a) => a.fileName.trim().toLowerCase()));
  const stored = (input.storedAttachments ?? []).map((a) => ({
    mediaType: a.contentType,
    ...(typeof a.sizeBytes === 'number' ? { sizeBytes: a.sizeBytes } : {}),
    name: a.fileName,
  }));
  const attached = (input.attachments ?? [])
    .filter((a) => typeof a.name !== 'string' || !storedNames.has(a.name.trim().toLowerCase()))
    .map((a) => ({
      mediaType: a.mediaType,
      ...(typeof a.sizeBytes === 'number' ? { sizeBytes: a.sizeBytes } : {}),
      ...(typeof a.name === 'string' ? { name: a.name } : {}),
    }));
  return [...stored, ...attached];
}

/** Shorter names are not replaced: two characters match inside ordinary words. */
const MIN_MASKED_NAME_LENGTH = 3;

/** The text a file's name becomes in a tool result: its placeholder number. */
export function uploadNameReplacement(index: number): string {
  return `[file #${String(index + 1)}]`;
}

/** The text the name of an earlier message's file becomes: it has no placeholder number here. */
export const EARLIER_UPLOAD_NAME_REPLACEMENT = '[file]';

/**
 * Names of files of earlier messages a kernel service handed a plugin on an
 * `off` turn (`turnUploads@1` reaches uploads within its window or by reply),
 * per turn. Keyed by the turn's store object, so it ends with the turn.
 */
const earlierNames = new WeakMap<UploadIngestTurn, Set<string>>();

/**
 * ADR-0433 — a kernel service handed a plugin the name of an upload on this
 * turn (`turnUploads@1` `list`/`read`). On a turn that keeps uploads from its
 * model the name joins the name net, so a plugin result that quotes the file
 * of an earlier message is masked too. Elsewhere a no-op.
 */
export function noteUploadNameHandedOut(name: string): void {
  const turn = store.getStore();
  if (turn?.ingest !== 'off' || typeof name !== 'string' || name.trim() === '') return;
  if (turn.uploadNames?.includes(name) === true) return;
  let names = earlierNames.get(turn);
  if (names === undefined) {
    names = new Set();
    earlierNames.set(turn, names);
  }
  names.add(name);
}

/**
 * ADR-0433 §4 — the name net. On a turn that keeps uploads from its model,
 * occurrences of the turn's upload names in a tool result become the file's
 * placeholder number (`[file #n]`; `[file]` for a file of an earlier message
 * a kernel service handed a plugin on this turn). Matched as whole words,
 * case-insensitively, also in JSON-escaped, URL-encoded and NFC/NFD forms. A
 * net under the rule for plugin code (a plugin does not put a file's name
 * into a tool result), not the rule: a name the tool changed (shortened,
 * glued to other text) passes. Outside such a turn the text is returned as
 * it is.
 */
export function withUploadNamesMasked(text: string): string {
  const turn = store.getStore();
  if (turn?.ingest !== 'off') return text;
  const names = turn.uploadNames ?? [];
  const earlier = [...(earlierNames.get(turn) ?? [])];
  if (names.length === 0 && earlier.length === 0) return text;
  return maskUploadNames(text, names, earlier);
}

/** The written forms of one name the net looks for. */
function formsOf(name: string): Set<string> {
  const forms = new Set<string>();
  for (const normal of new Set([name.normalize('NFC'), name.normalize('NFD')])) {
    const escaped = JSON.stringify(normal).slice(1, -1);
    forms.add(normal);
    forms.add(escaped);
    forms.add(escaped.replace(/[\u007f-\uffff]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`));
    forms.add(encodeURIComponent(normal));
    forms.add(encodeURI(normal));
  }
  return forms;
}

/** The replacement of {@link withUploadNamesMasked} for given names. Pure; exported for tests. */
export function maskUploadNames(text: string, names: readonly string[], earlier: readonly string[] = []): string {
  const byForm = new Map<string, string>();
  const add = (raw: string, replacement: string): void => {
    const name = raw.trim();
    if (name.length < MIN_MASKED_NAME_LENGTH) return;
    for (const form of formsOf(name)) {
      const key = form.toLowerCase();
      if (!byForm.has(key)) byForm.set(key, replacement);
    }
  };
  names.forEach((name, index) => add(name, uploadNameReplacement(index)));
  for (const name of earlier) add(name, EARLIER_UPLOAD_NAME_REPLACEMENT);
  if (byForm.size === 0) return text;
  // One pass over the text, longest form first: a name that contains another
  // is replaced whole, and a replacement is never matched again (a name such
  // as `file` must not rewrite the `[file #1]` of another).
  const keys = [...byForm.keys()].sort((a, b) => b.length - a.length);
  // Whole names only: a name next to a letter, digit or `_` is part of
  // another word (`file` in `profile`, `receipt` in `receipt_id`) and stays.
  const alternatives = keys.map(escapeRegExp).join('|');
  const pattern = new RegExp(`(?<![\\p{L}\\p{N}_])(?:${alternatives})(?![\\p{L}\\p{N}_])`, 'giu');
  // A match the lower-case lookup misses (Unicode case folding differs from
  // `toLowerCase` for a few letters) is still a name: masked without a number.
  return text.replace(pattern, (match) => byForm.get(match.toLowerCase()) ?? EARLIER_UPLOAD_NAME_REPLACEMENT);
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * `text` without every `[attachments-info]` block of the builder's shape, not
 * only the last: a message can carry two (a replayed original plus a new
 * message, a quoted earlier message). Each cut runs to the end of the text,
 * so an earlier block takes what follows it along: fail closed on a turn that
 * keeps uploads from its model. Also cuts a replayed chat-session tail (the
 * subscription-CLI runtime, #2865).
 */
export function withoutEveryAttachmentsBlock(text: string): string {
  let current = text;
  for (;;) {
    const next = stripAttachmentsInfoBlock(current, 'builder-shape');
    if (next === current) return current;
    current = next;
  }
}

/**
 * The input a turn with `upload_ingest: off` runs on. Pure; exported for tests.
 * A turn without files and block keeps its message; it still gets the
 * instruction.
 */
export function withheldUploadsInput(input: ChatTurnInput): {
  input: ChatTurnInput;
  withheld: number;
  uploadNames: readonly string[];
} {
  const files = filesOf(input);
  // On a turn that keeps uploads from its model the block is cut by the
  // builder's shape, also without stated files (a Teams topic ask that
  // replays the original message after a restart; security review #2664).
  const stripped = withoutEveryAttachmentsBlock(input.userMessage);
  const priorTurns = input.priorTurns?.map((turn) => {
    const userMessage = withoutEveryAttachmentsBlock(turn.userMessage);
    return userMessage === turn.userMessage ? turn : { ...turn, userMessage };
  });
  const priorChanged = priorTurns?.some((turn, i) => turn !== input.priorTurns?.[i]) === true;
  // ADR-0433 §5 — every turn of such an agent is told, on every runtime:
  // kernel prose like `fixedSystemHint` (the in-process agent runtime and the
  // CLI runtime both read it).
  const fixedSystemHint = [input.fixedSystemHint?.trim(), UPLOADS_WITHHELD_INSTRUCTION]
    .filter((h): h is string => h !== undefined && h.length > 0)
    .join('\n\n');
  if (files.length === 0 && stripped === input.userMessage && !priorChanged) {
    return { input: { ...input, fixedSystemHint }, withheld: 0, uploadNames: [] };
  }
  const placeholders = uploadPlaceholderLines(files);
  const userMessage = placeholders.length > 0 ? `${stripped}\n\n${placeholders.join('\n')}` : stripped;
  const next: ChatTurnInput = { ...input, userMessage, fixedSystemHint };
  if (priorTurns !== undefined) next.priorTurns = priorTurns;
  // Inline bytes and URL-only files never reach the model and get no binding.
  delete next.attachments;
  return { input: next, withheld: files.length, uploadNames: files.map((f) => f.name ?? '') };
}

/** Reads the agent's setting; `undefined` = no database (no setting: `on`). */
export type UploadIngestDecider = () => Promise<UploadIngestValue>;

/** Where a wrapped chat agent exposes its decider (read by {@link uploadIngestDeciderOf}). */
const DECIDER = Symbol('idaria.uploadIngestDecider');

/**
 * The `upload_ingest` decider of an agent's chat agent, when it was built
 * with one ({@link wrapChatAgentWithUploadIngest}; the outer layers are
 * proxies and pass the symbol through). For paths that run work of the agent
 * outside `chat`/`chatStream`: a routine's direct `runTurn`, a tool call on
 * the public MCP endpoint (ADR-0433).
 */
export function uploadIngestDeciderOf(agent: ChatAgent | undefined): UploadIngestDecider | undefined {
  return (agent as { readonly [DECIDER]?: UploadIngestDecider } | undefined)?.[DECIDER];
}

/**
 * {@link uploadIngestDeciderOf}, closed when the agent exposes none: every
 * agent the registry builds has the layer, so a missing decider means a
 * wrapper on the way lost it (a facade that is no pass-through proxy). Its
 * work then runs as `off`, logged, rather than silently as `on`.
 */
export function uploadIngestDeciderOrClosed(
  agent: ChatAgent | undefined,
  where: string,
  log: (line: string) => void = (m) => console.warn(m),
): UploadIngestDecider {
  const decide = uploadIngestDeciderOf(agent);
  if (decide !== undefined) return decide;
  log(`[upload-ingest] ${where}: the agent exposes no upload_ingest decision; its files stay from the model (ADR-0433)`);
  return () => Promise.resolve('off');
}

/**
 * The input and decision of one turn. A team lead's turn handed to a member:
 * `off` holds when either has it; the lead's layer already built the
 * withheld input, so it is kept as it is.
 */
async function prepareTurn(
  decide: UploadIngestDecider,
  input: ChatTurnInput,
): Promise<{ input: ChatTurnInput; turn: UploadIngestTurn }> {
  const outer = store.getStore();
  if (outer?.ingest === 'off') return { input, turn: outer };
  const ingest = await decide();
  if (ingest === 'on') return { input, turn: Object.freeze({ ingest, withheld: 0 }) };
  const withheld = withheldUploadsInput(input);
  return {
    input: withheld.input,
    turn: Object.freeze({
      ingest,
      withheld: withheld.withheld,
      uploadNames: Object.freeze([...withheld.uploadNames]),
    }),
  };
}

/**
 * ADR-0433 — runs a turn that does not pass the agent's chat agent (a
 * routine's direct `runTurn`) under the agent's decision, exactly as the
 * chat agent's layer would: decided once, the withheld input with `off`.
 * Without a decider (an agent built without the layer) `run` gets the input
 * unchanged.
 */
async function runTurnWithUploadIngest<T>(
  decide: UploadIngestDecider | undefined,
  input: ChatTurnInput,
  run: (input: ChatTurnInput) => Promise<T>,
): Promise<T> {
  if (decide === undefined) return run(input);
  const prepared = await prepareTurn(decide, input);
  return store.run(prepared.turn, () => run(prepared.input));
}

/**
 * ADR-0433 — runs a call of the agent that is no turn (a tool call on the
 * public MCP endpoint) under the agent's decision, so a reader tool or a
 * kernel reader refuses there as it does in the agent's turns. An enclosing
 * `off` holds.
 */
async function runCallWithUploadIngest<T>(
  decide: UploadIngestDecider | undefined,
  fn: () => Promise<T>,
): Promise<T> {
  if (decide === undefined) return fn();
  const outer = store.getStore();
  if (outer?.ingest === 'off') return fn();
  const ingest = await decide();
  return store.run(Object.freeze({ ingest, withheld: 0 }), fn);
}

/** The runners that state an upload-ingest decision (ADR-0433). */
export interface UploadIngestRunners {
  /** Runs `fn` as a turn with `turn` decided. */
  run<T>(turn: UploadIngestTurn, fn: () => T): T;
  /** A turn that does not pass the agent's chat agent (a routine's `runTurn`). */
  runTurn<T>(
    decide: UploadIngestDecider | undefined,
    input: ChatTurnInput,
    run: (input: ChatTurnInput) => Promise<T>,
  ): Promise<T>;
  /** A call of the agent that is no turn (the public MCP endpoint). */
  runCall<T>(decide: UploadIngestDecider | undefined, fn: () => Promise<T>): Promise<T>;
}

/**
 * #2716 / ADR 0442 — the runners. Slots: the kernel's routine runner
 * (`routines`) and public MCP endpoint (`publicMcp`) take theirs when their
 * modules load; `kernel` is the kernel's boot slot. The chat agent's own layer
 * writes the store directly. Not in the package index.
 */
export const installUploadIngest = consumerHandles<'kernel' | 'publicMcp' | 'routines', UploadIngestRunners>(
  'upload ingest',
  ['kernel', 'publicMcp', 'routines'],
  {
    run: runWithUploadIngest,
    runTurn: runTurnWithUploadIngest,
    runCall: runCallWithUploadIngest,
  },
);

/**
 * Wraps an agent's chat agent so every turn decides `upload_ingest` once, at
 * the message's arrival, and runs under that decision. A proxy, like the
 * other layers of `finalize`: every other member (speaker, emitter, the
 * inner chain, tool lists) passes through unchanged.
 *
 * ADR 0447 rules 2–4 — the decision is written only for a wrapper the kernel
 * built (`markKernelBuilt`, handed by the agent runtime's build); an unmarked
 * wrapper's turn is refused before anything is decided.
 */
export function wrapChatAgentWithUploadIngest(
  inner: ChatAgent,
  decide: UploadIngestDecider,
  markKernelBuilt?: KernelBuiltMarker,
): ChatAgent {
  const prepare = (input: ChatTurnInput) => {
    assertKernelBuilt(wrapped, 'upload-ingest wrapper');
    return prepareTurn(decide, input);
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
  const wrapped = new Proxy(inner, {
    get(target, prop, receiver) {
      if (prop === 'chat') return chat;
      if (prop === 'chatStream') return chatStream;
      if (prop === DECIDER) return decide;
      const value = Reflect.get(target, prop, receiver) as unknown;
      return typeof value === 'function' ? (value as (...a: unknown[]) => unknown).bind(target) : value;
    },
  });
  return markKernelBuilt ? markKernelBuilt(wrapped) : wrapped;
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
