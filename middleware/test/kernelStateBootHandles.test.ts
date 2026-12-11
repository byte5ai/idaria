// #2716 (ADR 0442 rule 14) — the remaining writers of kernel state are
// one-time boot handles. The package index exports none of them; every slot of
// every installer is taken once the package index, the kernel modules that
// write and the kernel's boot (`closeKernelSlots`) have loaded, so a later take
// throws instead of handing out the writer.
//
// This file must not import `test/_helpers/kernelBootHandles*.ts`: those take
// the `kernel` slots this test expects the boot to close.

import { strict as assert } from 'node:assert';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import ts from 'typescript';

import * as orchestratorIndex from '@idaria/orchestrator';
import { installActingAgent } from '@idaria/orchestrator/dist/actingAgent.js';
import { installChannelAttestation } from '@idaria/orchestrator/dist/attestedChannelTurn.js';
import { oneTimeHandle, consumerHandles } from '@idaria/orchestrator/dist/bootHandles.js';
import { installKernelBuiltMark, KERNEL_BUILT_MARK_SERVICE } from '@idaria/orchestrator/dist/kernelBuilt.js';
import { installPendingMcpInputStore } from '@idaria/orchestrator/dist/mcp/pendingMcpInput.js';
import * as usageTelemetryIndex from '@idaria/usage-telemetry';
import {
  installAmbientExecutionContext,
  installModelCallHalts,
  installModelGatewayMode,
  installModelGatewayReset,
} from '@idaria/usage-telemetry/dist/modelCallMeter.js';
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
import { installModelCallHaltMirror } from '../src/execution/modelCallHalts.js';
import { closeKernelSlots } from '../src/platform/bootHandles.js';
import { BUNDLED_ONLY_SERVICE_NAMES } from '../src/platform/pluginServiceGrants.js';

const MIDDLEWARE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** The kernel holders that take their own slot when they load. */
const KERNEL_HOLDERS = [
  'src/channels/orchestratorDispatcher.ts',
  'src/channels/turnOriginGuard.ts',
  'src/conductor/realStepEffects.ts',
  'src/consultation/consultationBroker.ts',
  'src/execution/modelCallHalts.ts',
  'src/mcp/publicMcpServer.ts',
  'src/mcp/wirePublicMcp.ts',
  'src/platform/pluginContext.ts',
  'src/platform/toolInvokeGate.ts',
  'src/plugins/routines/routineOrchestrator.ts',
  'src/plugins/routines/routineRunner.ts',
  'src/routes/chat.ts',
  'src/services/mcpGrantPolicy.ts',
  'src/triggers/kernelExecutors.ts',
  'src/triggers/triggerTools.ts',
];

/**
 * The kernel modules `src/index.ts` loads statically, read from the JavaScript the build emits
 * (ADR-0447 rule 10): top-level import and export declarations of `dist/**.js`, parsed by the
 * compiler. Type-only and elided imports are gone from the emit, so the graph is what the
 * runtime loads; `import()` is not static and is not followed. Paths come back as their
 * `src/…ts` source so the holder list reads like the tree.
 */
