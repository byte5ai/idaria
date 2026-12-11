// Structural (ajv) validation of the workflow graph shape. ajv is the sole runtime
// dependency. `conductorGraphSchema` is the single source of truth; the published
// schema/conductor-graph.schema.json is asserted structurally equal by a test.

import { Ajv2020 } from 'ajv/dist/2020.js';

/** JSON Schema (draft 2020-12) for the workflow graph persisted as
 *  `conductor_workflow_versions.graph`. */
export const conductorGraphSchema = {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  $id: 'https://idaria.ai/schema/conductor-graph.schema.json',
  title: 'Conductor Workflow Graph',
  type: 'object',
  required: ['entryStepId', 'steps', 'transitions'],
  additionalProperties: false,
  properties: {
    entryStepId: { type: 'string', minLength: 1 },
    steps: { type: 'array', items: { $ref: '#/$defs/step' } },
    transitions: { type: 'array', items: { $ref: '#/$defs/transition' } },
    triggers: { type: 'array', items: { $ref: '#/$defs/trigger' } },
    phases: { type: 'array', maxItems: 20, items: { $ref: '#/$defs/phase' } },
    retention: {
      type: 'object',
      additionalProperties: false,
      properties: {
        personalDataDays: { type: 'integer', minimum: 1, maximum: 365 },
      },
    },
  },
  $defs: {
    displayLabel: {
      oneOf: [
        { type: 'string', minLength: 1, maxLength: 120 },
        {
          type: 'object',
          required: ['en'],
          maxProperties: 20,
          propertyNames: { maxLength: 16 },
          additionalProperties: { type: 'string', minLength: 1, maxLength: 120 },
        },
      ],
    },
    displayDescription: {
      oneOf: [
        { type: 'string', minLength: 1, maxLength: 500 },
        {
          type: 'object',
          required: ['en'],
          maxProperties: 20,
          propertyNames: { maxLength: 16 },
          additionalProperties: { type: 'string', minLength: 1, maxLength: 500 },
        },
      ],
    },
    phase: {
      type: 'object',
      required: ['id', 'label'],
      additionalProperties: false,
      properties: {
        id: { type: 'string', minLength: 1, maxLength: 64 },
        label: { $ref: '#/$defs/displayLabel' },
        description: { $ref: '#/$defs/displayDescription' },
      },
    },
    step: {
      type: 'object',
      required: ['id', 'kind'],
      additionalProperties: false,
      properties: {
        id: { type: 'string', minLength: 1 },
        kind: { enum: ['agent', 'action', 'human', 'timer'] },
        agentId: { type: 'string' },
        actionId: { type: 'string' },
        prompt: { type: 'string' },
        input: { type: 'object' },
        human: { $ref: '#/$defs/human' },
        timer: {
          type: 'object',
          required: ['duration'],
          additionalProperties: false,
          properties: {
            duration: { type: 'string', minLength: 1 },
          },
        },
        say: { $ref: '#/$defs/say' },
        postcondition: { $ref: '#/$defs/predicate' },
        fallbackTransitionId: { type: 'string' },
        position: {
          type: 'object',
          properties: { x: { type: 'number' }, y: { type: 'number' } },
        },
        label: { $ref: '#/$defs/displayLabel' },
        description: { $ref: '#/$defs/displayDescription' },
        phase: { type: 'string', minLength: 1, maxLength: 64 },
      },
    },
    say: {
      type: 'object',
      required: ['channel'],
      additionalProperties: false,
      properties: {
        channel: { type: 'string', minLength: 1 },
        speaker: { type: 'string' },
      },
    },
    human: {
      type: 'object',
      required: ['principal', 'channel', 'message'],
      additionalProperties: false,
      properties: {
        principal: {
          type: 'object',
          required: ['kind', 'ref'],
          additionalProperties: false,
          properties: {
            kind: { enum: ['user', 'group'] },
            ref: { type: 'string', minLength: 1 },
          },
        },
        channel: { type: 'string', minLength: 1 },
        message: { type: 'string' },
        reminderInterval: { type: ['string', 'null'] },
        deadline: { type: ['string', 'null'] },
        quorum: { enum: ['any', 'all'] },
        responseSchema: { type: 'object' },
        strictApproval: { type: 'boolean' },
        notifyOnOpen: { type: 'boolean' },
      },
    },
    transition: {
      type: 'object',
      required: ['id', 'source', 'target'],
      additionalProperties: false,
      properties: {
        id: { type: 'string', minLength: 1 },
        source: { type: 'string', minLength: 1 },
        target: { type: 'string', minLength: 1 },
        guard: { $ref: '#/$defs/predicate' },
        label: { $ref: '#/$defs/displayLabel' },
      },
    },
    trigger: {
      type: 'object',
      $comment:
        "ADR 0435: kinds 'channel' and 'agent' are deprecated. They stay readable in stored graphs, never start a run, and validate refuses them in a new version (unsupported_trigger_kind).",
      required: ['id', 'kind'],
      additionalProperties: false,
      properties: {
        id: { type: 'string', minLength: 1 },
        kind: { enum: ['manual', 'cron', 'channel', 'agent', 'webhook', 'workflow', 'event'] },
        eventId: { type: 'string' },
        filter: { $ref: '#/$defs/predicate' },
        cron: { type: 'string' },
        timezone: { type: 'string' },
        // ADR 0435 — `workflow` triggers. Types only: bounds, values and the kind they
        // belong to are checked by `validate`, which names them (`invalid_workflow_trigger`).
        sourceWorkflows: { type: 'array', items: { type: 'string' } },
        outcomes: { type: 'array', items: { type: 'string' } },
        pass: { type: 'object', additionalProperties: { type: 'string' } },
      },
    },
    predicate: {
      type: 'object',
      required: ['op'],
      additionalProperties: false,
      properties: {
        op: {
          enum: ['eq', 'ne', 'gt', 'lt', 'gte', 'lte', 'exists', 'in', 'matches', 'and', 'or', 'not', 'always', 'never'],
        },
        path: { type: 'string' },
        value: true,
        valuePath: { type: 'string' },
        args: { type: 'array', items: { $ref: '#/$defs/predicate' } },
        arg: { $ref: '#/$defs/predicate' },
      },
    },
  },
} as const;

const ajv = new Ajv2020({ allErrors: true, strict: false });
const validateFn = ajv.compile(conductorGraphSchema as unknown as object);

export interface ShapeResult {
  ok: boolean;
  errors: string[];
}

/** Validate the structural shape of an unknown value against the graph schema. */
export function validateGraphShape(graph: unknown): ShapeResult {
  const ok = validateFn(graph) as boolean;
  if (ok) return { ok: true, errors: [] };
  const errs = (validateFn.errors ?? []).map((e) => `${e.instancePath || '/'} ${e.message ?? 'invalid'}`);
  return { ok: false, errors: errs };
}
