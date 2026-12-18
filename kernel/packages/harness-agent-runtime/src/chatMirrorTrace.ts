import { AsyncLocalStorage } from 'node:async_hooks';

import type { ChatStreamEvent } from '@idaria/channel-sdk';
import type { Speaker } from '@idaria/plugin-api';

import type { ChatHelperEvent, ChatToolEvent } from './chatSessionStore.js';
import { runGeneratorInStore } from './generatorInStore.js';

/** What a web chat message shows beside its text. */
export interface ChatMirrorShown {
  readonly speaker?: Speaker;
  readonly tools?: ChatToolEvent[];
}

type SubEvent = Extract<ChatStreamEvent, { type: 'sub_iteration' | 'sub_tool_use' | 'sub_tool_result' }>;

function helperEvent(event: SubEvent, at: number): ChatHelperEvent {
  switch (event.type) {
    case 'sub_iteration':
      return { kind: 'iteration', at, iteration: event.iteration };
    case 'sub_tool_use':
      return { kind: 'tool_use', at, id: event.id, name: event.name, input: event.input };
    case 'sub_tool_result':
      return {
        kind: 'tool_result',
        at,
        id: event.id,
        output: event.output,
        durationMs: event.durationMs,
        isError: event.isError,
      };
  }
}

/**
 * What one web chat turn showed, kept by the chat route while the turn runs:
 * the speaker and the tool trace, folded from the stream's events the way the
 * browser folds them. The session logger writes it with the turn it mirrors
 * into the stored chat, so a chat nobody was watching still shows who
 * answered and what ran.
 *
 * Only events the stream released are noted: a tool output held back from
 * the client is not in the trace either.
 *
 * The mirror is written before the stream ends, so events can follow it (a
 * held tool result, the speaker on `done`). {@link settle} writes what the
 * mirror did not have yet.
 */
export class ChatMirrorTrace {
  #tools: ChatToolEvent[] = [];
  #mirrored: { readonly written: string; readonly complete: (shown: ChatMirrorShown) => Promise<void> } | undefined;

  constructor(
    public speaker?: Speaker,
    private readonly now: () => number = Date.now,
  ) {}

  /** Fold one stream event into the trace; other events change nothing. */
  note(event: ChatStreamEvent): void {
    switch (event.type) {
      case 'tool_use':
        this.#tools = [
          ...this.#tools,
          { id: event.id, name: event.name, input: event.input, startedAt: this.now(), subEvents: [] },
        ];
        return;
      case 'tool_result':
        this.#tools = this.#tools.map((tool) =>
          tool.id === event.id
            ? { ...tool, output: event.output, durationMs: event.durationMs, isError: event.isError ?? false }
            : tool,
        );
        return;
      case 'sub_iteration':
      case 'sub_tool_use':
      case 'sub_tool_result': {
        const sub = helperEvent(event, this.now());
        this.#tools = this.#tools.map((tool) =>
          tool.id === event.parentId ? { ...tool, subEvents: [...(tool.subEvents ?? []), sub] } : tool,
        );
        return;
      }
      case 'done':
        if (event.speaker !== undefined) this.speaker = event.speaker;
        return;
      default:
        return;
    }
  }

  /** The trace as it stands, as its own copy. */
  shown(): ChatMirrorShown {
    return {
      ...(this.speaker !== undefined ? { speaker: this.speaker } : {}),
      ...(this.#tools.length > 0 ? { tools: structuredClone(this.#tools) } : {}),
    };
  }

  /** The mirror wrote `shown`; `complete` rewrites what that message shows. */
  mirrored(shown: ChatMirrorShown, complete: (shown: ChatMirrorShown) => Promise<void>): void {
    this.#mirrored = { written: JSON.stringify(shown), complete };
  }

  /** Once the turn has ended: write what the mirror did not have yet. */
  async settle(): Promise<void> {
    const mirrored = this.#mirrored;
    if (mirrored === undefined) return;
    const shown = this.shown();
    const written = JSON.stringify(shown);
    if (written === mirrored.written) return;
    await mirrored.complete(shown);
    this.#mirrored = { ...mirrored, written };
  }
}

const traces = new AsyncLocalStorage<ChatMirrorTrace>();

/** The trace of the web chat turn running here; undefined outside one. */
export function currentChatMirrorTrace(): ChatMirrorTrace | undefined {
  return traces.getStore();
}

export function runWithChatMirrorTrace<T>(trace: ChatMirrorTrace, fn: () => T): T {
  return traces.run(trace, fn);
}

export function runGeneratorWithChatMirrorTrace<T>(
  trace: ChatMirrorTrace,
  make: () => AsyncIterable<T>,
): AsyncGenerator<T> {
  return runGeneratorInStore(traces, trace, make);
}