function staticallyLoadedFromIndex(): Set<string> {
  const entry = 'dist/index.js';
  assert.ok(existsSync(path.join(MIDDLEWARE_ROOT, entry)), `${entry} is missing: run \`npm run build\` first`);
  const seen = new Set<string>();
  const pending = [entry];
  while (pending.length > 0) {
    const file = pending.pop()!;
    if (seen.has(file)) continue;
    seen.add(file);
    const source = ts.createSourceFile(
      file,
      readFileSync(path.join(MIDDLEWARE_ROOT, file), 'utf8'),
      ts.ScriptTarget.Latest,
      false,
      ts.ScriptKind.JS,
    );
    for (const statement of source.statements) {
      if (!ts.isImportDeclaration(statement) && !ts.isExportDeclaration(statement)) continue;
      const specifier = statement.moduleSpecifier;
      if (!specifier || !ts.isStringLiteral(specifier) || !specifier.text.startsWith('.')) continue;
      let target = path.posix.normalize(path.posix.join(path.posix.dirname(file), specifier.text));
      if (!target.endsWith('.js')) target = `${target}/index.js`;
      if (existsSync(path.join(MIDDLEWARE_ROOT, target))) pending.push(target);
    }
  }
  return new Set([...seen].map((file) => file.replace(/^dist\//, 'src/').replace(/\.js$/, '.ts')));
}

/** Production TypeScript sources: the kernel's `src` and every package's `src`. */
function productionSources(): string[] {
  const roots = ['src', ...readdirSync(path.join(MIDDLEWARE_ROOT, 'packages')).map((name) => `packages/${name}/src`)];
  const files: string[] = [];
  const walk = (dir: string): void => {
    if (!existsSync(path.join(MIDDLEWARE_ROOT, dir))) return;
    for (const entry of readdirSync(path.join(MIDDLEWARE_ROOT, dir), { withFileTypes: true })) {
      const rel = `${dir}/${entry.name}`;
      if (entry.isDirectory()) walk(rel);
      else if (/\.tsx?$/.test(entry.name) && !/\.d\.ts$|\.test\.tsx?$/.test(entry.name)) files.push(rel);
    }
  };
  for (const root of roots) walk(root);
  return files;
}

/**
 * The names a production source exports, read with the TypeScript parser: exported
 * declarations (functions, classes, variables, enums) and export lists, local or
 * re-exported (`export { a, b as c }`, `export { x } from …`). Type-only exports are skipped.
 */
function declaredExports(file: string): string[] {
  const source = ts.createSourceFile(
    file,
    readFileSync(path.join(MIDDLEWARE_ROOT, file), 'utf8'),
    ts.ScriptTarget.Latest,
    false,
    ts.ScriptKind.TS,
  );
  const names: string[] = [];
  const exported = (node: ts.Node): boolean =>
    ts.canHaveModifiers(node) && (ts.getModifiers(node) ?? []).some((m) => m.kind === ts.SyntaxKind.ExportKeyword);
  for (const statement of source.statements) {
    if (ts.isExportDeclaration(statement)) {
      if (statement.isTypeOnly || !statement.exportClause || !ts.isNamedExports(statement.exportClause)) continue;
      for (const element of statement.exportClause.elements) if (!element.isTypeOnly) names.push(element.name.text);
    } else if (ts.isVariableStatement(statement) && exported(statement)) {
      for (const declaration of statement.declarationList.declarations) {
        if (ts.isIdentifier(declaration.name)) names.push(declaration.name.text);
      }
    } else if (
      (ts.isFunctionDeclaration(statement) || ts.isClassDeclaration(statement) || ts.isEnumDeclaration(statement)) &&
      exported(statement) &&
      statement.name
    ) {
      names.push(statement.name.text);
    }
  }
  return names;
}

/** The parsed `src/index.ts`. */
function kernelIndexSource(): ts.SourceFile {
  return ts.createSourceFile(
    'src/index.ts',
    readFileSync(path.join(MIDDLEWARE_ROOT, 'src/index.ts'), 'utf8'),
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  );
}

/** The name a call or `new` expression calls (`f(…)`, `x.f(…)`, `new F(…)`). */
function calleeName(node: ts.CallExpression | ts.NewExpression): string | undefined {
  const callee = node.expression;
  if (ts.isIdentifier(callee)) return callee.text;
  if (ts.isPropertyAccessExpression(callee)) return callee.name.text;
  return undefined;
}

/** Whether `node`'s subtree names the identifier `name`. */
function mentions(node: ts.Node, name: string): boolean {
  if (ts.isIdentifier(node) && node.text === name) return true;
  return ts.forEachChild(node, (child) => (mentions(child, name) ? true : undefined)) ?? false;
}

/** Every call and `new` expression of `source`. */
function callsOf(source: ts.SourceFile): Array<ts.CallExpression | ts.NewExpression> {
  const calls: Array<ts.CallExpression | ts.NewExpression> = [];
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node) || ts.isNewExpression(node)) calls.push(node);
    ts.forEachChild(node, visit);
  };
  visit(source);
  return calls;
}

