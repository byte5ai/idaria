/**
 * #2857 / PRV-13 — how a subscription-CLI turn's row is stamped. Since
 * ADR-0195 a CLI turn that ran under its own privacy handle and handed its
 * wire texts (`wireView`) is stored protected, with the masked view; a CLI
 * turn without a handle, or without a wire view, is stored `unprotected`
 * with no masked view. Drives the REAL `AgentRuntime.recordCliTurn`; only the
 * session logger and the privacy handle are recording stubs.
 */
import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';

import type { PrivacyTurnHandle } from '../../packages/harness-agent-runtime/src/privacyHandle.js';
import { NativeToolRegistry } from '../../packages/harness-agent-runtime/src/nativeToolRegistry.js';
import type { SessionLogger } from '../../packages/harness-agent-runtime/src/sessionLogger.js';
import { turnContext } from '../../packages/harness-agent-runtime/src/turnContext.js';
import { AgentRuntime } from '../_helpers/kernelBuiltHoldersSrc.js';

type AgentRuntimeOptions = ConstructorParameters<typeof AgentRuntime>[0];
type CliTurn = Parameters<AgentRuntime['recordCliTurn']>[1];

interface LoggedRow {
  readonly userMessage: string;
  readonly assistantAnswer: string;
  readonly unprotected?: boolean;
  readonly maskedView?: { readonly userMessage: string; readonly assistantAnswer: string };
}

const INPUT = { userMessage: 'Was verdient Erika Mustermann?', sessionScope: 'scope-2857' };
const ANSWER = 'Erika Mustermann verdient 4.000 EUR.';
const WIRE = { userMessage: 'Was verdient [[PERSON_1]]?', answer: '[[PERSON_1]] verdient 4.000 EUR.' };

function setup(): { agentRuntime: AgentRuntime; rows: LoggedRow[] } {
  const rows: LoggedRow[] = [];
  const sessionLogger = {
    log: (entry: LoggedRow) => {
      rows.push(entry);
      return Promise.resolve({ turnExternalId: `turn:cli:${String(rows.length)}` });
    },
    amendTurn: () => Promise.resolve(),
  } as unknown as SessionLogger;
  const agentRuntime = new AgentRuntime({
    provider: { id: 'anthropic' } as never,
    model: 'test',
    maxTokens: 1024,
    maxToolIterations: 2,
    domainTools: [],
    nativeToolRegistry: new NativeToolRegistry(),
    sessionLogger,
  } as AgentRuntimeOptions);
  return { agentRuntime, rows };
}

function cliTurn(wireView?: typeof WIRE): CliTurn {
  return {
    turnId: 'cli-turn-2857',
    answer: ANSWER,
    toolCalls: 0,
    iterations: 1,
    runTrace: { scope: INPUT.sessionScope, iterations: 1, model: 'test', calls: [] } as never,
    ...(wireView !== undefined ? { wireView } : {}),
  } as CliTurn;
}

const handle = {
  hasBypassed: () => false,
  snapshotPromptRestorer: () => undefined,
} as unknown as PrivacyTurnHandle;

function underHandle<T>(run: () => Promise<T>): Promise<T> {
  return turnContext.run({ privacyHandle: handle } as unknown as Parameters<typeof turnContext.run>[0], run);
}

describe('#2857 — CLI turn stamping (PRV-13, ADR-0195)', () => {
  it('a CLI turn under its own handle with a wire view is stored protected, with the masked view', async () => {
    const { agentRuntime, rows } = setup();

    await underHandle(() => agentRuntime.recordCliTurn(INPUT, cliTurn(WIRE)));

    assert.equal(rows.length, 1);
    const row = rows[0]!;
    assert.equal(row.unprotected, false, 'a shielded CLI turn must not be stamped unprotected');
    assert.deepEqual(row.maskedView, { userMessage: WIRE.userMessage, assistantAnswer: WIRE.answer });
    assert.equal(row.assistantAnswer, ANSWER, 'the row keeps the real answer');
  });

  it('a CLI turn without a handle is stored unprotected, without a masked view', async () => {
    const { agentRuntime, rows } = setup();

    await agentRuntime.recordCliTurn(INPUT, cliTurn(WIRE));

    assert.equal(rows.length, 1);
    assert.equal(rows[0]!.unprotected, true);
    assert.equal(rows[0]!.maskedView, undefined);
  });

  it('a CLI turn with a handle but no wire view is stored unprotected, without a masked view', async () => {
    const { agentRuntime, rows } = setup();

    await underHandle(() => agentRuntime.recordCliTurn(INPUT, cliTurn()));

    assert.equal(rows.length, 1);
    assert.equal(rows[0]!.unprotected, true);
    assert.equal(rows[0]!.maskedView, undefined);
  });
});
