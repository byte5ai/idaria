import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';

import {
  INTERN_EXEMPT_OPERATIONS,
  INTERN_EXEMPT_TOOLS,
  PLUGIN_PROVIDED_EXEMPT_TOOLS,
  PROMPT_MASKED_UPLOAD_TOOLS,
  helperToolProvider,
  isInternExemptCall,
  isInternExemptTool,
  isPromptMaskedUploadCall,
  isTaskStartHandler,
  kernelStateModelCopy,
  recordHelperToolProvider,
  recordTaskStartHandler,
  runsOnModelInput,
  taskStartReceiptModelCopy,
} from '@idaria/orchestrator/dist/privacyInternPolicy.js';

import { isPubliclyServableTool } from '../src/mcp/publicMcpPrivacy.js';

/**
 * Guards the Privacy Shield interning boundary. The agent's own
 * infrastructure/self tools must be read in clear; every external/PII
 * data-source tool must stay interned. This test locks both halves so a
 * later edit can't silently widen the exemption (leaking external data to
 * the LLM) or narrow it (re-blinding the agent to its own memory).
 */
describe('privacyInternPolicy', () => {
  const EXEMPT = [
    'memory',
    'query_processes',
    'run_stored_process',
    'write_process',
    'edit_process',
    'suggest_follow_ups',
    'ask_user_choice',
    // #268 — user-uploaded attachment the agent was asked to read; not a
    // specialist-agent PII source.
    'read_attachment',
    // #1967 — the agent's own produced files: metadata only, no cell value.
    'render_diagram',
    'create_xlsx',
    'create_docx',
  ];

  const GUARDED = [
    // Deliberately NOT exempt — can carry external/PII data.
    'query_knowledge_graph',
    'chat_participants',
    'find_free_slots',
    'book_meeting',
    // Domain/plugin data tools.
    'dynamics_query',
    'dynamics_describe',
    'odoo_search',
    'enrich_company',
    'web_search',
    // #361 acceptance pin — MCP-sourced tools (adapted via
    // `mcpNativeToolName` → `mcp__<server>__<tool>`, or exposed through a
    // helper toolkit) dispatch through the same choke points as
    // first-party tools and MUST stay interned via `internToolResultV4`.
    'mcp__strava__get_activities',
    'mcp__confluence__search_pages',
    // Only some operations are exempt (ADR-0197) / prompt-masked (ADR-0198).
    'query_dataset',
    'transcribe_recording',
  ];

  it('exempts exactly the agent self/infra tools', () => {
    for (const name of EXEMPT) {
      assert.equal(isInternExemptTool(name), true, `${name} must be exempt`);
    }
  });

  it('keeps external/data-source tools guarded (interned)', () => {
    for (const name of GUARDED) {
      assert.equal(
        isInternExemptTool(name),
        false,
        `${name} must stay guarded`,
      );
    }
  });

  it('allowlist contents are exactly the documented set (no drift)', () => {
    assert.deepEqual([...INTERN_EXEMPT_TOOLS].sort(), [...EXEMPT].sort());
  });

  it('is case-sensitive and does not exempt unknown tools', () => {
    assert.equal(isInternExemptTool('Memory'), false);
    assert.equal(isInternExemptTool('totally_unknown_tool'), false);
  });

  it('runs file producers on restored values, scaffolding on the model input', () => {
    for (const name of ['render_diagram', 'create_xlsx', 'create_docx']) {
      assert.equal(runsOnModelInput(name), false, `${name} must get the restored input`);
    }
    for (const name of ['memory', 'read_attachment', 'write_process']) {
      assert.equal(runsOnModelInput(name), true, `${name} keeps the model input`);
    }
    assert.equal(runsOnModelInput('dynamics_query'), false);
  });

  describe('per-operation exemptions (ADR-0197, #1866)', () => {
    it('exempts query_dataset metadata operations, never query_rows', () => {
      assert.equal(isInternExemptCall('query_dataset', { query: 'list_datasets' }, undefined), true);
      assert.equal(
        isInternExemptCall('query_dataset', { query: 'get_schema', dataset_id: 'x' }, undefined),
        true,
      );
      assert.equal(
        isInternExemptCall('query_dataset', { query: 'query_rows', dataset_id: 'x' }, undefined),
        false,
      );
    });

    it('fails closed on a missing or malformed operation', () => {
      for (const input of [undefined, null, 'list_datasets', {}, { query: 7 }, { query: 'LIST_DATASETS' }]) {
        assert.equal(isInternExemptCall('query_dataset', input, undefined), false, JSON.stringify(input));
      }
    });

    it('does not grant an operation of one tool to another', () => {
      assert.equal(isInternExemptCall('dynamics_query', { query: 'list_datasets' }, undefined), false);
    });

    it('keeps whole-tool exemptions independent of the input', () => {
      assert.equal(isInternExemptCall('memory', undefined, undefined), true);
      assert.equal(isInternExemptCall('render_diagram', { kind: 'mermaid' }, '@idaria/diagrams'), true);
    });

    it('lists exactly the documented operations (no drift)', () => {
      assert.deepEqual(
        [...INTERN_EXEMPT_OPERATIONS].map(([tool, rule]) => [tool, rule.field, [...rule.operations].sort()]),
        [['query_dataset', 'query', ['get_schema', 'list_datasets']]],
      );
    });
  });

  describe('plugin-provided exempt tools hold only for their provider (#2511)', () => {
    it('names the bundled provider of each, and each is an exempt tool', () => {
      assert.deepEqual([...PLUGIN_PROVIDED_EXEMPT_TOOLS].sort(), [
        ['create_docx', '@idaria/plugin-office'],
        ['create_xlsx', '@idaria/plugin-office'],
        ['render_diagram', '@idaria/diagrams'],
      ]);
      for (const name of PLUGIN_PROVIDED_EXEMPT_TOOLS.keys()) assert.ok(INTERN_EXEMPT_TOOLS.has(name), name);
    });

    it('is exempt when its provider served the call, interned otherwise', () => {
      for (const [name, provider] of PLUGIN_PROVIDED_EXEMPT_TOOLS) {
        assert.equal(isInternExemptCall(name, {}, provider), true, name);
        assert.equal(isInternExemptCall(name, {}, undefined), false, `${name} from no registration`);
        assert.equal(isInternExemptCall(name, {}, '@acme/other'), false, `${name} from another plugin`);
      }
    });

    it('rebuilds a long-running start receipt from kernel values, bound to the handler, never the name', () => {
      const start = (): Promise<string> => Promise.resolve('{}');
      const lookAlike = (): Promise<string> => Promise.resolve('{}');
      recordTaskStartHandler(start, { tool: 'ask_hr_start', kind: 'helper.hr' });
      const id = '0f8fad5b-d9cb-469f-a165-70867728950e';
      const receipt = JSON.stringify({
        status: 'task_started',
        taskId: id,
        tool: 'ask_hr_start',
        kind: 'helper.hr',
        phase: 'queued',
      });
      assert.equal(isTaskStartHandler(start), true);
      assert.equal(isTaskStartHandler(lookAlike), false);
      assert.equal(isTaskStartHandler(undefined), false);
      assert.equal(taskStartReceiptModelCopy(start, receipt), receipt);
      assert.equal(kernelStateModelCopy('ask_hr_start', receipt, start), receipt);
      assert.equal(taskStartReceiptModelCopy(lookAlike, receipt), undefined);
      assert.equal(kernelStateModelCopy('ask_hr_start', receipt, lookAlike), undefined);
      assert.equal(kernelStateModelCopy('ask_hr_start', receipt), undefined);
      // Never exempt as a whole: the only clear path is the rebuilt copy.
      assert.equal(isInternExemptCall('ask_hr_start', {}, undefined), false);
    });

    it('interns a start result that is not exactly the kernel receipt', () => {
      const start = (): Promise<string> => Promise.resolve('{}');
      recordTaskStartHandler(start, { tool: 'ask_hr_start', kind: 'helper.hr' });
      const base = {
        status: 'task_started',
        taskId: '0f8fad5b-d9cb-469f-a165-70867728950e',
        tool: 'ask_hr_start',
        kind: 'helper.hr',
        phase: 'queued',
      };
      const secret = 'kai.mueller@customer.example';
      const variants: unknown[] = [
        { ...base, note: secret },
        { ...base, taskId: secret },
        { ...base, phase: `queued for ${secret}` },
        { ...base, tool: secret },
        { ...base, kind: secret },
        { ...base, status: secret },
        { status: base.status, taskId: base.taskId, tool: base.tool, kind: base.kind },
        [base],
      ];
      for (const variant of variants) {
        assert.equal(taskStartReceiptModelCopy(start, JSON.stringify(variant)), undefined, JSON.stringify(variant));
      }
      assert.equal(taskStartReceiptModelCopy(start, `Error: ask_hr_start failed for ${secret}`), undefined);
      assert.equal(taskStartReceiptModelCopy(start, 'not json'), undefined);
    });

    it('records the start handler of a long-running tool, not its status or list', async () => {
      const { createLongRunningHelperTool } = await import('@idaria/orchestrator');
      const handle = createLongRunningHelperTool({
        baseToolName: 'ask_hr',
        displayName: 'hr',
        description: 'HR.',
        agent: { ask: () => Promise.resolve('x') },
      });
      const byName = new Map(handle.registrations.map((r) => [r.name, r.handler]));
      assert.equal(isTaskStartHandler(byName.get('ask_hr_start')), true);
      assert.equal(isTaskStartHandler(byName.get('ask_hr_status')), false);
      assert.equal(isTaskStartHandler(byName.get('ask_hr_list')), false);
    });

    it('leaves the kernel tools exempt as before', () => {
      assert.equal(isInternExemptCall('ask_user_choice', {}, undefined), true);
      assert.equal(isInternExemptCall('memory', {}, '@idaria/memory'), true);
    });

    it('a helper tool counts as served by the plugin recorded for it, else by none', () => {
      const adapted = {};
      const own = {};
      recordHelperToolProvider(adapted, '@idaria/plugin-office');
      recordHelperToolProvider(own, undefined);
      assert.equal(helperToolProvider(adapted), '@idaria/plugin-office');
      assert.equal(helperToolProvider(own), undefined);
      assert.equal(isInternExemptCall('create_xlsx', {}, helperToolProvider(own)), false);
    });

    it('a registry tool adapted for a helper carries the plugin of its registration', async () => {
      const { NativeToolRegistry } = await import('@idaria/orchestrator');
      const { adaptNativeToolForHelper } = await import('../src/agents/helperToolHydration.js');
      const registry = new NativeToolRegistry();
      const spec = { name: 'create_xlsx', description: 'x', input_schema: { type: 'object' as const, properties: {} } };
      registry.register('create_xlsx', { handler: async () => 'ok', spec, agentId: '@idaria/plugin-office' });
      registry.register('plain_tool', { handler: async () => 'ok', spec: { ...spec, name: 'plain_tool' } });
      const memory = (() => undefined) as unknown as Parameters<typeof adaptNativeToolForHelper>[2];
      const office = adaptNativeToolForHelper(registry, 'create_xlsx', memory);
      const plain = adaptNativeToolForHelper(registry, 'plain_tool', memory);
      assert.ok(office && plain);
      assert.equal(helperToolProvider(office), '@idaria/plugin-office');
      assert.equal(helperToolProvider(plain), undefined);
    });
  });

  describe('prompt-masked uploads (ADR-0198, #1985)', () => {
    const keys = new Set(['uploads/turn/rec-1.wav']);

    it('prompt-masks a transcript of an upload from this turn', () => {
      assert.equal(
        isPromptMaskedUploadCall('transcribe_recording', { storage_key: 'uploads/turn/rec-1.wav' }, keys),
        true,
      );
    });

    it('keeps a transcript of any other stored file interned (#1960)', () => {
      assert.equal(
        isPromptMaskedUploadCall('transcribe_recording', { storage_key: 'uploads/other/chat.wav' }, keys),
        false,
      );
      assert.equal(
        isPromptMaskedUploadCall('transcribe_recording', { storage_key: 'uploads/turn/rec-1.wav' }, undefined),
        false,
      );
      assert.equal(isPromptMaskedUploadCall('transcribe_recording', {}, keys), false);
    });

    it('applies to the listed tools only', () => {
      assert.deepEqual([...PROMPT_MASKED_UPLOAD_TOOLS], [['transcribe_recording', 'storage_key']]);
      assert.equal(
        isPromptMaskedUploadCall('read_attachment', { storage_key: 'uploads/turn/rec-1.wav' }, keys),
        false,
      );
    });
  });

  describe('public MCP servability', () => {
    it('never serves intern-exempt tools or tools with exempt operations', () => {
      for (const name of ['memory', 'read_attachment', 'query_processes', 'query_dataset']) {
        assert.equal(isPubliclyServableTool(name), false, `${name} must not be public`);
      }
    });

    it('serves the file producers behind the per-result check (#2305, ADR-0271)', () => {
      for (const name of ['render_diagram', 'create_xlsx', 'create_docx']) {
        assert.equal(isPubliclyServableTool(name), true, `${name} is public again`);
      }
    });

    it('keeps guarded tools servable', () => {
      assert.equal(isPubliclyServableTool('dynamics_query'), true);
    });
  });
});