/**
 * ADR 0447 rule 2 — the builders `src/index.ts` calls that build holders. Each call hands
 * the kernel's marker on; a call without it builds holders the writers refuse.
 */
const BUILDERS_GIVEN_THE_MARKER = [
  'BuilderAgent',
  'DefaultChannelRegistry',
  'MigrationRunner',
  'PreviewChatService',
  'ToolPluginRuntime',
  'channelResolverFor',
  'chatAgentBundleFor',
  'createAgentBuilderRouter',
  'createChatRouter',
  'createOrchestratorDispatcher',
  'guardChatAgent',
  'mountPublicMcp',
  'registerDbHelperTools',
  'wireTriggers',
];

/** The production files that call `name(` outside its own declaration and comments. */
function callersOf(name: string): string[] {
  const call = new RegExp(`(?<!function\\s)\\b${name}\\(`);
  return productionSources().filter((file) =>
    readFileSync(path.join(MIDDLEWARE_ROOT, file), 'utf8')
      .split('\n')
      .some((line) => !/^\s*(\*|\/\/)/.test(line) && call.test(line)),
  );
}

/**
 * ADR-0447 rule 7: the resets of state a kernel decision reads. None of them is an export of a
 * production module; each is a member of the writer its module's boot handle returns.
 */
const DECISION_STATE_RESETS = [
  'dropPendingMcpInputStore',
  'resetAccessScopeAnswers',
  'resetMcpGrantPolicy',
  'resetMcpGrantPolicyForTests',
  'resetModelGateway',
  'resetModelGatewayForTests',
  'resetPluginEgressGuard',
  'resetPluginEgressGuardForTests',
  'resetSharedPendingMcpInputStore',
];

/**
 * ADR-0447 rule 7: the `reset…`, `…ForTests`, `__set…` and `__reset…` exports that stay, because
 * what they reset decides nothing a turn is allowed to do: counters, log folds, caches of
 * static data, and the injection seams of administrator actions (CLI install and sign-in) that a
 * turn cannot reach. A new export of that shape fails the test until it is sorted here or
 * moved behind its module's handle.
 */
const NON_DECISION_RESETS = [
  '__resetCliAuthState',
  '__resetCliBackendCache',
  '__resetCliInstallState',
  '__resetProviderOAuthTokenStore',
  '__setCliAuthDepsForTests',
  '__setCliInstallDetector',
  '__setCliInstallRunner',
  '_rebuildAssetsForTests',
  '_resetCacheForTests',
  '_resetEntityVocabularyCache',
  '_resetServiceTypeRegistryForTests',
  'resetAuditTableCacheForTests',
  'resetBrokerMetrics',
  'resetCommandPolicyMetrics',
  'resetConductorOnlyLogFold',
  'resetForeignToolMetrics',
  'resetLastTurnOutcome',
  'resetNotKernelBuiltLogFold',
  'resetRefusedRoutineActionMetrics',
  'resetSecurityScreenMetrics',
  'resetSetupPatternCache',
  'resetTeamsIdentity',
  'resetToolErrorRedactionDiagnostics',
  'resetTurnReceiptCounters',
];

/** ADR-0450 rule 3: the setters of the model gateway's state, their installers and holders. */
const MODEL_GATEWAY_SETTERS = [
  ['setModelGatewayMode', 'installModelGatewayMode', 'src/index.ts'],
  ['setModelCallHalts', 'installModelCallHalts', 'src/execution/modelCallHalts.ts'],
  ['setAmbientExecutionContext', 'installAmbientExecutionContext', 'packages/harness-orchestrator/src/plugin.ts'],
] as const;

const RESET_SHAPED = /^(?:_{0,2}reset[A-Z]|__set[A-Z]|_rebuild[A-Z])|ForTests$/;

