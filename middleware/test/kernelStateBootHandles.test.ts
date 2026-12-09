// #2716 (ADR 0442 rule 14) — the remaining writers of kernel state are
// one-time boot handles. The package index exports none of them; every slot of
// every installer is taken once the package index, the kernel modules that
// write and the kernel's boot (`closeKernelSlots`) have loaded, so a later take
// throws instead of handing out the writer.
//
// This file must not import `test/_helpers/kernelBootHandles*.ts`: those take
// the `kernel` slots this test expects the boot to close.

import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';

import * as orchestratorIndex from '@idaria/orchestrator';
import { installActingAgent } from '@idaria/orchestrator/dist/actingAgent.js';
import { installChannelAttestation } from '@idaria/orchestrator/dist/attestedChannelTurn.js';
import { oneTimeHandle, consumerHandles } from '@idaria/orchestrator/dist/bootHandles.js';
import { installDatasetVaultKeyFallback } from '@idaria/orchestrator/dist/datasetLinkKey.js';
import { installSeededDiscretion } from '@idaria/orchestrator/dist/discretion/seededTurn.js';
import { installAnswerRecordGates } from '@idaria/orchestrator/dist/identityGuard/answerRecordGate.js';
import { installMcpAuthPromptRecorder } from '@idaria/orchestrator/dist/mcp/mcpAuthPromptMint.js';
import { installSharedMcpInputReplayer } from '@idaria/orchestrator/dist/mcp/pendingMcpInput.js';
import { installMcpKgIngestServers } from '@idaria/orchestrator/dist/mcpKgIngest.js';
import { installMcpPrivacyBypassServers } from '@idaria/orchestrator/dist/mcpPrivacyBypass.js';
import { installRoutedSenders } from '@idaria/orchestrator/dist/routing/routedSender.js';
import {
  installCallAudiences,
  installToolAccessAuthority,
  installWebSessionAccounts,
} from '@idaria/orchestrator/dist/toolAccessScope.js';
import { installDispatchCaller } from '@idaria/orchestrator/dist/toolCallerContext.js';
import { installPluginSandbox } from '@idaria/orchestrator/dist/tools/pluginSandboxScope.js';
import { installAgentTurns } from '@idaria/orchestrator/dist/turnContext.js';
import { installUploadIngest } from '@idaria/orchestrator/dist/uploadIngest.js';

// The kernel modules that take their own slot when they load.
import '../src/channels/orchestratorDispatcher.js';
import '../src/channels/turnOriginGuard.js';
import '../src/conductor/realStepEffects.js';
import '../src/consultation/consultationBroker.js';
import '../src/mcp/publicMcpServer.js';
import '../src/mcp/wirePublicMcp.js';
import '../src/platform/pluginContext.js';
import '../src/platform/toolInvokeGate.js';
import '../src/plugins/routines/routineOrchestrator.js';
import '../src/plugins/routines/routineRunner.js';
import '../src/routes/chat.js';
import '../src/services/mcpGrantPolicy.js';
import '../src/triggers/kernelExecutors.js';
import '../src/triggers/triggerTools.js';
import { closeKernelSlots } from '../src/platform/bootHandles.js';

/** Every installer with named slots, and all of its slots. */
const SLOTTED: ReadonlyArray<readonly [string, (slot: never) => unknown, readonly string[]]> = [
  ['acting agent', installActingAgent, ['fastPath', 'kernel', 'toolInvoke']],
  ['agent turn', installAgentTurns, ['cli', 'kernel', 'orchestrator']],
  ['answer record gate', installAnswerRecordGates, ['guard', 'kernel']],
  [
    'call audience',
    installCallAudiences,
    ['conductor', 'consultation', 'kernel', 'publicMcp', 'routines', 'triggerTools', 'triggers', 'verifier'],
  ],
  ['channel attestation', installChannelAttestation, ['dispatcher', 'kernel', 'originGuard']],
  ['dispatch caller', installDispatchCaller, ['dispatch', 'kernel']],
  ['MCP auth prompt recorder', installMcpAuthPromptRecorder, ['kernel', 'mcpClient']],
  ['MCP knowledge graph ingest', installMcpKgIngestServers, ['grantPolicy', 'kernel']],
  ['MCP privacy bypass', installMcpPrivacyBypassServers, ['grantPolicy', 'kernel']],
  ['plugin sandbox scope', installPluginSandbox, ['kernel', 'pluginContext']],
  ['routed sender', installRoutedSenders, ['dispatcher', 'kernel', 'management']],
  ['seeded discretion', installSeededDiscretion, ['kernel', 'triggers']],
  ['upload ingest', installUploadIngest, ['kernel', 'publicMcp', 'routines']],
  ['web session account', installWebSessionAccounts, ['chatRoutes', 'kernel']],
];

/** The former package exports that wrote kernel state. */
const FORMER_EXPORTS = [
  'actingAgent',
  'openAgentTurn',
  'publishAgentTurnGraphRead',
  'recordMcpAuthPrompt',
  'runAsRoutedSender',
  'runAsWebSessionAccount',
  'runCallWithUploadIngest',
  'runGeneratorAsRoutedSender',
  'runGeneratorAsWebSessionAccount',
  'runGeneratorWithAnswerRecordGate',
  'runGeneratorWithChannelAttestation',
  'runInPluginSandbox',
  'runTurnWithUploadIngest',
  'runWithAnswerRecordGate',
  'runWithCallAudience',
  'runWithChannelAttestation',
  'runWithDispatchCaller',
  'runWithSeededDiscretion',
  'setDatasetVaultKeyFallback',
  'setMcpKgIngestServers',
  'setMcpPrivacyBypassServers',
  'setSharedMcpInputReplayer',
  'setToolAccessAuthority',
];

describe('#2716 kernel state writers are boot handles', () => {
  it('the package index exports no writer and no installer', () => {
    const names = Object.keys(orchestratorIndex);
    for (const name of FORMER_EXPORTS) assert.ok(!names.includes(name), `${name} is still exported`);
    const installers = names.filter((name) => /^install[A-Z]/.test(name));
    assert.deepEqual(installers, []);
  });

  it('after the boot, every slot of every installer is taken', () => {
    closeKernelSlots();
    for (const [what, install, slots] of SLOTTED) {
      for (const slot of slots) {
        assert.throws(() => install(slot as never), /already taken/, `${what}: slot "${slot}" is still open`);
      }
    }
  });

  it('a slot an installer does not name is refused', () => {
    assert.throws(() => installCallAudiences('plugin' as never), /has no slot/);
    assert.throws(() => installAgentTurns('test' as never), /has no slot/);
  });

  it('a single-holder setter hands out its writer once', () => {
    for (const install of [installToolAccessAuthority, installSharedMcpInputReplayer, installDatasetVaultKeyFallback]) {
      assert.equal(typeof install(), 'function');
      assert.throws(() => install(), /already taken/);
    }
  });

  it('the handle factories return the writer once per slot', () => {
    const writer = (): number => 1;
    const once = oneTimeHandle('example', writer);
    assert.equal(once(), writer);
    assert.throws(() => once(), /already taken/);
    const slots = consumerHandles('example', ['a', 'b'] as const, writer);
    assert.equal(slots('a'), writer);
    assert.equal(slots('b'), writer);
    assert.throws(() => slots('a'), /already taken/);
  });
});