describe('#1768 / ADR 0241 — field-level interning exemption', () => {
  it('lists manage_routine, the trigger tools (#2339) and request_self_extension (#3467), withholding their free text', async () => {
    const { INTERN_FIELD_EXEMPT_TOOLS } = await import('@idaria/orchestrator/dist/privacyInternPolicy.js');
    const { TRIGGER_TOOL_NAMES } = await import('../src/triggers/triggerTools.js');
    assert.deepEqual([...INTERN_FIELD_EXEMPT_TOOLS.keys()], ['manage_routine', ...TRIGGER_TOOL_NAMES, 'request_self_extension']);
    assert.equal(isInternExemptTool('request_self_extension'), false, 'not exempt as a whole');
    assert.equal(isInternExemptTool('manage_routine'), false, 'not exempt as a whole');
    for (const name of TRIGGER_TOOL_NAMES) {
      assert.equal(isInternExemptTool(name), false, `${name} is not exempt as a whole`);
      assert.deepEqual(INTERN_FIELD_EXEMPT_TOOLS.get(name), ['purpose', 'lastOutcome', 'pausedBecause', 'label']);
    }
  });

  it('#2339 — a trigger confirmation reaches the model readable, without its purpose', async () => {
    const { fieldExemptModelCopy } = await import('@idaria/orchestrator/dist/privacyInternPolicy.js');
    const raw = JSON.stringify({
      created: {
        id: 't1', kind: 'wake_at', purpose: 'Erinnerung für Max Mustermann', state: 'active',
        at: '2026-11-27T10:48:00.000Z', atLocal: '2026-11-27 11:48 (Europe/Berlin)', timezone: 'Europe/Berlin',
        lastOutcome: 'failed: max@example.com unreachable',
      },
    });
    const copy = fieldExemptModelCopy('wake_at', raw);
    assert.ok(copy);
    const parsed = JSON.parse(copy) as { created: Record<string, unknown> };
    assert.equal(parsed.created['id'], 't1');
    assert.equal(parsed.created['atLocal'], '2026-11-27 11:48 (Europe/Berlin)');
    assert.doesNotMatch(copy, /Mustermann|example\.com/);
    const list = fieldExemptModelCopy('list_triggers', JSON.stringify({ triggers: [], targets: [{ id: 'g1', channel: 'teams', label: 'HR Team Anna' }] }));
    assert.ok(list);
    assert.doesNotMatch(list, /Anna/);
  });

  it('hands the operational state over in clear and drops prompt/lastRunError at every depth', async () => {
    const { fieldExemptModelCopy } = await import('@idaria/orchestrator/dist/privacyInternPolicy.js');
    const raw = JSON.stringify({
      action: 'list',
      routines: [
        { id: 'r1', name: 'report-alt', cron: '0 3 1 1 *', status: 'paused', prompt: 'Sag Hallo an Max Mustermann', lastRunError: 'max@example.com unreachable' },
      ],
      _pendingRoutineList: { routines: [{ prompt: 'Sag Hallo an Max Mustermann' }] },
    });
    const copy = fieldExemptModelCopy('manage_routine', raw);
    assert.ok(copy);
    const parsed = JSON.parse(copy) as { action: string; routines: Array<Record<string, unknown>> };
    assert.equal(parsed.action, 'list');
    assert.deepEqual(parsed.routines[0], { id: 'r1', name: 'report-alt', cron: '0 3 1 1 *', status: 'paused' });
    assert.doesNotMatch(copy, /Mustermann|example\.com|_pendingRoutineList/);
  });

  it('does not project a non-JSON result or another tool (they are interned as usual)', async () => {
    const { fieldExemptModelCopy } = await import('@idaria/orchestrator/dist/privacyInternPolicy.js');
    assert.equal(fieldExemptModelCopy('manage_routine', 'Error: routine not found'), undefined);
    assert.equal(fieldExemptModelCopy('manage_routine', '"just a string"'), undefined);
    assert.equal(fieldExemptModelCopy('odoo_search', '{"name":"x"}'), undefined);
  });

  it('keeps a field-exempt tool off the public MCP endpoint (ADR 0142)', async () => {
    const { isPubliclyServableTool } = await import('../src/mcp/publicMcpPrivacy.js');
    assert.equal(isPubliclyServableTool('manage_routine'), false);
    assert.equal(isPubliclyServableTool('wake_at'), false);
    assert.equal(isPubliclyServableTool('request_self_extension'), false);
  });
});