let kernelSlotsClosed = false;
/** The boot closes the kernel slots once; both suites need it closed. */
function closeKernelSlotsOnce(): void {
  if (kernelSlotsClosed) return;
  kernelSlotsClosed = true;
  closeKernelSlots();
}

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
  ['MCP input replayer', installSharedMcpInputReplayer, ['agentRuntime', 'kernel']],
  ['pending MCP input store', installPendingMcpInputStore, ['agentRuntime', 'kernel', 'mcpManager']],
  ['plugin sandbox scope', installPluginSandbox, ['kernel', 'pluginContext']],
  ['routed sender', installRoutedSenders, ['dispatcher', 'kernel', 'management']],
  ['seeded discretion', installSeededDiscretion, ['kernel', 'triggers']],
  ['upload ingest', installUploadIngest, ['kernel', 'publicMcp', 'routines']],
  ['web session account', installWebSessionAccounts, ['chatRoutes', 'kernel']],
];

/** The former package exports that wrote kernel state or handed out a kernel-held writer. */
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
  // ADR 0447 rule 8 (#2743) — the reader of the MCP input replayer.
  'sharedMcpInputReplayer',
];

describe('#2716 kernel state writers are boot handles', () => {
  it('the package index exports no writer and no installer', () => {
    const names = Object.keys(orchestratorIndex);
    for (const name of FORMER_EXPORTS) assert.ok(!names.includes(name), `${name} is still exported`);
    const installers = names.filter((name) => /^install[A-Z]/.test(name));
    assert.deepEqual(installers, []);
  });

  it('after the boot, every slot of every installer is taken', () => {
    closeKernelSlotsOnce();
    // `src/index.ts` (not loaded here) takes the MCP manager's slot at module level;
    // the test takes it the same way, and `rule 6 and 8` below checks the boot does.
    installPendingMcpInputStore('mcpManager');
    // `src/index.ts` takes the replayer's `kernel` slot at module level too.
    installSharedMcpInputReplayer('kernel');
    for (const [what, install, slots] of SLOTTED) {
      for (const slot of slots) {
        assert.throws(() => install(slot as never), /already taken/, `${what}: slot "${slot}" is still open`);
      }
    }
  });

  it('the kernel loads every holder statically and closes the kernel slots before main()', () => {
    const loaded = staticallyLoadedFromIndex();
    for (const holder of KERNEL_HOLDERS) {
      assert.ok(loaded.has(holder), `${holder} is not loaded statically from src/index.ts`);
    }
    const index = readFileSync(path.join(MIDDLEWARE_ROOT, 'src/index.ts'), 'utf8');
    assert.match(index, /^closeKernelSlots\(\);$/m, 'src/index.ts closes the kernel slots at module level');
  });

  it('a slot an installer does not name is refused', () => {
    assert.throws(() => installCallAudiences('plugin' as never), /has no slot/);
    assert.throws(() => installAgentTurns('test' as never), /has no slot/);
  });

  it('a single-holder setter hands out its writer once', () => {
    for (const install of [installToolAccessAuthority, installDatasetVaultKeyFallback]) {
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

describe('ADR-0447 kernel-built mark, kernel-module handles, no exported resets', () => {
  const index = (): string => readFileSync(path.join(MIDDLEWARE_ROOT, 'src/index.ts'), 'utf8');

  it('rule 5 (#2744): the kernel hides its app before the first mount and exports it nowhere', () => {
    assert.match(
      index(),
      /^  const app = express\(\);\n(?:  \/\/.*\n)*  hideKernelApp\(app\);$/m,
      'src/index.ts hides the app right after it creates it',
    );
    assert.ok(!declaredExports('src/index.ts').includes('app'), 'src/index.ts exports the express app');
  });

  it('the kernel takes the marker once at module level and no module exports it', () => {
    assert.match(index(), /^const markKernelBuilt = installKernelBuiltMark\(\);$/m);
    assert.deepEqual(callersOf('installKernelBuiltMark'), ['src/index.ts']);
    for (const file of productionSources()) {
      assert.ok(!declaredExports(file).includes('markKernelBuilt'), `${file} exports the marker`);
      const source = readFileSync(path.join(MIDDLEWARE_ROOT, file), 'utf8');
      assert.doesNotMatch(source, /^export\s*\{[^}]*\bmarkKernelBuilt\b[^}]*\}/m, `${file} re-exports the marker`);
    }
    const mark = installKernelBuiltMark();
    assert.equal(typeof mark, 'function');
    assert.throws(() => installKernelBuiltMark(), /already taken/);
  });

  it('the handles of rules 6 and 8 are taken at boot, by the kernel only', () => {
    const source = index();
    for (const take of [
      /^const mcpGrantPolicy = installMcpGrantPolicy\(\);$/m,
      /^const setAccessScopeAnswers = installAccessScopeAnswers\(\);$/m,
      /^const pluginEgressGuard = installPluginEgressGuard\(\);$/m,
      /^const pendingMcpInputStore = installPendingMcpInputStore\('mcpManager'\);$/m,
      /^const setSharedMcpInputReplayer = installSharedMcpInputReplayer\('kernel'\);$/m,
    ]) {
      assert.match(source, take);
    }
    for (const installer of ['installMcpGrantPolicy', 'installAccessScopeAnswers', 'installPluginEgressGuard']) {
      assert.deepEqual(callersOf(installer), ['src/index.ts'], `${installer} is taken outside the boot`);
    }
    for (const installer of ['installPendingMcpInputStore', 'installSharedMcpInputReplayer']) {
      assert.deepEqual(callersOf(installer).sort(), [
        'packages/harness-orchestrator/src/orchestrator.ts',
        'src/index.ts',
      ]);
    }
    closeKernelSlotsOnce();
    assert.throws(() => installPendingMcpInputStore('kernel'), /already taken/);
    assert.throws(() => installModelGatewayReset(), /already taken/);
  });

  it('ADR-0450: the model gateway has one holder per setter, taken at module level', () => {
    assert.match(index(), /^claimModelCallGate\(\);$/m, 'src/index.ts claims the gate slot at module level');
    for (const [setter, installer, holder] of MODEL_GATEWAY_SETTERS) {
      assert.deepEqual(callersOf(installer), [holder], `${installer} is taken outside its holder`);
      const source = readFileSync(path.join(MIDDLEWARE_ROOT, holder), 'utf8');
      assert.match(source, new RegExp(`^const ${setter} = ${installer}\\(\\);$`, 'm'), `${holder} takes it when it loads`);
      for (const file of productionSources()) {
        assert.ok(!declaredExports(file).includes(setter), `${file} exports ${setter}`);
      }
    }
    // A handle that is taken but not used would leave the gateway in `observe`
    // or without the agent turn.
    assert.match(index(), /^  setModelGatewayMode\('enforce'\);$/m, 'the boot sets enforce');
    assert.equal(index().match(/\bsetModelGatewayMode\(/g)?.length, 1, 'the boot sets the mode once');
    assert.match(
      readFileSync(path.join(MIDDLEWARE_ROOT, 'packages/harness-orchestrator/src/plugin.ts'), 'utf8'),
      /^  setAmbientExecutionContext\(currentAgentTurnExecutionContext\);$/m,
      'activate() sets the ambient context',
    );
    // The halts' holder hands out its mirror factory once, to the boot.
    assert.match(index(), /^const createModelCallHaltMirror = installModelCallHaltMirror\(\);$/m);
    assert.deepEqual(callersOf('installModelCallHaltMirror'), ['src/index.ts']);
    assert.deepEqual(declaredExports('src/execution/modelCallHalts.ts'), ['installModelCallHaltMirror']);
    assert.equal(typeof installModelCallHaltMirror(), 'function');
    assert.throws(() => installModelCallHaltMirror(), /already taken/);
    // The holders this file loads have taken theirs; `src/index.ts` (not loaded
    // here) takes the mode's, so the test takes it the same way.
    assert.throws(() => installModelCallHalts(), /already taken/);
    assert.throws(() => installAmbientExecutionContext(), /already taken/);
    assert.equal(typeof installModelGatewayMode(), 'function');
    assert.throws(() => installModelGatewayMode(), /already taken/);
  });

  it('ADR-0450: the package index exports no setter, no installer of one and no claim', () => {
    const names = Object.keys(usageTelemetryIndex);
    for (const name of [...MODEL_GATEWAY_SETTERS.flatMap(([setter, installer]) => [setter, installer]), 'claimModelCallGate']) {
      assert.ok(!names.includes(name), `${name} is in the package index`);
    }
  });

  it('the kernel hands the marker to every builder it calls, and to the bundled runtime', () => {
    const calls = callsOf(kernelIndexSource());
    for (const builder of BUILDERS_GIVEN_THE_MARKER) {
      const sites = calls.filter((call) => calleeName(call) === builder);
      assert.ok(sites.length > 0, `src/index.ts no longer calls ${builder}; update the list`);
      for (const site of sites) {
        const line = site.getSourceFile().getLineAndCharacterOfPosition(site.getStart()).line + 1;
        assert.ok(
          (site.arguments ?? []).some((argument) => mentions(argument, 'markKernelBuilt')),
          `src/index.ts:${line}: ${builder} is called without the marker`,
        );
      }
    }
    const managers = calls.filter((call) => ts.isNewExpression(call) && calleeName(call) === 'McpManager');
    assert.ok(managers.length > 0);
    for (const manager of managers) {
      const parent = manager.parent;
      assert.ok(
        ts.isCallExpression(parent) && calleeName(parent) === 'markKernelBuilt',
        'every MCP manager src/index.ts builds is marked',
      );
    }
    assert.ok(
      calls.some(
        (call) =>
          ts.isCallExpression(call) &&
          calleeName(call) === 'provide' &&
          call.arguments.length === 2 &&
          ts.isStringLiteral(call.arguments[0]!) &&
          call.arguments[0].text === 'kernelBuiltMark' &&
          ts.isIdentifier(call.arguments[1]!) &&
          call.arguments[1].text === 'markKernelBuilt',
      ),
      "src/index.ts provides the marker as the bundled-only service 'kernelBuiltMark'",
    );
    assert.ok(BUNDLED_ONLY_SERVICE_NAMES.has('kernelBuiltMark'), 'the marker service is bundled-only (ADR-0444)');
    assert.equal(KERNEL_BUILT_MARK_SERVICE, 'kernelBuiltMark');
    const runtime = ts.createSourceFile(
      'plugin.ts',
      readFileSync(path.join(MIDDLEWARE_ROOT, 'packages/harness-orchestrator/src/plugin.ts'), 'utf8'),
      ts.ScriptTarget.Latest,
      true,
      ts.ScriptKind.TS,
    );
    assert.ok(
      callsOf(runtime).some(
        (call) => calleeName(call) === 'get' && call.arguments?.some((a) => mentions(a, 'KERNEL_BUILT_MARK_SERVICE')),
      ),
      'the bundled agent runtime resolves the marker service',
    );
    assert.ok(
      calls.some((call) => calleeName(call) === 'bindGraph' && mentions(call.expression, 'mcpGrantPolicy')),
      'src/index.ts binds the MCP grant policy store at boot',
    );
  });

  it('no package index exports an installer of rules 6 to 8', () => {
    const installers = [
      'installAccessScopeAnswers',
      'installKernelBuiltMark',
      'installMcpGrantPolicy',
      'installModelGatewayReset',
      'installPendingMcpInputStore',
      'installPluginEgressGuard',
    ];
    for (const names of [Object.keys(orchestratorIndex), Object.keys(usageTelemetryIndex)]) {
      for (const installer of installers) assert.ok(!names.includes(installer), `${installer} is in an index`);
      assert.ok(!names.includes('sharedPendingMcpInputStore'));
    }
  });

  it('no production module exports a reset of decision state; every other reset is sorted', () => {
    const unsorted: string[] = [];
    for (const file of productionSources()) {
      for (const name of declaredExports(file)) {
        assert.ok(!DECISION_STATE_RESETS.includes(name), `${file} exports ${name}`);
        if (RESET_SHAPED.test(name) && !NON_DECISION_RESETS.includes(name)) unsorted.push(`${file}: ${name}`);
      }
    }
    assert.deepEqual(unsorted, [], 'sort each new reset into DECISION_STATE_RESETS or NON_DECISION_RESETS');
    for (const name of DECISION_STATE_RESETS) {
      assert.ok(!(name in orchestratorIndex) && !(name in usageTelemetryIndex), `${name} is exported by an index`);
    }
  });
});
