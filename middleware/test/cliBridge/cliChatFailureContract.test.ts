/**
 * ADR-0404 for the subscription-CLI runtime: a `CliChatAgent` turn ends in
 * the same three ways as an in-process one, on both entry points.
 *
 * | Outcome                                  | chatStream()                         | chat()                          |
 * |------------------------------------------|--------------------------------------|---------------------------------|
 * | bridge tool committed, then the CLI died | `done` degraded + tools + reference  | resolves with the same fields   |
 * | failed, nothing committed                | `error` + reference + stage, public  | rejects with `ChatTurnError`    |
 *
 * "Committed" is decided at the loopback dispatch: a call that returned to the
 * child without an error counts, whatever the CLI prints afterwards.
 */
import { describe, it } from 'node:test';
import { strict as assert } from 'node:assert';
import { PassThrough } from 'node:stream';

import { CliChatAgent } from '../../packages/harness-orchestrator/src/cliChatAgent.js';
import type {
  CliChatAgentDeps,
  CliSpawnLogger,
} from '../../packages/harness-orchestrator/src/cliChatAgent.js';
import type { CliCompletedTurn } from '../../packages/harness-orchestrator/src/cliTurnRecord.js';
import type { LoopbackDispatch } from '../../packages/harness-orchestrator/src/cliMemoryTool.js';
import type { ToolDispatchResult } from '../../packages/harness-orchestrator/src/toolDispatchService.js';
import { turnFailureCauseOf } from '../../packages/harness-orchestrator/src/turnFailure.js';
import type {
  ChatStreamEvent,
  ChatTurnInput,
} from '../../packages/harness-channel-sdk/src/chatAgent.js';
import type { SemanticAnswer } from '../../packages/harness-channel-sdk/src/outgoing.js';
import { isChatTurnError } from '../../packages/harness-channel-sdk/src/chatTurnError.js';
import type { CliTurnPrivacy } from '../../packages/harness-orchestrator/src/cliTurnPrivacy.js';
import type { PrivacyTurnHandle } from '../../packages/harness-orchestrator/src/privacyHandle.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const SECRETS = ['internal.example', 'sk-ant-SECRET', 'ops@example.com', 'Not logged in'];

function line(payload: unknown): string {
  return `${JSON.stringify(payload)}\n`;
}

/** The CLI's own model call failed (stage `model`), with secrets in its text. */
const TERMINAL_ERROR = line({
  type: 'result',
  subtype: 'success',
  is_error: true,
  result: 'Not logged in · see https://internal.example/x token sk-ant-SECRET mail ops@example.com',
  num_turns: 1,
});

interface Scenario {
  /** Calls the child "makes" over the loopback server before it fails. */
  readonly calls?: ReadonlyArray<{ readonly name: string; readonly result: ToolDispatchResult }>;
  readonly lines?: readonly string[];
  readonly exitCode?: number;
  readonly stderr?: string;
  /** The child never answers: the idle timeout ends the turn. */
  readonly hang?: boolean;
  /**
   * Calls the child starts but does not wait for before it exits: `delayMs`
   * until the dispatch returns, `never` for one that never returns.
   */
  readonly detached?: ReadonlyArray<{ readonly name: string; readonly delayMs?: number; readonly never?: boolean }>;
}

interface Harness {
  readonly agent: CliChatAgent;
  readonly warnings: Array<{ message: string; meta?: Record<string, unknown> }>;
  readonly degradedRecords: CliCompletedTurn[];
}

