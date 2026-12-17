/**
 * The person stops a subscription-CLI turn (`TurnStoppedError` on the outer
 * turn's abort signal): the child is ended, a loopback call it makes after
 * the stop does not run, and the turn ends with a `done` marked `stopped`
 * carrying the text shown so far, recorded with the stop marker.
 */
import { describe, it } from 'node:test';
import { strict as assert } from 'node:assert';
import { PassThrough } from 'node:stream';

import type { CliChatAgentDeps } from '../../packages/harness-agent-runtime/src/cliChatAgent.js';
import type { CliCompletedTurn } from '../../packages/harness-agent-runtime/src/cliTurnRecord.js';
import type { LoopbackDispatch } from '../../packages/harness-agent-runtime/src/cliMemoryTool.js';
import { turnContext, type TurnContextValue } from '../../packages/harness-agent-runtime/src/turnContext.js';
import { TurnStoppedError } from '../../packages/harness-agent-runtime/src/turnStop.js';
import type { ChatStreamEvent } from '../../packages/harness-channel-sdk/src/chatAgent.js';
import { CliChatAgent } from '../_helpers/kernelBuiltHoldersSrc.js';

function line(payload: unknown): string {
  return `${JSON.stringify(payload)}\n`;
}

describe('a stopped CLI turn', () => {
  it('ends the child, runs no further bridge call and keeps the shown text marked as stopped', async () => {
    const controller = new AbortController();
    const dispatched: string[] = [];
    const records: CliCompletedTurn[] = [];
    let loopback: LoopbackDispatch | undefined;
    let refused: string | undefined;
    const agent = new CliChatAgent({
      dispatch: {
        listDispatchableToolSpecs: () => [],
        dispatch: async (name: string) => {
          dispatched.push(name);
          return { content: 'created' };
        },
      } as unknown as CliChatAgentDeps['dispatch'],
      createLoopbackServer: ((serverDeps: { dispatch: LoopbackDispatch }) => {
        loopback = serverDeps.dispatch;
        return {
          start: async () => ({ url: 'http://127.0.0.1:1/mcp', port: 1, bearer: 'bearer' }),
          stop: async () => {},
        };
      }) as unknown as CliChatAgentDeps['createLoopbackServer'],
      resolveCliVersion: async () => '2.1.187',
      logger: { info: () => undefined, warn: () => undefined },
      recordDegradedTurn: async (_input, turn) => {
        records.push(turn);
        return { turnId: 'row-1' };
      },
      spawnFn: ((_bin: string, _argv: string[]) => {
        const stdout = new PassThrough();
        const stderr = new PassThrough();
        const stdin = new PassThrough();
        const child = Object.assign(new PassThrough(), {
          stdin,
          stdout,
          stderr,
          exitCode: null as number | null,
          signalCode: null as NodeJS.Signals | null,
          kill: () => {
            if (child.exitCode === null) {
              child.exitCode = 143;
              stdout.end();
              stderr.end();
              child.emit('close', 143, null);
            }
            return true;
          },
        });
        stdin.resume();
        stdin.on('finish', () => {
          void (async () => {
            stdout.write(line({ type: 'stream_event', event: { type: 'message_start' } }));
            stdout.write(
              line({
                type: 'stream_event',
                event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'Searching first.' } },
              }),
            );
            await new Promise((resolve) => setTimeout(resolve, 20));
            // The person presses Stop; the child still tries to create the routine.
            controller.abort(new TurnStoppedError());
            const result = await loopback!.dispatch('create_routine', {}, undefined as never);
            refused = result.content;
          })();
        });
        return child;
      }) as unknown as CliChatAgentDeps['spawnFn'],
    });

    const events: ChatStreamEvent[] = [];
    const outer = { abortSignal: controller.signal } as unknown as TurnContextValue;
    for await (const ev of turnContext.runGenerator(outer, () =>
      agent.chatStream({ userMessage: 'Search, then create the routine.', sessionScope: 's-cli-stop' }),
    )) {
      events.push(ev);
    }

    const done = events.find((e) => e.type === 'done');
    assert.ok(done && done.type === 'done');
    assert.equal(done.stopped, true);
    assert.match(done.answer, /Searching first\./);
    assert.equal(events.some((e) => e.type === 'error'), false);
    await new Promise((resolve) => setTimeout(resolve, 10));
    assert.deepEqual(dispatched, [], 'the bridge call after the stop never runs');
    assert.match(refused ?? '', /^Error: the person stopped this turn/);

    assert.equal(records.length, 1);
    assert.equal(records[0]!.stopped, true);
    assert.equal(records[0]!.shownAnswer, 'Searching first.');
    assert.match(records[0]!.answer, /^Searching first\.\n\n\[The person stopped this turn/);
  });
  it('starts no CLI child when the stop came before the spawn', async () => {
    const controller = new AbortController();
    controller.abort(new TurnStoppedError());
    let spawned = 0;
    const records: CliCompletedTurn[] = [];
    const agent = new CliChatAgent({
      dispatch: {
        listDispatchableToolSpecs: () => [],
        dispatch: async () => ({ content: 'ran' }),
      } as unknown as CliChatAgentDeps['dispatch'],
      createLoopbackServer: (() => ({
        start: async () => ({ url: 'http://127.0.0.1:1/mcp', port: 1, bearer: 'bearer' }),
        stop: async () => {},
      })) as unknown as CliChatAgentDeps['createLoopbackServer'],
      resolveCliVersion: async () => '2.1.187',
      logger: { info: () => undefined, warn: () => undefined },
      recordDegradedTurn: async (_input, turn) => {
        records.push(turn);
        return { turnId: 'row-2' };
      },
      spawnFn: (() => {
        spawned += 1;
        throw new Error('no child may start after a stop');
      }) as unknown as CliChatAgentDeps['spawnFn'],
    });

    const events: ChatStreamEvent[] = [];
    const outer = { abortSignal: controller.signal } as unknown as TurnContextValue;
    for await (const ev of turnContext.runGenerator(outer, () =>
      agent.chatStream({ userMessage: 'Create the routine.', sessionScope: 's-cli-stop-early' }),
    )) {
      events.push(ev);
    }

    assert.equal(spawned, 0);
    const done = events.find((e) => e.type === 'done');
    assert.ok(done && done.type === 'done');
    assert.equal(done.stopped, true);
    assert.equal(done.answer, '');
    assert.equal(records[0]?.stopped, true);
  });
});