function harness(scenario: Scenario, extra: Partial<CliChatAgentDeps> = {}): Harness {
  const warnings: Harness['warnings'] = [];
  const degradedRecords: CliCompletedTurn[] = [];
  const logger: CliSpawnLogger = {
    info: () => undefined,
    warn: (message, meta) => warnings.push({ message, ...(meta ? { meta } : {}) }),
  };
  const results = new Map((scenario.calls ?? []).map((c) => [c.name, c.result]));
  const detached = new Map((scenario.detached ?? []).map((c) => [c.name, c]));
  let loopback: LoopbackDispatch | undefined;
  const agent = new CliChatAgent({
    dispatch: {
      listDispatchableToolSpecs: () => [],
      dispatch: async (name: string) => {
        const slow = detached.get(name);
        if (slow?.never) return new Promise<ToolDispatchResult>(() => undefined);
        if (slow?.delayMs !== undefined) await new Promise((r) => setTimeout(r, slow.delayMs));
        return results.get(name) ?? { content: 'ok' };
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
    logger,
    recordDegradedTurn: async (_input, turn) => {
      degradedRecords.push(turn);
      return { turnId: 'row-1' };
    },
    ...(scenario.hang ? { idleTimeoutMs: 30 } : {}),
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
          // The child calls its tools over the loopback server first.
          for (const call of scenario.calls ?? []) {
            await loopback!.dispatch(call.name, {}, undefined as never);
          }
          for (const call of scenario.detached ?? []) {
            void loopback!.dispatch(call.name, {}, undefined as never);
          }
          if (scenario.hang) return;
          stdout.end((scenario.lines ?? []).join(''));
          stderr.end(scenario.stderr ?? '');
          child.exitCode = scenario.exitCode ?? 0;
          child.emit('close', scenario.exitCode ?? 0, null);
        })();
      });
      return child;
    }) as unknown as CliChatAgentDeps['spawnFn'],
    ...extra,
  });
  return { agent, warnings, degradedRecords };
}

const INPUT: ChatTurnInput = { userMessage: 'Lege die Routine an.', sessionScope: 's-cli' };

async function viaChat(agent: CliChatAgent, input = INPUT): Promise<{ answer?: SemanticAnswer; error?: unknown }> {
  try {
    return { answer: await agent.chat(input) };
  } catch (error) {
    return { error };
  }
}

async function viaStream(agent: CliChatAgent, input = INPUT): Promise<ChatStreamEvent> {
  const events: ChatStreamEvent[] = [];
  for await (const event of agent.chatStream(input)) events.push(event);
  const terminal = events.filter((e) => e.type === 'done' || e.type === 'error');
  assert.equal(terminal.length, 1, 'the stream ends in exactly one done or error');
  return terminal[0]!;
}

function assertNoSecrets(text: string): void {
  for (const secret of SECRETS) assert.ok(!text.includes(secret), `leaks "${secret}": ${text}`);
}

const CRASH_AFTER_TOOLS: Scenario = {
  calls: [
    { name: 'create_routine', result: { content: 'created' } },
    { name: 'list_routines', result: { content: 'Error: list failed' } },
    { name: 'notify', result: { content: 'boom', isError: true } },
    { name: 'create_routine', result: { content: 'created again' } },
    { name: 'send_mail', result: { content: 'sent' } },
  ],
  exitCode: 1,
  stderr: 'fatal: socket hang up at https://internal.example token sk-ant-SECRET',
};

describe('ADR-0404 — CliChatAgent: a bridge tool committed, then the CLI failed', () => {
  it('chat() resolves degraded: distinct tools in commit order, reference, localized notice', async () => {
    const { agent, degradedRecords, warnings } = harness(CRASH_AFTER_TOOLS);
    const { answer, error } = await viaChat(agent);
    assert.equal(error, undefined, 'a committed tool is never reported as a failure (#506)');
    assert.ok(answer);
    assert.equal(answer.degraded, true);
    // `Error:` results and error results never count; duplicates count once.
    assert.deepEqual(answer.committedTools, ['create_routine', 'send_mail']);
    assert.match(answer.correlationId ?? '', UUID);
    assert.match(answer.text, /^Dieser Turn wurde nicht abgeschlossen\./);
    assert.ok(answer.text.includes('create_routine, send_mail'));
    assert.ok(answer.text.includes(answer.correlationId!));
    assertNoSecrets(answer.text);
    assert.doesNotMatch(answer.text, /socket hang up|<turn-incomplete/);

    // The row keeps the language-free marker; its run trace the detail.
    assert.equal(degradedRecords.length, 1);
    const row = degradedRecords[0]!;
    assert.equal(
      row.answer,
      `<turn-incomplete tools="create_routine,send_mail" ref="${answer.correlationId}"></turn-incomplete>`,
    );
    assert.equal(row.turnId, answer.correlationId);
    assert.equal(row.runTrace.status, 'error');
    assert.match(row.runTrace.error ?? '', /socket hang up/);
    // The server log carries the original under the reference.
    assert.ok(
      warnings.some(
        (w) =>
          w.message === 'turn failed after committed tools' &&
          w.meta?.['correlationId'] === answer.correlationId &&
          String(w.meta?.['error']).includes('socket hang up'),
      ),
    );
  });

  it('chatStream() ends in the same degraded done, without the failure text on the wire', async () => {
    const { agent } = harness(CRASH_AFTER_TOOLS);
    const terminal = await viaStream(agent, { ...INPUT, userMessage: 'Create the routine.' });
    assert.equal(terminal.type, 'done');
    if (terminal.type !== 'done') return;
    assert.equal(terminal.degraded, true);
    assert.deepEqual(terminal.committedTools, ['create_routine', 'send_mail']);
    assert.match(terminal.correlationId ?? '', UUID);
    assert.equal(terminal.turnId, 'row-1');
    assertNoSecrets(JSON.stringify(terminal));
    assert.doesNotMatch(JSON.stringify(terminal), /socket hang up/);
    assert.match(String((turnFailureCauseOf(terminal) as Error).message), /socket hang up/);
  });

  it('the notice follows the turn language (noticeLocale)', async () => {
    const { agent } = harness(CRASH_AFTER_TOOLS, { noticeLocale: () => 'en' });
    const { answer } = await viaChat(agent);
    assert.match(answer?.text ?? '', /^This turn did not finish\./);
  });
});

describe('ADR-0404 — CliChatAgent: failed, nothing committed', () => {
  it('chat() rejects with a branded ChatTurnError: stage model, reference, original only in cause', async () => {
    const { agent, warnings } = harness({ lines: [TERMINAL_ERROR], exitCode: 1 });
    const { error } = await viaChat(agent);
    assert.ok(isChatTurnError(error), 'branded, recognised without instanceof');
    assert.equal(error.stage, 'model');
    assert.match(error.correlationId ?? '', UUID);
    assertNoSecrets(error.message);
    assert.ok(error.message.includes(error.correlationId!));
    const cause = (error as Error & { cause?: unknown }).cause;
    assert.ok(cause instanceof Error);
    assert.match(cause.message, /Not logged in/);
    assert.ok(
      warnings.some((w) => w.message === 'turn failed' && w.meta?.['correlationId'] === error.correlationId),
      'logged once under the reference',
    );
  });

  it('a tool call that returned an error does not make the turn degraded', async () => {
    const { agent, degradedRecords } = harness({
      calls: [{ name: 'create_routine', result: { content: 'nope', isError: true } }],
      lines: [TERMINAL_ERROR],
      exitCode: 1,
    });
    const { error } = await viaChat(agent);
    assert.ok(isChatTurnError(error));
    assert.equal(degradedRecords.length, 0);
  });

  it('chatStream() yields one error with reference, stage and the public sentence', async () => {
    const { agent } = harness({ lines: [TERMINAL_ERROR], exitCode: 1 });
    const terminal = await viaStream(agent);
    assert.equal(terminal.type, 'error');
    if (terminal.type !== 'error') return;
    assert.equal(terminal.stage, 'model');
    assert.match(terminal.correlationId ?? '', UUID);
    assert.equal(
      terminal.message,
      'Deine Anfrage ist fehlgeschlagen. Es wurde keine Aktion abgeschlossen. ' +
        'Der Aufruf beim KI-Anbieter ist fehlgeschlagen (nicht erreichbar, überlastet, ausgebremst oder abgelehnt). ' +
        `Referenz: ${terminal.correlationId}`,
    );
    assertNoSecrets(JSON.stringify(terminal));
    const cause = turnFailureCauseOf(terminal);
    assert.ok(isChatTurnError(cause), 'server-side readers get the branded failure');
    assert.match(String(((cause as Error & { cause?: unknown }).cause as Error).message), /Not logged in/);
  });

  it('English turn: the English sentence', async () => {
    const { agent } = harness({ lines: [TERMINAL_ERROR], exitCode: 1 }, { noticeLocale: () => 'en-GB' });
    const terminal = await viaStream(agent);
    assert.equal(terminal.type, 'error');
    if (terminal.type === 'error') {
      assert.match(terminal.message, /^Your request failed\. No action was completed\. The call to the AI provider failed /);
    }
  });

  it('a non-zero exit with stderr is stage internal and never shows stderr', async () => {
    const { agent } = harness({ exitCode: 2, stderr: 'panic at https://internal.example sk-ant-SECRET' });
    const { error } = await viaChat(agent);
    assert.ok(isChatTurnError(error));
    assert.equal(error.stage, 'internal');
    assertNoSecrets(error.message);
  });

  it('the idle timeout is stage limit', async () => {
    const { agent } = harness({ hang: true });
    const { error } = await viaChat(agent);
    assert.ok(isChatTurnError(error));
    assert.equal(error.stage, 'limit');
  });
});

describe('ADR-0404 — CliChatAgent: review follow-ups', () => {
  it('a bridge call still running when the CLI dies is waited for and makes the turn degraded', async () => {
    const { agent } = harness({ detached: [{ name: 'create_routine', delayMs: 60 }], exitCode: 1 });
    const { answer, error } = await viaChat(agent);
    assert.equal(error, undefined);
    assert.deepEqual(answer?.committedTools, ['create_routine']);
  });

  it('a bridge call that never returns counts as committed (outcome unknown), never "nothing ran"', async () => {
    const { agent } = harness({ detached: [{ name: 'send_mail', never: true }], exitCode: 1 });
    const { answer, error } = await viaChat(agent);
    assert.equal(error, undefined);
    assert.equal(answer?.degraded, true);
    assert.deepEqual(answer?.committedTools, ['send_mail']);
  });

  it('the CLI turn cap (error_max_turns) is stage limit', async () => {
    const maxTurns = line({ type: 'result', subtype: 'error_max_turns', is_error: true, result: 'too many', num_turns: 9 });
    const { agent } = harness({ lines: [maxTurns], exitCode: 1 });
    const { error } = await viaChat(agent);
    assert.ok(isChatTurnError(error));
    assert.equal(error.stage, 'limit');
  });

  it('an answer Privacy Shield v4 already rendered stays the answer of a degraded turn', async () => {
    const privacy: CliTurnPrivacy = {
      handle: { name: 'h' } as unknown as PrivacyTurnHandle,
      tools: [],
      directive: 'D',
      maskUserMessage: async (text) => text,
      maskRecalled: async (text) => text,
      wrapDispatch: (base) => base,
      streamRestorer: async () => undefined,
      releaseAnswer: async () => ({ answer: '| Name | Rolle |', answerSource: 'privacy-render' }),
      finalize: async () => ({}),
      refusalFor: () => undefined,
    };
    const { agent } = harness(
      { calls: [{ name: 'v4_render_answer', result: { content: 'rendered' } }], exitCode: 1 },
      { privacyGuarded: () => true, turnPrivacy: () => privacy, policyEnv: {} },
    );
    const terminal = await viaStream(agent);
    assert.equal(terminal.type, 'done');
    if (terminal.type !== 'done') return;
    assert.equal(terminal.answer, '| Name | Rolle |');
    assert.equal(terminal.answerSource, 'privacy-render');
    assert.equal(terminal.degraded, true);
    assert.deepEqual(terminal.committedTools, ['v4_render_answer']);
  });

  it('chat() of a degraded turn carries no Connect cards or contributions', async () => {
    const { agent } = harness(CRASH_AFTER_TOOLS);
    const { answer } = await viaChat(agent);
    assert.equal(answer?.mcpConnectRequired, undefined);
    assert.equal(answer?.contributions, undefined);
  });
});
